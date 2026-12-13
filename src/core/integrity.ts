// Data-integrity bookkeeping: when the feed was lost or went silent. Portable (no clock of its own: every call
// is given the time), and it feeds the bands the renderer shades on the chart.

/** A stretch of time with no trustworthy live data. Epoch seconds, like bar times. */
export interface IntegrityBandRange {
  fromTime: number;
  toTime: number;
  kind: 'reconnect' | 'stale';
}

/** `idle`: nothing ever arrived since subscribing (a closed market). `stale`: it was flowing and stopped. */
export type FeedHealth = 'flowing' | 'stale' | 'idle';

export interface IntegrityOptions {
  /** Silence longer than this on a feed that was flowing counts as stale. Default 30 s. */
  staleAfterMs?: number;
  /** Closed bands kept, newest last. Default 40. */
  maxBands?: number;
}

const seconds = (ms: number): number => Math.floor(ms / 1000);

export class IntegrityTracker {
  private readonly staleAfterMs: number;
  private readonly maxBands: number;
  private closed: IntegrityBandRange[] = [];
  private reconnectFrom: number | null = null;
  private staleFrom: number | null = null;
  private lastTick: number | null = null;
  /** Where the silence clock starts when nothing newer happened: subscription, or the link coming back. */
  private baseline = 0;
  private everFlowed = false;
  private linkIsLive = true;

  constructor(options: IntegrityOptions = {}) {
    this.staleAfterMs = options.staleAfterMs ?? 30_000;
    this.maxBands = Math.max(1, Math.floor(options.maxBands ?? 40));
  }

  get lastTickMs(): number | null {
    return this.lastTick;
  }

  /** Forget everything, for example after a symbol change. The link is assumed live. */
  reset(nowMs: number): void {
    this.closed = [];
    this.reconnectFrom = null;
    this.staleFrom = null;
    this.lastTick = null;
    this.baseline = nowMs;
    this.everFlowed = false;
    this.linkIsLive = true;
  }

  /** The link to the feed dropped (`false`) or came back (`true`). Repeats are ignored. */
  linkLive(live: boolean, nowMs: number): void {
    if (live === this.linkIsLive) return;
    this.linkIsLive = live;
    if (live) {
      this.closeReconnect(nowMs);
      this.baseline = nowMs;
    } else {
      this.closeStale(nowMs);
      this.reconnectFrom = nowMs;
    }
  }

  /** A tick arrived. */
  tick(nowMs: number): void {
    this.lastTick = nowMs;
    this.everFlowed = true;
    this.closeStale(nowMs);
  }

  /** Evaluates silence. Opens a stale band, starting where the data stopped, the first time it is found stale. */
  check(nowMs: number): FeedHealth {
    if (!this.linkIsLive) return 'flowing'; // the reconnect band already explains it
    const reference = Math.max(this.lastTick ?? this.baseline, this.baseline);
    if (nowMs - reference <= this.staleAfterMs) return 'flowing';
    if (!this.everFlowed) return 'idle';
    if (this.staleFrom === null) this.staleFrom = reference;
    return 'stale';
  }

  /** Closed bands plus any open one, extended to `nowMs`. A fresh copy each call. */
  bands(nowMs: number): IntegrityBandRange[] {
    const out = this.closed.map((band) => ({ ...band }));
    if (this.reconnectFrom !== null) out.push({ fromTime: seconds(this.reconnectFrom), toTime: seconds(nowMs), kind: 'reconnect' });
    if (this.staleFrom !== null) out.push({ fromTime: seconds(this.staleFrom), toTime: seconds(nowMs), kind: 'stale' });
    return out;
  }

  private closeReconnect(nowMs: number): void {
    if (this.reconnectFrom === null) return;
    this.push({ fromTime: seconds(this.reconnectFrom), toTime: seconds(nowMs), kind: 'reconnect' });
    this.reconnectFrom = null;
  }

  private closeStale(nowMs: number): void {
    if (this.staleFrom === null) return;
    this.push({ fromTime: seconds(this.staleFrom), toTime: seconds(nowMs), kind: 'stale' });
    this.staleFrom = null;
  }

  private push(band: IntegrityBandRange): void {
    this.closed.push(band);
    if (this.closed.length > this.maxBands) this.closed.splice(0, this.closed.length - this.maxBands);
  }
}
