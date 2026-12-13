import type { Tick } from '../core/types';
import { ClockSync, backoffDelayMs } from './backoff';
import { parseServerMessage, pingMessage, resyncMessage, subscribeMessage, toCoreTick, unsubscribeMessage } from './protocol';
import type { FeedSourceKind, UpstreamStatus } from './protocol';

/** The browser's link to our proxy. 'live' means the proxy said hello; the upstream feed has its own status. */
export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'closed';

export interface SocketHandlers {
  onOpen(): void;
  onMessage(data: string): void;
  onClose(): void;
}

export interface SocketHandle {
  send(data: string): void;
  close(): void;
}

export type SocketFactory = (url: string, handlers: SocketHandlers) => SocketHandle;

export interface TimerApi {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export interface ProxyClientHandlers {
  onStatus?(status: ConnectionStatus): void;
  onTick?(tick: Tick): void;
  /** Ticks the proxy replayed after a reconnect. Feed them through the same path as live ticks. */
  onResync?(symbol: string, ticks: Tick[]): void;
  /** The proxy cannot replay what was missed: fetch history again and merge it as a backfill. */
  onRefetch?(symbol: string): void;
  /** Every hello. `changed` is true when the proxy restarted, so its sequence numbers start over. */
  onRun?(sid: string, changed: boolean, source: FeedSourceKind): void;
  onUpstream?(status: UpstreamStatus, source: FeedSourceKind): void;
  onError?(message: string): void;
}

export interface ProxyClientOptions {
  url: string;
  socketFactory?: SocketFactory;
  timers?: TimerApi;
  now?: () => number;
  random?: () => number;
  handlers?: ProxyClientHandlers;
  baseDelayMs?: number;
  maxDelayMs?: number;
  pingIntervalMs?: number;
  /** Delay before the first ping on a connection, so the clock offset is known early. Default: pingIntervalMs. */
  firstPingDelayMs?: number;
  /** No message for this long means the connection is dead even though the socket says open. */
  deadAfterMs?: number;
}

export const browserSocketFactory: SocketFactory = (url, handlers) => {
  const ws = new WebSocket(url);
  ws.onopen = () => handlers.onOpen();
  ws.onmessage = (event) => {
    if (typeof event.data === 'string') handlers.onMessage(event.data);
  };
  ws.onclose = () => handlers.onClose();
  ws.onerror = () => undefined; // a close event always follows
  return {
    send: (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    },
    close: () => {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
    },
  };
};

const defaultTimers: TimerApi = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as number),
};

/**
 * Keeps one WebSocket to the proxy alive: backoff with jitter, resubscribe, and after a reconnect a
 * `resync` from the last sequence number seen per symbol. Socket and timers are injected for tests.
 */
export class ProxyClient {
  private readonly options: ProxyClientOptions;
  private readonly factory: SocketFactory;
  private readonly timers: TimerApi;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly handlers: ProxyClientHandlers;
  private readonly clock = new ClockSync();
  private readonly wanted = new Set<string>();
  private readonly lastSeq = new Map<string, number>();
  private socket: SocketHandle | null = null;
  private status: ConnectionStatus = 'closed';
  private generation = 0;
  private attempt = 0;
  private sid: string | null = null;
  private lastMessageAt = 0;
  private reconnectTimer: unknown = null;
  private pingTimer: unknown = null;
  private started = false;
  private closedByUser = false;

  constructor(options: ProxyClientOptions) {
    this.options = options;
    this.factory = options.socketFactory ?? browserSocketFactory;
    this.timers = options.timers ?? defaultTimers;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
    this.handlers = options.handlers ?? {};
  }

  /** Server clock minus client clock in ms (0 until the first pong). */
  get clockOffsetMs(): number {
    return this.clock.offsetMs;
  }

  get rttMs(): number | null {
    return this.clock.rttMs;
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.connect();
  }

  subscribe(symbols: readonly string[]): void {
    const added = symbols.filter((s) => !this.wanted.has(s));
    for (const symbol of added) this.wanted.add(symbol);
    if (added.length > 0 && this.status === 'live') this.send(subscribeMessage(added));
  }

  unsubscribe(symbols: readonly string[]): void {
    const removed = symbols.filter((s) => this.wanted.delete(s));
    for (const symbol of removed) this.lastSeq.delete(symbol);
    if (removed.length > 0 && this.status === 'live') this.send(unsubscribeMessage(removed));
  }

  /** Demo and test hook: behaves as if the network dropped. The normal backoff and resync path runs. */
  simulateDrop(): void {
    if (this.closedByUser || this.status !== 'live') return;
    this.dropDeadSocket();
  }

  /** Stops for good: no reconnect, no timers left, socket closed. Safe to call twice. */
  close(): void {
    if (this.closedByUser) return;
    this.closedByUser = true;
    this.generation++;
    this.clearTimers();
    this.socket?.close();
    this.socket = null;
    this.setStatus('closed');
  }

  // ---------------------------------------------------------------- internals

  private connect(): void {
    this.setStatus(this.attempt === 0 && this.sid === null ? 'connecting' : 'reconnecting');
    const generation = ++this.generation;
    this.socket = this.factory(this.options.url, {
      onOpen: () => {
        if (generation !== this.generation) return;
        this.lastMessageAt = this.now();
        this.schedulePing(true);
      },
      onMessage: (data) => {
        if (generation === this.generation) this.handleMessage(data);
      },
      onClose: () => {
        if (generation === this.generation) this.handleClose();
      },
    });
  }

  private handleMessage(data: string): void {
    const message = parseServerMessage(data);
    if (message === null) return;
    this.lastMessageAt = this.now();
    switch (message.type) {
      case 'hello': {
        const previousSid = this.sid;
        const changed = previousSid !== null && previousSid !== message.sid;
        this.attempt = 0;
        this.setStatus('live');
        if (this.wanted.size > 0) this.send(subscribeMessage([...this.wanted]));
        if (previousSid !== null) {
          for (const [symbol, seq] of this.lastSeq) if (this.wanted.has(symbol)) this.send(resyncMessage(symbol, previousSid, seq));
        }
        if (changed) this.lastSeq.clear();
        this.sid = message.sid;
        this.handlers.onRun?.(message.sid, changed, message.source);
        break;
      }
      case 'tick':
        this.remember(message.s, message.seq);
        this.handlers.onTick?.(toCoreTick(message.s, message));
        break;
      case 'resync':
        for (const tick of message.ticks) this.remember(message.symbol, tick.seq);
        this.handlers.onResync?.(message.symbol, message.ticks.map((tick) => toCoreTick(message.symbol, tick)));
        break;
      case 'refetch':
        this.lastSeq.delete(message.symbol);
        this.handlers.onRefetch?.(message.symbol);
        break;
      case 'status':
        this.handlers.onUpstream?.(message.upstream, message.source);
        break;
      case 'pong':
        this.clock.addSample(message.t0, this.now(), message.serverNow);
        break;
      case 'error':
        this.handlers.onError?.(message.message);
        break;
    }
  }

  private remember(symbol: string, seq: number): void {
    const previous = this.lastSeq.get(symbol);
    if (previous === undefined || seq > previous) this.lastSeq.set(symbol, seq);
  }

  private handleClose(): void {
    this.clearTimers();
    this.socket = null;
    if (this.closedByUser) return;
    this.setStatus('reconnecting');
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    const delay = backoffDelayMs(this.attempt++, this.options.baseDelayMs ?? 1000, this.options.maxDelayMs ?? 15_000, this.random);
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private schedulePing(first = false): void {
    this.pingTimer = this.timers.setTimeout(() => {
      this.pingTimer = null;
      if (this.now() - this.lastMessageAt > (this.options.deadAfterMs ?? 25_000)) {
        this.dropDeadSocket();
        return;
      }
      this.send(pingMessage(this.now()));
      this.schedulePing();
    }, first ? (this.options.firstPingDelayMs ?? this.options.pingIntervalMs ?? 10_000) : (this.options.pingIntervalMs ?? 10_000));
  }

  private dropDeadSocket(): void {
    this.generation++;
    this.socket?.close();
    this.handleClose();
  }

  private send(data: string): void {
    this.socket?.send(data);
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) this.timers.clearTimeout(this.reconnectTimer);
    if (this.pingTimer !== null) this.timers.clearTimeout(this.pingTimer);
    this.reconnectTimer = null;
    this.pingTimer = null;
  }

  private setStatus(status: ConnectionStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.handlers.onStatus?.(status);
  }
}
