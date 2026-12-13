import type { Bar, Tick, Timeframe } from '../types';
import type { SeriesView } from './series-view';
import { TIMEFRAME_SECONDS, bucketStart } from './timeframes';
import { validateBar, validateTick } from './validation';

/** The bar follows a missing interval (at least one bucket has no data). */
export const FLAG_GAP_BEFORE = 1;
/** A backfill replaced this bar or filled it in after the fact. */
export const FLAG_REPAIRED = 2;
/** At least one live tick has been merged into this bar. */
export const FLAG_LIVE = 4;

const DEFAULT_CAPACITY = 200_000;
const DEFAULT_SEEN_WINDOW = 4_096;
const DEFAULT_MAX_SKEW_SECONDS = 365 * 86_400;
const MIN_ROWS = 64;

export interface SeriesStoreOptions {
  /** Most bars kept. The oldest are dropped first. Default 200,000. */
  capacity?: number;
  /** How many recent tick `seq` values are remembered to spot duplicates. Default 4,096. */
  seenWindow?: number;
  /** A tick whose bucket is further than this from the stored range is rejected. Default one year. */
  maxTimeSkewSeconds?: number;
}

/**
 * What happened to a tick. `index` and `dropped` let the caller keep the view steady:
 * `dropped` bars left the front, so every earlier index moved down by that much.
 */
export type TickResult =
  | { status: 'applied'; index: number; created: boolean; dropped: number }
  | { status: 'duplicate' }
  /** A late tick for a closed bar that history already owns. Ignored. */
  | { status: 'sealed' }
  | { status: 'rejected'; reason: string };

export interface HistoryResult {
  /** Distinct valid bars received. */
  accepted: number;
  rejected: number;
  firstReason: string | null;
  inserted: number;
  /** Stored bars whose values changed. */
  updated: number;
  unchanged: number;
  /** Bars that went in before the previously first bar (the caller re-anchors the view on time). */
  insertedBeforeFirst: number;
  /** Oldest bars dropped to respect `capacity`. */
  dropped: number;
}

export interface MergeOptions {
  /** Mark inserted and changed bars `FLAG_REPAIRED`. Use for a reconnect backfill, not for older history. */
  markRepaired?: boolean;
}

/** Typed-array views of the stored rows, exactly `length` long. Valid until the next change. */
export interface SeriesColumns {
  readonly length: number;
  readonly time: Float64Array;
  readonly open: Float64Array;
  readonly high: Float64Array;
  readonly low: Float64Array;
  readonly close: Float64Array;
  /** NaN where a bar has no volume. */
  readonly volume: Float64Array;
  readonly flags: Uint8Array;
}

interface Cols {
  time: Float64Array;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  volume: Float64Array;
  /** Order key (time ms, seq) of the first and last tick merged. -Infinity for history. */
  firstTime: Float64Array;
  firstSeq: Float64Array;
  lastTime: Float64Array;
  lastSeq: Float64Array;
  flags: Uint8Array;
}

function allocate(rows: number): Cols {
  return {
    time: new Float64Array(rows),
    open: new Float64Array(rows),
    high: new Float64Array(rows),
    low: new Float64Array(rows),
    close: new Float64Array(rows),
    volume: new Float64Array(rows),
    firstTime: new Float64Array(rows),
    firstSeq: new Float64Array(rows),
    lastTime: new Float64Array(rows),
    lastSeq: new Float64Array(rows),
    flags: new Uint8Array(rows),
  };
}

function columnList(c: Cols): Array<Float64Array | Uint8Array> {
  return [c.time, c.open, c.high, c.low, c.close, c.volume, c.firstTime, c.firstSeq, c.lastTime, c.lastSeq, c.flags];
}

function copyRow(from: Cols, i: number, to: Cols, k: number): void {
  to.time[k] = from.time[i]!;
  to.open[k] = from.open[i]!;
  to.high[k] = from.high[i]!;
  to.low[k] = from.low[i]!;
  to.close[k] = from.close[i]!;
  to.volume[k] = from.volume[i]!;
  to.firstTime[k] = from.firstTime[i]!;
  to.firstSeq[k] = from.firstSeq[i]!;
  to.lastTime[k] = from.lastTime[i]!;
  to.lastSeq[k] = from.lastSeq[i]!;
  to.flags[k] = from.flags[i]!;
}

/** True when order key (t1, s1) sorts strictly before (t2, s2). */
function keyBefore(t1: number, s1: number, t2: number, s2: number): boolean {
  return t1 < t2 || (t1 === t2 && s1 < s2);
}

/** Equal, treating NaN (no volume) as equal to NaN. */
function same(a: number, b: number): boolean {
  return a === b || (a !== a && b !== b);
}

/**
 * Bars of one (symbol, timeframe), stored as sorted typed-array columns.
 *
 * Merge rules (docs/spec §5.2). Every bar keeps the order key (time, seq) of its first and last tick;
 * open comes from the lowest key, close from the highest. That makes a tick merge commutative and
 * idempotent: arrival order and replays cannot change a bar. History bars carry key -Infinity, so a
 * live tick can move their close but never their open. A late tick for a closed bar that only history
 * has touched is dropped (`sealed`): history owns closed buckets.
 */
export class SeriesStore implements SeriesView {
  readonly timeframe: Timeframe;
  readonly interval: number;
  private readonly capacity: number;
  private readonly seenWindow: number;
  private readonly maxSkew: number;
  private c: Cols = allocate(MIN_ROWS);
  private n = 0;
  private sawVolume = false;
  private arrival = 0;
  private readonly seen = new Set<number>();
  private readonly seenRing: Float64Array;
  private seenHead = 0;
  private seenCount = 0;
  private prevTickTime = Number.NaN;
  private prevTickPrice = Number.NaN;

  constructor(timeframe: Timeframe, options: SeriesStoreOptions = {}) {
    this.timeframe = timeframe;
    this.interval = TIMEFRAME_SECONDS[timeframe];
    this.capacity = Math.max(1, Math.floor(options.capacity ?? DEFAULT_CAPACITY));
    this.seenWindow = Math.max(1, Math.floor(options.seenWindow ?? DEFAULT_SEEN_WINDOW));
    this.maxSkew = options.maxTimeSkewSeconds ?? DEFAULT_MAX_SKEW_SECONDS;
    this.seenRing = new Float64Array(this.seenWindow);
  }

  get length(): number {
    return this.n;
  }

  /** True once any stored bar came with a volume. Live ticks never add volume. */
  get hasVolume(): boolean {
    return this.sawVolume;
  }

  // ---------------------------------------------------------------- reading

  timeAt(index: number): number {
    return Number.isInteger(index) && index >= 0 && index < this.n ? this.c.time[index]! : Number.NaN;
  }

  barAt(index: number): Bar | undefined {
    if (!Number.isInteger(index) || index < 0 || index >= this.n) return undefined;
    const c = this.c;
    const bar: Bar = { time: c.time[index]!, open: c.open[index]!, high: c.high[index]!, low: c.low[index]!, close: c.close[index]! };
    const volume = c.volume[index]!;
    if (volume === volume) bar.volume = volume;
    return bar;
  }

  lastBar(): Bar | undefined {
    return this.barAt(this.n - 1);
  }

  /** Flag bits (FLAG_*) of bar `index`, or 0 when out of range. */
  flagsAt(index: number): number {
    return Number.isInteger(index) && index >= 0 && index < this.n ? this.c.flags[index]! : 0;
  }

  /** Largest index whose time is <= `time`, or -1. */
  indexAtOrBefore(time: number): number {
    let lo = 0;
    let hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.c.time[mid]! <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  /** Index of the bar whose bucket starts exactly at `time`, or -1. */
  indexOfTime(time: number): number {
    const i = this.lowerBound(time);
    return i < this.n && this.c.time[i] === time ? i : -1;
  }

  priceRange(first: number, last: number): { min: number; max: number } | null {
    const lo = Math.max(0, Math.floor(first));
    const hi = Math.min(this.n - 1, Math.floor(last));
    if (!(lo <= hi)) return null;
    const { low, high } = this.c;
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (let i = lo; i <= hi; i++) {
      if (low[i]! < min) min = low[i]!;
      if (high[i]! > max) max = high[i]!;
    }
    return { min, max };
  }

  columns(): SeriesColumns {
    const n = this.n;
    const c = this.c;
    return {
      length: n,
      time: c.time.subarray(0, n),
      open: c.open.subarray(0, n),
      high: c.high.subarray(0, n),
      low: c.low.subarray(0, n),
      close: c.close.subarray(0, n),
      volume: c.volume.subarray(0, n),
      flags: c.flags.subarray(0, n),
    };
  }

  // ------------------------------------------------------------------ ticks

  /** Merges one live tick. Never throws; bad input comes back as `rejected` with the store untouched. */
  applyTick(tick: Tick): TickResult {
    const valid = validateTick(tick);
    if (!valid.ok) return { status: 'rejected', reason: valid.reason };

    const seq = tick.seq;
    if (seq !== undefined) {
      if (this.seen.has(seq)) return { status: 'duplicate' };
    } else if (tick.time === this.prevTickTime && tick.price === this.prevTickPrice) {
      return { status: 'duplicate' };
    }

    const bucket = bucketStart(Math.floor(tick.time / 1000), this.timeframe);
    const n = this.n;
    if (n > 0) {
      if (bucket > this.c.time[n - 1]! + this.maxSkew) return { status: 'rejected', reason: 'tick is too far after the stored series' };
      if (bucket < this.c.time[0]! - this.maxSkew) return { status: 'rejected', reason: 'tick is too far before the stored series' };
    }

    const orderSeq = seq ?? ++this.arrival;
    const index = n === 0 || bucket > this.c.time[n - 1]! ? n : this.lowerBound(bucket);
    let created = false;
    let dropped = 0;
    let at = index;

    if (index < n && this.c.time[index] === bucket) {
      const closed = index !== n - 1;
      if (closed && (this.c.flags[index]! & FLAG_LIVE) === 0) return { status: 'sealed' };
      const changed = this.mergeTick(index, tick.time, orderSeq, tick.price);
      // A closed bar that changed after the fact (a late tick, a resync) is shown as repaired.
      if (closed && changed) this.c.flags[index] = this.c.flags[index]! | FLAG_REPAIRED;
    } else {
      if (index === 0 && n >= this.capacity) return { status: 'rejected', reason: 'tick is older than every bar and the store is full' };
      this.insertRow(index);
      this.writeTickRow(index, bucket, tick.time, orderSeq, tick.price);
      if (index < n) this.c.flags[index] = this.c.flags[index]! | FLAG_REPAIRED; // filled in after the fact
      this.refreshGap(index);
      this.refreshGap(index + 1);
      created = true;
      // Appends drop a chunk at once so trimming is not paid on every new bar; inserts drop exactly one.
      const slack = index === n ? Math.floor(this.capacity / 20) : 0;
      dropped = this.n > this.capacity ? this.dropOldest(this.n - this.capacity + slack) : 0;
      at = index - dropped;
    }

    if (seq !== undefined) this.remember(seq);
    this.prevTickTime = tick.time;
    this.prevTickPrice = tick.price;
    return { status: 'applied', index: at, created, dropped };
  }

  /** Forget the seq values seen so far (call when the proxy run `sid` changes). */
  clearSeen(): void {
    this.seen.clear();
    this.seenHead = 0;
    this.seenCount = 0;
    this.prevTickTime = Number.NaN;
    this.prevTickPrice = Number.NaN;
  }

  /**
   * A new proxy run restarts `seq` at 1, so old order keys would misorder the new ticks. Treat every
   * stored bar like history (open protected, close open to live ticks) and forget the seen seq values.
   */
  resetOrdering(): void {
    this.c.firstTime.fill(Number.NEGATIVE_INFINITY, 0, this.n);
    this.c.lastTime.fill(Number.NEGATIVE_INFINITY, 0, this.n);
    this.c.firstSeq.fill(0, 0, this.n);
    this.c.lastSeq.fill(0, 0, this.n);
    this.clearSeen();
  }

  // ---------------------------------------------------------------- history

  /** Replaces everything with a history snapshot. Unsorted input, duplicates and bad bars are handled. */
  setHistory(bars: readonly Bar[]): HistoryResult {
    const { rows, rejected, firstReason } = this.normalise(bars);
    this.c = allocate(Math.max(MIN_ROWS, rows.length));
    this.n = rows.length;
    this.sawVolume = false;
    this.clearSeen();
    rows.forEach((bar, i) => this.writeHistoryRow(this.c, i, bar, 0));
    this.refreshAllGaps();
    const dropped = this.n > this.capacity ? this.dropOldest(this.n - this.capacity) : 0;
    return { accepted: rows.length, rejected, firstReason, inserted: rows.length, updated: 0, unchanged: 0, insertedBeforeFirst: 0, dropped };
  }

  /**
   * Merges history into what is stored: older pages, a refreshed window or a reconnect backfill.
   * Per bucket: a history-only bar is replaced; the newest live bar takes the history open,
   * the union of high and low, the volume, and keeps its live close; an older live bar is replaced
   * entirely (history owns closed buckets). With `markRepaired`, inserted and changed bars are flagged.
   */
  mergeBars(bars: readonly Bar[], options: MergeOptions = {}): HistoryResult {
    const markRepaired = options.markRepaired === true;
    const { rows, rejected, firstReason } = this.normalise(bars);
    const result: HistoryResult = { accepted: rows.length, rejected, firstReason, inserted: 0, updated: 0, unchanged: 0, insertedBeforeFirst: 0, dropped: 0 };
    if (rows.length === 0) return result;

    const old = this.c;
    const oldN = this.n;
    const firstOldTime = oldN > 0 ? old.time[0]! : Number.POSITIVE_INFINITY;
    const out = allocate(oldN + rows.length);
    let i = 0;
    let j = 0;
    let k = 0;
    while (i < oldN || j < rows.length) {
      const oldTime = i < oldN ? old.time[i]! : Number.POSITIVE_INFINITY;
      const newTime = j < rows.length ? rows[j]!.time : Number.POSITIVE_INFINITY;
      if (oldTime < newTime) {
        copyRow(old, i++, out, k);
      } else if (newTime < oldTime) {
        this.writeHistoryRow(out, k, rows[j]!, markRepaired ? FLAG_REPAIRED : 0);
        result.inserted++;
        if (newTime < firstOldTime) result.insertedBeforeFirst++;
        j++;
      } else {
        this.combineRow(old, i, out, k, rows[j]!, i === oldN - 1, markRepaired, result);
        i++;
        j++;
      }
      k++;
    }
    this.c = out;
    this.n = k;
    this.refreshAllGaps();
    result.dropped = this.n > this.capacity ? this.dropOldest(this.n - this.capacity) : 0;
    return result;
  }

  // -------------------------------------------------------------- internals

  /** First index whose time is >= `time` (n when there is none). */
  private lowerBound(time: number): number {
    let lo = 0;
    let hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.c.time[mid]! < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Merges a tick into bar `i`. Returns true when open, high, low or close changed. */
  private mergeTick(i: number, timeMs: number, seq: number, price: number): boolean {
    const c = this.c;
    let changed = false;
    if (keyBefore(timeMs, seq, c.firstTime[i]!, c.firstSeq[i]!)) {
      changed = c.open[i] !== price;
      c.open[i] = price;
      c.firstTime[i] = timeMs;
      c.firstSeq[i] = seq;
    }
    if (keyBefore(c.lastTime[i]!, c.lastSeq[i]!, timeMs, seq)) {
      changed = changed || c.close[i] !== price;
      c.close[i] = price;
      c.lastTime[i] = timeMs;
      c.lastSeq[i] = seq;
    }
    if (price > c.high[i]!) {
      c.high[i] = price;
      changed = true;
    }
    if (price < c.low[i]!) {
      c.low[i] = price;
      changed = true;
    }
    c.flags[i] = c.flags[i]! | FLAG_LIVE;
    return changed;
  }

  private writeTickRow(i: number, bucket: number, timeMs: number, seq: number, price: number): void {
    const c = this.c;
    c.time[i] = bucket;
    c.open[i] = price;
    c.high[i] = price;
    c.low[i] = price;
    c.close[i] = price;
    c.volume[i] = Number.NaN;
    c.firstTime[i] = timeMs;
    c.firstSeq[i] = seq;
    c.lastTime[i] = timeMs;
    c.lastSeq[i] = seq;
    c.flags[i] = FLAG_LIVE;
  }

  private writeHistoryRow(c: Cols, i: number, bar: Bar, flags: number): void {
    c.time[i] = bar.time;
    c.open[i] = bar.open;
    c.high[i] = bar.high;
    c.low[i] = bar.low;
    c.close[i] = bar.close;
    c.volume[i] = bar.volume ?? Number.NaN;
    c.firstTime[i] = Number.NEGATIVE_INFINITY;
    c.firstSeq[i] = 0;
    c.lastTime[i] = Number.NEGATIVE_INFINITY;
    c.lastSeq[i] = 0;
    c.flags[i] = flags;
    if (bar.volume !== undefined) this.sawVolume = true;
  }

  /** Merges history bar `h` into stored row `i` of `old`, writing the result to row `k` of `out`. */
  private combineRow(old: Cols, i: number, out: Cols, k: number, h: Bar, isNewest: boolean, markRepaired: boolean, result: HistoryResult): void {
    const before = { open: old.open[i]!, high: old.high[i]!, low: old.low[i]!, close: old.close[i]!, volume: old.volume[i]! };
    copyRow(old, i, out, k);
    let flags = old.flags[i]!;
    if ((flags & FLAG_LIVE) !== 0 && isNewest) {
      // The bar is still forming: history knows the true open, live ticks know the latest close.
      out.open[k] = h.open;
      out.firstTime[k] = Number.NEGATIVE_INFINITY;
      out.firstSeq[k] = 0;
      out.high[k] = Math.max(before.high, h.high);
      out.low[k] = Math.min(before.low, h.low);
      out.volume[k] = h.volume ?? Number.NaN;
    } else {
      // History owns closed buckets: take its candle whole and forget any live ordering.
      this.writeHistoryRow(out, k, h, flags & ~FLAG_LIVE);
      flags &= ~FLAG_LIVE;
    }
    if (h.volume !== undefined) this.sawVolume = true;
    const changed =
      !same(before.open, out.open[k]!) ||
      !same(before.high, out.high[k]!) ||
      !same(before.low, out.low[k]!) ||
      !same(before.close, out.close[k]!) ||
      !same(before.volume, out.volume[k]!);
    if (changed) {
      result.updated++;
      if (markRepaired) flags |= FLAG_REPAIRED;
    } else {
      result.unchanged++;
    }
    out.flags[k] = flags;
  }

  /** Validates, snaps to bucket starts, sorts, and keeps the last bar of any duplicate bucket. */
  private normalise(input: readonly Bar[]): { rows: Bar[]; rejected: number; firstReason: string | null } {
    if (!Array.isArray(input)) return { rows: [], rejected: 1, firstReason: 'bars must be an array' };
    const valid: Bar[] = [];
    let rejected = 0;
    let firstReason: string | null = null;
    for (const raw of input as readonly unknown[]) {
      const check = validateBar(raw);
      if (!check.ok) {
        rejected++;
        firstReason ??= check.reason;
        continue;
      }
      const bar = raw as Bar;
      valid.push({ ...bar, time: bucketStart(bar.time, this.timeframe) });
    }
    valid.sort((a, b) => a.time - b.time);
    const rows: Bar[] = [];
    for (const bar of valid) {
      if (rows.length > 0 && rows[rows.length - 1]!.time === bar.time) rows[rows.length - 1] = bar;
      else rows.push(bar);
    }
    return { rows, rejected, firstReason };
  }

  private ensureRows(min: number): void {
    if (min <= this.c.time.length) return;
    const next = allocate(Math.max(min, this.c.time.length * 2));
    const from = columnList(this.c);
    columnList(next).forEach((target, idx) => target.set(from[idx]!.subarray(0, this.n)));
    this.c = next;
  }

  /** Opens a row at `index`, shifting later rows up. The caller must fill it. */
  private insertRow(index: number): void {
    this.ensureRows(this.n + 1);
    if (index < this.n) for (const column of columnList(this.c)) column.copyWithin(index + 1, index, this.n);
    this.n++;
  }

  /** Removes up to `count` rows from the front and clears the new first bar's gap flag. */
  private dropOldest(count: number): number {
    const k = Math.min(Math.max(0, count), this.n);
    if (k === 0) return 0;
    for (const column of columnList(this.c)) column.copyWithin(0, k, this.n);
    this.n -= k;
    if (this.n > 0) this.c.flags[0] = this.c.flags[0]! & ~FLAG_GAP_BEFORE;
    return k;
  }

  private refreshGap(i: number): void {
    if (i < 0 || i >= this.n) return;
    const c = this.c;
    const gap = i > 0 && c.time[i]! - c.time[i - 1]! > this.interval;
    c.flags[i] = gap ? c.flags[i]! | FLAG_GAP_BEFORE : c.flags[i]! & ~FLAG_GAP_BEFORE;
  }

  private refreshAllGaps(): void {
    for (let i = 0; i < this.n; i++) this.refreshGap(i);
  }

  private remember(seq: number): void {
    if (this.seenCount === this.seenWindow) this.seen.delete(this.seenRing[this.seenHead]!);
    else this.seenCount++;
    this.seenRing[this.seenHead] = seq;
    this.seenHead = (this.seenHead + 1) % this.seenWindow;
    this.seen.add(seq);
  }
}
