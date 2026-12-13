import { WebSocket } from 'ws';
import type { Clock, TimerHandle } from '../util/clock';
import { repeat, systemClock } from '../util/clock';
import { Emitter } from '../util/emitter';
import { nullLogger, type Logger } from '../util/logger';
import { redactError } from '../util/redact';
import { SYMBOL_PATTERN } from '../util/symbols';
import { TokenBucket } from '../util/token-bucket';
import type { FeedEvents, FeedSource, FeedTick, UpstreamStatus } from './types';

/** The part of a WebSocket this class uses. Both `ws` and the test fake satisfy it. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  terminate(): void;
  on(event: 'open' | 'close' | 'error' | 'message', listener: (...args: any[]) => void): unknown;
}

export interface TwelveDataOptions {
  /** Full wss URL including ?apikey=... (a secret: never log it). */
  url: string;
  /** The key, only so error messages can be redacted. */
  key?: string;
  clock?: Clock;
  random?: () => number;
  log?: Logger;
  createSocket?: (url: string) => SocketLike;
  debounceMs?: number;
  heartbeatMs?: number;
  backoffBaseMs?: number;
  backoffCapMs?: number;
  /** Reconnect when nothing (not even a heartbeat ack) has arrived for this long. */
  silenceLimitMs?: number;
  /**
   * Guard for the documented limit of 100 client events per minute (subscribe, unsubscribe and heartbeat all count).
   * Defaults to a burst of 30 and 1 per second, so any 60-second window holds at most 90.
   */
  eventBudget?: { capacity: number; refillPerSec: number };
}

const OPEN = 1;
const STABLE_MS = 30_000; // a connection that lived this long resets the backoff
const DOWN_AFTER_ATTEMPTS = 5; // after this many failed reconnects the status says "down" (still retrying)

function toNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** {"event":"price","symbol","timestamp","price",...} -> FeedTick. Anything else (or anything odd) -> undefined. */
export function parsePriceEvent(value: unknown): FeedTick | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const message = value as Record<string, unknown>;
  if (message.event !== 'price' || typeof message.symbol !== 'string' || !SYMBOL_PATTERN.test(message.symbol)) return undefined;
  const price = toNumber(message.price);
  const timestamp = toNumber(message.timestamp);
  if (price === undefined || price <= 0 || timestamp === undefined || timestamp <= 0) return undefined;
  // Twelve Data sends epoch SECONDS (rounded down to the minute). Accept milliseconds too, in case that changes.
  return { symbol: message.symbol.toUpperCase(), timeMs: Math.round(timestamp >= 1e12 ? timestamp : timestamp * 1000), price };
}

function rawToText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString('utf8');
  return Buffer.from(data as ArrayBuffer).toString('utf8');
}

/**
 * The one upstream WebSocket to Twelve Data.
 * - Subscribes are batched (one message per ~250 ms), and a reconnect resubscribes everything in ONE message.
 * - Heartbeat every 10 s, which also serves as a liveness check (acks come back).
 * - Reconnects with exponential backoff and jitter.
 */
export class TwelveDataSource extends Emitter<FeedEvents> implements FeedSource {
  readonly source = 'live' as const;

  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly log: Logger;
  private readonly createSocket: (url: string) => SocketLike;
  private readonly debounceMs: number;
  private readonly heartbeatMs: number;
  private readonly backoffBaseMs: number;
  private readonly backoffCapMs: number;
  private readonly silenceLimitMs: number;
  private readonly budget: TokenBucket;

  private socket: SocketLike | undefined;
  private status: UpstreamStatus = 'down';
  private stopped = true;
  private attempt = 0;
  private openedAt = 0;
  private lastMessageAt = 0;
  private flushTimer: TimerHandle | undefined;
  private reconnectTimer: TimerHandle | undefined;
  private stopHeartbeat: (() => void) | undefined;

  /** Everything we want subscribed upstream. The source of truth on reconnect. */
  private readonly desired = new Set<string>();
  private readonly pendingSub = new Set<string>();
  private readonly pendingUnsub = new Set<string>();

  constructor(private readonly options: TwelveDataOptions) {
    super();
    this.clock = options.clock ?? systemClock;
    this.random = options.random ?? Math.random;
    this.log = options.log ?? nullLogger;
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url, { handshakeTimeout: 10_000, maxPayload: 1024 * 1024 }));
    this.debounceMs = options.debounceMs ?? 250;
    this.heartbeatMs = options.heartbeatMs ?? 10_000;
    this.backoffBaseMs = options.backoffBaseMs ?? 1000;
    this.backoffCapMs = options.backoffCapMs ?? 30_000;
    this.silenceLimitMs = options.silenceLimitMs ?? 35_000;
    const budget = options.eventBudget ?? { capacity: 30, refillPerSec: 1 };
    this.budget = new TokenBucket(budget.capacity, budget.refillPerSec, () => this.clock.now());
  }

  protected override onListenerError(error: unknown): void {
    this.log.error('feed listener failed', { error: redactError(error, this.options.key) });
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    const socket = this.socket;
    this.socket = undefined; // late events from this socket are ignored
    try {
      socket?.close();
    } catch {
      /* already closing */
    }
    this.setStatus('down');
  }

  subscribe(symbols: readonly string[]): void {
    for (const symbol of symbols) {
      if (this.desired.has(symbol)) continue;
      this.desired.add(symbol);
      // Unsubscribe not sent yet: it is still subscribed upstream, so just cancel the unsubscribe.
      if (!this.pendingUnsub.delete(symbol)) this.pendingSub.add(symbol);
    }
    this.scheduleFlush();
  }

  unsubscribe(symbols: readonly string[]): void {
    for (const symbol of symbols) {
      if (!this.desired.delete(symbol)) continue;
      // Subscribe not sent yet: nothing to undo upstream.
      if (!this.pendingSub.delete(symbol)) this.pendingUnsub.add(symbol);
    }
    this.scheduleFlush();
  }

  private setStatus(next: UpstreamStatus): void {
    if (next === this.status) return;
    this.status = next;
    this.emit('status', next);
  }

  private clearTimers(): void {
    if (this.flushTimer !== undefined) this.clock.clearTimeout(this.flushTimer);
    if (this.reconnectTimer !== undefined) this.clock.clearTimeout(this.reconnectTimer);
    this.flushTimer = undefined;
    this.reconnectTimer = undefined;
    this.stopHeartbeat?.();
    this.stopHeartbeat = undefined;
  }

  private connect(): void {
    this.reconnectTimer = undefined;
    this.log.info('upstream connecting', { attempt: this.attempt });
    const socket = this.createSocket(this.options.url);
    this.socket = socket;
    socket.on('open', () => this.onOpen(socket));
    socket.on('message', (data: unknown) => this.onMessage(socket, data));
    socket.on('error', (error: unknown) => this.log.warn('upstream socket error', { error: redactError(error, this.options.key) }));
    socket.on('close', (code: unknown) => this.onClose(socket, code));
  }

  private onOpen(socket: SocketLike): void {
    if (socket !== this.socket) return;
    this.openedAt = this.lastMessageAt = this.clock.now();
    this.log.info('upstream open', { desiredSymbols: this.desired.size });
    this.setStatus('live');
    this.stopHeartbeat = repeat(this.clock, this.heartbeatMs, () => this.heartbeat(socket));
    // A new connection has no subscriptions: send everything we want, in ONE message.
    this.pendingSub.clear();
    this.pendingUnsub.clear();
    for (const symbol of this.desired) this.pendingSub.add(symbol);
    this.flush();
  }

  private onMessage(socket: SocketLike, data: unknown): void {
    if (socket !== this.socket) return;
    this.lastMessageAt = this.clock.now();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawToText(data));
    } catch {
      this.log.debug('ignored a non-JSON upstream message');
      return;
    }
    const tick = parsePriceEvent(parsed);
    if (tick) this.emit('tick', tick);
    // Everything else (subscribe-status, heartbeat acks, unknown events) is intentionally ignored.
  }

  private onClose(socket: SocketLike, code: unknown): void {
    if (socket !== this.socket) return;
    this.socket = undefined;
    this.clearTimers();
    if (this.stopped) {
      this.setStatus('down');
      return;
    }
    if (this.openedAt > 0 && this.clock.now() - this.openedAt >= STABLE_MS) this.attempt = 0;
    this.openedAt = 0;
    const step = Math.min(this.backoffCapMs, this.backoffBaseMs * 2 ** this.attempt);
    const delay = Math.round(step / 2 + (this.random() * step) / 2); // "equal jitter": half fixed, half random
    this.attempt += 1;
    this.setStatus(this.attempt >= DOWN_AFTER_ATTEMPTS ? 'down' : 'reconnecting');
    this.log.warn('upstream closed, will reconnect', { code: typeof code === 'number' ? code : undefined, inMs: delay, attempt: this.attempt });
    this.reconnectTimer = this.clock.setTimeout(() => this.connect(), delay);
  }

  private heartbeat(socket: SocketLike): void {
    if (socket !== this.socket) return;
    if (this.clock.now() - this.lastMessageAt > this.silenceLimitMs) {
      this.log.warn('upstream silent, dropping the connection');
      socket.terminate(); // the close handler schedules the reconnect
      return;
    }
    if (this.budget.tryTake()) this.send({ action: 'heartbeat' });
    else this.log.warn('event budget empty, heartbeat skipped');
  }

  private scheduleFlush(delayMs = this.debounceMs): void {
    if (this.flushTimer !== undefined) return;
    this.flushTimer = this.clock.setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, delayMs);
  }

  /** Sends pending subscribes/unsubscribes (one message each). Over budget: keep them pending and retry later. */
  private flush(): void {
    if (!this.socket || this.socket.readyState !== OPEN) return; // onOpen resubscribes everything
    for (const [action, pending] of [
      ['subscribe', this.pendingSub],
      ['unsubscribe', this.pendingUnsub],
    ] as const) {
      if (pending.size === 0) continue;
      if (!this.budget.tryTake()) {
        this.log.warn('event budget empty, deferring', { action, symbols: pending.size });
        this.scheduleFlush(Math.max(this.debounceMs, this.budget.msUntilAvailable() + 50));
        return;
      }
      this.send({ action, params: { symbols: [...pending].join(',') } });
      pending.clear();
    }
  }

  private send(message: unknown): void {
    try {
      this.socket?.send(JSON.stringify(message));
    } catch (error) {
      this.log.warn('upstream send failed', { error: redactError(error, this.options.key) });
    }
  }
}
