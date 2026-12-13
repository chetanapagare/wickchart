import { randomBytes } from 'node:crypto';
import type { FeedMode, FeedSource, FeedTick, UpstreamStatus } from './feed/types';
import type { HelloMessage, RefetchMessage, ResyncMessage, ServerMessage, StatusMessage, TickMessage, TickSnapshot } from './protocol';
import { systemClock, type Clock, type TimerHandle } from './util/clock';
import { checkSymbol } from './util/symbols';

/** What the hub needs from one connected client (the gateway implements it on top of a WebSocket). */
export interface ClientSink {
  /** `json` is the message already serialised, so a tick is stringified once for all clients. */
  send(message: ServerMessage, json?: string): void;
  /** Bytes queued on the socket and not yet written. Used to detect slow clients. */
  bufferedAmount(): number;
}

export type RejectReason = 'invalid_symbol' | 'symbol_not_allowed' | 'client_limit' | 'upstream_limit';
export interface Rejection {
  symbol: string;
  reason: RejectReason;
}

export interface HubOptions {
  clock?: Clock;
  /** Identifies this proxy run. Random per process start unless a test pins it. */
  sid?: string;
  /** How long a symbol stays subscribed upstream after its last client leaves. */
  graceMs?: number;
  maxUpstreamSymbols?: number;
  maxSubscriptionsPerClient?: number;
  allowlist?: ReadonlySet<string>;
  ringMaxTicks?: number;
  ringMaxAgeMs?: number;
  /** A client whose socket has more than this many bytes queued is "slow". */
  slowClientBytes?: number;
}

/**
 * Fixed-size ring of the most recent ticks of one symbol, oldest evicted first (by count and by age).
 * `evictedSeq` is the seq of the newest tick ever dropped: every tick with a greater seq is still here,
 * so a resync from any `sinceSeq >= evictedSeq` can be answered completely.
 */
export class TickRing {
  private readonly items: Array<TickSnapshot | undefined>;
  private start = 0;
  private count = 0;
  private evictedSeq: number;

  constructor(
    private readonly capacity: number,
    private readonly maxAgeMs: number,
    coverageStartsAfterSeq = 0,
  ) {
    this.items = new Array<TickSnapshot | undefined>(capacity);
    this.evictedSeq = coverageStartsAfterSeq;
  }

  push(tick: TickSnapshot): void {
    while (this.count > 0 && tick.rt - this.items[this.start]!.rt > this.maxAgeMs) this.dropOldest();
    if (this.count === this.capacity) this.dropOldest();
    this.items[(this.start + this.count) % this.capacity] = tick;
    this.count += 1;
  }

  private dropOldest(): void {
    this.evictedSeq = this.items[this.start]!.seq;
    this.items[this.start] = undefined;
    this.start = (this.start + 1) % this.capacity;
    this.count -= 1;
  }

  /** Ticks with seq greater than sinceSeq, oldest first. Undefined when some of them may already be gone. */
  since(sinceSeq: number): TickSnapshot[] | undefined {
    if (sinceSeq < this.evictedSeq) return undefined;
    const result: TickSnapshot[] = [];
    for (let i = 0; i < this.count; i++) {
      const tick = this.items[(this.start + i) % this.capacity]!;
      if (tick.seq > sinceSeq) result.push(tick);
    }
    return result;
  }
}

interface Outgoing {
  message: TickMessage;
  json: string;
}
interface ClientEntry {
  sink: ClientSink;
  symbols: Set<string>;
  /** Ticks held back while the socket is congested: at most one (the latest) per symbol. */
  pending: Map<string, Outgoing>;
}
interface SymbolState {
  clients: Set<ClientEntry>;
  ring: TickRing;
  graceTimer: TimerHandle | undefined;
}

const SLOW_FLUSH_MS = 250;

/**
 * Sits between the feed and the clients:
 * - ref-counts symbol subscriptions (one upstream subscription for any number of clients, released after a grace period),
 * - stamps every tick with a global `seq` and the proxy receive time `rt`, and keeps a ring of recent ticks for resync,
 * - fans ticks out, holding back (and coalescing) ticks for clients whose socket is congested.
 */
export class Hub {
  readonly sid: string;
  private readonly clock: Clock;
  private readonly graceMs: number;
  private readonly maxUpstreamSymbols: number;
  private readonly maxPerClient: number;
  private readonly allowlist: ReadonlySet<string> | undefined;
  private readonly ringMaxTicks: number;
  private readonly ringMaxAgeMs: number;
  private readonly slowClientBytes: number;

  private readonly clients = new Map<ClientSink, ClientEntry>();
  /** A symbol is in here exactly while it is subscribed upstream (including its grace period). */
  private readonly states = new Map<string, SymbolState>();
  private seq = 0;
  private status: UpstreamStatus = 'down';
  private slowTimer: TimerHandle | undefined;

  constructor(
    private readonly feed: FeedSource,
    options: HubOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.sid = options.sid ?? randomBytes(8).toString('hex');
    this.graceMs = options.graceMs ?? 30_000;
    this.maxUpstreamSymbols = options.maxUpstreamSymbols ?? 50;
    this.maxPerClient = options.maxSubscriptionsPerClient ?? 20;
    this.allowlist = options.allowlist;
    this.ringMaxTicks = options.ringMaxTicks ?? 2000; // about 15 minutes at 2 ticks per second
    this.ringMaxAgeMs = options.ringMaxAgeMs ?? 15 * 60_000;
    this.slowClientBytes = options.slowClientBytes ?? 64 * 1024;
  }

  get source(): FeedMode {
    return this.feed.source;
  }

  get upstream(): UpstreamStatus {
    return this.status;
  }

  hello(): HelloMessage {
    return { type: 'hello', sid: this.sid, serverTime: this.clock.now(), source: this.source };
  }

  statusMessage(): StatusMessage {
    return { type: 'status', upstream: this.status, source: this.source };
  }

  start(): void {
    this.feed.on('tick', (tick) => this.onTick(tick));
    this.feed.on('status', (status) => {
      this.status = status;
      this.broadcast(this.statusMessage());
    });
    this.feed.start();
  }

  stop(): void {
    this.feed.stop();
    for (const state of this.states.values()) {
      if (state.graceTimer !== undefined) this.clock.clearTimeout(state.graceTimer);
    }
    this.states.clear();
    if (this.slowTimer !== undefined) this.clock.clearTimeout(this.slowTimer);
    this.slowTimer = undefined;
  }

  addClient(sink: ClientSink): void {
    this.clients.set(sink, { sink, symbols: new Set(), pending: new Map() });
  }

  removeClient(sink: ClientSink): void {
    const entry = this.clients.get(sink);
    if (!entry) return;
    for (const symbol of entry.symbols) this.release(entry, symbol);
    this.clients.delete(sink);
  }

  /** Returns the symbols that were refused, with the reason. The accepted ones are subscribed. */
  subscribe(sink: ClientSink, requested: readonly string[]): Rejection[] {
    const entry = this.clients.get(sink);
    if (!entry) return [];
    const rejections: Rejection[] = [];
    const newUpstream: string[] = [];
    for (const raw of requested) {
      const check = checkSymbol(raw, this.allowlist);
      if (!check.ok) {
        rejections.push({ symbol: raw.slice(0, 32), reason: check.reason });
        continue;
      }
      const symbol = check.symbol;
      if (entry.symbols.has(symbol)) continue;
      if (entry.symbols.size >= this.maxPerClient) {
        rejections.push({ symbol, reason: 'client_limit' });
        continue;
      }
      let state = this.states.get(symbol);
      if (!state) {
        if (this.states.size >= this.maxUpstreamSymbols) {
          rejections.push({ symbol, reason: 'upstream_limit' });
          continue;
        }
        // The buffer can only vouch for ticks from now on, hence the current seq as its starting point.
        state = { clients: new Set(), ring: new TickRing(this.ringMaxTicks, this.ringMaxAgeMs, this.seq), graceTimer: undefined };
        this.states.set(symbol, state);
        newUpstream.push(symbol);
      } else if (state.graceTimer !== undefined) {
        this.clock.clearTimeout(state.graceTimer);
        state.graceTimer = undefined;
      }
      state.clients.add(entry);
      entry.symbols.add(symbol);
    }
    if (newUpstream.length > 0) this.feed.subscribe(newUpstream);
    return rejections;
  }

  unsubscribe(sink: ClientSink, requested: readonly string[]): void {
    const entry = this.clients.get(sink);
    if (!entry) return;
    for (const raw of requested) {
      const check = checkSymbol(raw);
      if (check.ok && entry.symbols.delete(check.symbol)) this.release(entry, check.symbol);
    }
  }

  /** `resync` if the buffer still covers everything after sinceSeq for this proxy run, else `refetch`. */
  resync(symbol: string, sid: string, sinceSeq: number): ResyncMessage | RefetchMessage {
    const refetch: RefetchMessage = { type: 'refetch', symbol };
    const check = checkSymbol(symbol);
    if (!check.ok || sid !== this.sid || sinceSeq > this.seq) return refetch;
    const ticks = this.states.get(check.symbol)?.ring.since(sinceSeq);
    return ticks ? { type: 'resync', symbol: check.symbol, ticks } : refetch;
  }

  /** How many ticks are held back for a congested client (for tests and metrics). */
  pendingFor(sink: ClientSink): number {
    return this.clients.get(sink)?.pending.size ?? 0;
  }

  private release(entry: ClientEntry, symbol: string): void {
    entry.symbols.delete(symbol);
    entry.pending.delete(symbol);
    const state = this.states.get(symbol);
    if (!state) return;
    state.clients.delete(entry);
    if (state.clients.size === 0 && state.graceTimer === undefined) {
      state.graceTimer = this.clock.setTimeout(() => {
        this.states.delete(symbol);
        this.feed.unsubscribe([symbol]);
      }, this.graceMs);
    }
  }

  private onTick(tick: FeedTick): void {
    const state = this.states.get(tick.symbol);
    if (!state) return; // nobody asked for this symbol (any more)
    const message: TickMessage = { type: 'tick', s: tick.symbol, t: tick.timeMs, p: tick.price, seq: ++this.seq, rt: this.clock.now() };
    state.ring.push({ t: message.t, p: message.p, seq: message.seq, rt: message.rt });
    const outgoing: Outgoing = { message, json: JSON.stringify(message) };
    for (const entry of state.clients) this.deliver(entry, outgoing);
  }

  private deliver(entry: ClientEntry, outgoing: Outgoing): void {
    if (entry.sink.bufferedAmount() > this.slowClientBytes) {
      entry.pending.set(outgoing.message.s, outgoing); // replaces the older held tick of this symbol
      this.scheduleSlowFlush();
      return;
    }
    this.flushPending(entry); // the socket has drained: held ticks (older) go first
    entry.sink.send(outgoing.message, outgoing.json);
  }

  private flushPending(entry: ClientEntry): void {
    if (entry.pending.size === 0) return;
    const held = [...entry.pending.values()].sort((a, b) => a.message.seq - b.message.seq);
    entry.pending.clear();
    for (const { message, json } of held) entry.sink.send(message, json);
  }

  /** A congested client may get no further ticks to piggyback on, so re-check on a timer while anything is held. */
  private scheduleSlowFlush(): void {
    if (this.slowTimer !== undefined) return;
    this.slowTimer = this.clock.setTimeout(() => {
      this.slowTimer = undefined;
      let stillHeld = false;
      for (const entry of this.clients.values()) {
        if (entry.pending.size === 0) continue;
        if (entry.sink.bufferedAmount() <= this.slowClientBytes) this.flushPending(entry);
        else stillHeld = true;
      }
      if (stillHeld) this.scheduleSlowFlush();
    }, SLOW_FLUSH_MS);
  }

  private broadcast(message: ServerMessage): void {
    const json = JSON.stringify(message);
    for (const entry of this.clients.values()) entry.sink.send(message, json);
  }
}
