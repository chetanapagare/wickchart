import { FLAG_GAP_BEFORE, SeriesStore } from './data/series-store';
import type { HistoryResult, SeriesStoreOptions, TickResult } from './data/series-store';
import { isTimeframe } from './data/timeframes';
import { validateTick } from './data/validation';
import { createGestureMachine } from './input/gesture';
import type { GestureConfigOverrides } from './input/gesture';
import type { GestureAction, GestureMachine, InputEvent } from './input/types';
import { LAYER_ALL, LAYER_MAIN, LAYER_OVERLAY } from './layers';
import { yToPrice } from './scale/price-scale';
import { DEFAULT_TIME_LIMITS, barIndexAtX, xToIndex } from './scale/time-scale';
import type { TimeScaleLimits } from './scale/types';
import * as chart from './state/chart-state';
import type { ChartState, VisibleRange } from './state/chart-state';
import { timeAtFloatIndex } from './state/time-mapping';
import type { Bar, Tick, Timeframe } from './types';

const DEFAULT_WIDTH = 800;
const DEFAULT_HEIGHT = 400;
const DEFAULT_MAX_STORES = 6;
const DEFAULT_HISTORY_THRESHOLD_BARS = 20;

export interface ChartCoreOptions {
  /** Ticks for any other symbol are ignored. Null accepts every symbol. */
  symbol?: string | null;
  timeframe?: Timeframe;
  /** Plot size in CSS px (the platform layer passes the plot area, not the whole canvas). */
  width?: number;
  height?: number;
  limits?: Partial<TimeScaleLimits>;
  gestures?: GestureConfigOverrides;
  storeOptions?: SeriesStoreOptions;
  /** Cached (timeframe) series kept for instant switching. At least 2. Default 6. */
  maxStores?: number;
  /** Ask for older history when the left edge is within this many bars of the oldest bar. Default 20. */
  requestHistoryThresholdBars?: number;
  /** Called with a LAYER_* bitmask whenever something needs redrawing. */
  onInvalidate?: (layers: number) => void;
}

export type ErrorCode = 'invalid-tick' | 'invalid-bar' | 'invalid-argument';

export interface CrosshairInfo {
  x: number;
  y: number;
  /** Bar under the pointer, null in the empty space right of the newest bar. */
  index: number | null;
  bar: Bar | null;
  /** Bar start time, or the extrapolated time of an empty slot. */
  time: number | null;
  price: number;
}

export interface GapInfo {
  timeframe: Timeframe;
  /** End of the last bar before the gap and start of the first bar after it (epoch seconds). */
  fromTime: number;
  toTime: number;
  missingBars: number;
}

/** `before` is the time of the oldest loaded bar, or null when nothing is loaded yet. */
export interface HistoryRequest {
  timeframe: Timeframe;
  before: number | null;
}

export interface ChartCoreEvents {
  crosshairMove: CrosshairInfo | null;
  visibleRangeChange: VisibleRange | null;
  timeframeChange: { timeframe: Timeframe };
  requestHistory: HistoryRequest;
  gapDetected: GapInfo;
  error: { code: ErrorCode; message: string };
}

export interface CoreStats {
  ticksApplied: number;
  ticksDuplicate: number;
  ticksSealed: number;
  ticksRejected: number;
  ticksIgnored: number;
  barsRejected: number;
  barsRepaired: number;
  handlerErrors: number;
}

export type PushResult = TickResult | { status: 'ignored' };

type Handler = (payload: unknown) => void;
type LoadMode = 'set' | 'prepend' | 'backfill' | 'bar';

const IGNORED: PushResult = { status: 'ignored' };

/**
 * The whole chart except pixels and DOM: data per timeframe, view state, gestures, events.
 * Everything here is portable (no DOM, no clock); the renderer and the platform layer sit on top.
 */
export class ChartCore {
  private readonly options: ChartCoreOptions;
  private readonly maxStores: number;
  private readonly threshold: number;
  private readonly machine: GestureMachine;
  private readonly stores = new Map<Timeframe, SeriesStore>();
  private readonly handlers = new Map<string, Set<Handler>>();
  /** The outstanding history request per timeframe (its `before`), so the same one is not sent twice. */
  private readonly pending = new Map<Timeframe, number | null>();
  private readonly exhausted = new Set<Timeframe>();
  /** A timeframe switch whose target history is still loading: applied when it arrives, dropped if the user moves the view first. */
  private pendingSwitch: { timeframe: Timeframe; anchor: chart.SwitchAnchor } | null = null;
  private readonly counters: CoreStats = {
    ticksApplied: 0,
    ticksDuplicate: 0,
    ticksSealed: 0,
    ticksRejected: 0,
    ticksIgnored: 0,
    barsRejected: 0,
    barsRepaired: 0,
    handlerErrors: 0,
  };
  private state: ChartState;
  private timeframe: Timeframe;
  private symbol: string | null;
  private lastRange: VisibleRange | null = null;
  private destroyed = false;
  private empty: SeriesStore | null = null;

  constructor(options: ChartCoreOptions = {}) {
    this.options = options;
    this.timeframe = options.timeframe !== undefined && isTimeframe(options.timeframe) ? options.timeframe : '1m';
    this.symbol = options.symbol ?? null;
    this.maxStores = Math.max(2, Math.floor(options.maxStores ?? DEFAULT_MAX_STORES));
    this.threshold = options.requestHistoryThresholdBars ?? DEFAULT_HISTORY_THRESHOLD_BARS;
    this.machine = createGestureMachine(options.gestures);
    const store = new SeriesStore(this.timeframe, options.storeOptions);
    this.stores.set(this.timeframe, store);
    const limits: TimeScaleLimits = { ...DEFAULT_TIME_LIMITS, ...options.limits };
    const width = options.width !== undefined && options.width > 0 ? options.width : DEFAULT_WIDTH;
    const height = options.height !== undefined && options.height > 0 ? options.height : DEFAULT_HEIGHT;
    this.state = chart.createChartState(width, height, store, limits);
  }

  // ------------------------------------------------------------------ reading

  getState(): ChartState {
    return this.state;
  }

  /** The series on screen. After destroy() this is an empty series. */
  getSeries(): SeriesStore {
    return this.current();
  }

  getTimeframe(): Timeframe {
    return this.timeframe;
  }

  getSymbol(): string | null {
    return this.symbol;
  }

  getVisibleRange(): VisibleRange | null {
    return this.destroyed ? null : chart.visibleRange(this.state, this.current());
  }

  /** True while inertia is running: keep sending `{ type: 'tick', t }` input events. */
  get animating(): boolean {
    return !this.destroyed && this.machine.animating;
  }

  stats(): CoreStats {
    return { ...this.counters };
  }

  // ------------------------------------------------------------------- events

  on<K extends keyof ChartCoreEvents>(event: K, handler: (payload: ChartCoreEvents[K]) => void): void {
    if (this.destroyed) return;
    let set = this.handlers.get(event);
    if (set === undefined) {
      set = new Set<Handler>();
      this.handlers.set(event, set);
    }
    set.add(handler as Handler);
  }

  off<K extends keyof ChartCoreEvents>(event: K, handler: (payload: ChartCoreEvents[K]) => void): void {
    this.handlers.get(event)?.delete(handler as Handler);
  }

  // --------------------------------------------------------------------- data

  /** Switching symbol drops every cached series; ticks of the old symbol are ignored from now on. */
  setSymbol(symbol: string | null): void {
    if (this.destroyed) return;
    this.symbol = symbol;
    this.stores.clear();
    this.pending.clear();
    this.exhausted.clear();
    this.pendingSwitch = null;
    const store = this.storeFor(this.timeframe);
    this.state = chart.createChartState(this.state.time.width, this.state.price.height, store, this.state.limits);
    this.lastRange = null;
    this.invalidate(LAYER_ALL);
    this.afterViewChange();
  }

  /** Replaces one timeframe's series with a history snapshot. The first load shows the latest bars. */
  setHistory(timeframe: Timeframe, bars: readonly Bar[]): HistoryResult | null {
    return this.load(timeframe, bars, 'set');
  }

  /** Adds older bars (answer to `requestHistory`). An empty answer marks the timeframe as fully loaded. */
  prependHistory(timeframe: Timeframe, bars: readonly Bar[]): HistoryResult | null {
    return this.load(timeframe, bars, 'prepend');
  }

  /** Merges a reconnect backfill. Inserted and changed bars are flagged `repaired`. */
  backfillHistory(timeframe: Timeframe, bars: readonly Bar[]): HistoryResult | null {
    return this.load(timeframe, bars, 'backfill');
  }

  /** Merges one provider bar into a timeframe's series (default: the active one). */
  pushBar(bar: Bar, timeframe: Timeframe = this.timeframe): HistoryResult | null {
    return this.load(timeframe, [bar], 'bar');
  }

  /** The host calls this when a `requestHistory` fetch failed, so the next view change asks again. */
  historyFailed(timeframe: Timeframe): void {
    this.pending.delete(timeframe);
  }

  /** Merges one live tick into every cached timeframe of the symbol. Never throws. */
  pushTick(tick: Tick): PushResult {
    if (this.destroyed) return IGNORED;
    const check = validateTick(tick);
    if (!check.ok) {
      this.counters.ticksRejected++;
      this.fail('invalid-tick', check.reason);
      return { status: 'rejected', reason: check.reason };
    }
    if (this.symbol !== null && tick.symbol !== this.symbol) {
      this.counters.ticksIgnored++;
      return IGNORED;
    }
    let result: TickResult = { status: 'duplicate' };
    for (const [timeframe, store] of this.stores) {
      if (timeframe === this.timeframe) result = this.applyToActive(store, tick);
      else store.applyTick(tick);
    }
    return result;
  }

  // --------------------------------------------------------------------- view

  setTimeframe(timeframe: Timeframe): void {
    if (this.destroyed) return;
    if (!isTimeframe(timeframe)) {
      this.fail('invalid-argument', 'unknown timeframe');
      return;
    }
    if (timeframe === this.timeframe) return;
    this.machine.reset();
    const from = this.current();
    const to = this.storeFor(timeframe);
    const anchor = chart.captureSwitch(this.state, from) ?? this.pendingSwitch?.anchor ?? null;
    this.pendingSwitch = to.length === 0 && anchor !== null ? { timeframe, anchor } : null;
    this.state =
      to.length > 0 && anchor !== null
        ? chart.applySwitch(this.state, anchor, to)
        : chart.switchTimeframe(this.state, from, to);
    this.timeframe = timeframe;
    this.invalidate(LAYER_ALL);
    this.emit('timeframeChange', { timeframe });
    this.afterViewChange();
  }

  /** Sets the plot size in CSS px. A zero or non-finite size (a hidden container) is ignored. */
  resize(width: number, height: number): void {
    if (this.destroyed || !(width > 0 && height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return;
    this.state = chart.resize(this.state, width, height, this.current());
    this.invalidate(LAYER_ALL);
    this.afterViewChange();
  }

  scrollToLatest(): void {
    this.dispatch({ type: 'scroll-to-latest' });
  }

  /**
   * The proxy restarted, so its seq numbers start over. Old order keys must not be compared with new ones:
   * stored bars keep their open and stay open to new ticks, and the seen-seq window is cleared.
   */
  newProxyRun(): void {
    if (this.destroyed) return;
    for (const store of this.stores.values()) store.resetOrdering();
  }

  /** Forgets any gesture in progress and stops inertia (for example when a hidden tab becomes visible again). */
  resetInput(): void {
    if (!this.destroyed) this.machine.reset();
  }

  /** Feeds one normalised pointer, wheel or key event through the gesture machine. */
  input(event: InputEvent): void {
    if (this.destroyed) return;
    for (const action of this.machine.handle(event)) this.dispatch(action);
  }

  /** Applies one gesture action (also usable directly, for example from a toolbar button). */
  dispatch(action: GestureAction): void {
    if (this.destroyed) return;
    if (action.type === 'pan' && action.dx === 0) return; // a vertical-only drag
    if (action.type !== 'crosshair' && action.type !== 'crosshair-hide') this.pendingSwitch = null; // the user moved the view: do not override it
    const before = this.state;
    this.state = chart.applyGesture(this.state, action, this.current());
    if (action.type === 'crosshair') {
      this.invalidate(LAYER_OVERLAY);
      this.emit('crosshairMove', this.crosshairInfo());
    } else if (action.type === 'crosshair-hide') {
      if (before.crosshair === null) return;
      this.invalidate(LAYER_OVERLAY);
      this.emit('crosshairMove', null);
    } else {
      this.invalidate(LAYER_ALL);
      this.afterViewChange();
    }
  }

  /** Releases everything: handlers, series data, gesture state. Safe to call twice. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.handlers.clear();
    this.stores.clear();
    this.pending.clear();
    this.exhausted.clear();
    this.pendingSwitch = null;
    this.machine.reset();
    this.lastRange = null;
  }

  // ---------------------------------------------------------------- internals

  private current(): SeriesStore {
    return this.stores.get(this.timeframe) ?? (this.empty ??= new SeriesStore(this.timeframe));
  }

  /** Gets or creates a timeframe's series and marks it most recently used. */
  private storeFor(timeframe: Timeframe): SeriesStore {
    const existing = this.stores.get(timeframe);
    if (existing !== undefined) {
      this.stores.delete(timeframe);
      this.stores.set(timeframe, existing);
      return existing;
    }
    const store = new SeriesStore(timeframe, this.options.storeOptions);
    this.stores.set(timeframe, store);
    while (this.stores.size > this.maxStores) {
      let victim: Timeframe | undefined;
      for (const key of this.stores.keys()) {
        if (key !== this.timeframe && key !== timeframe) {
          victim = key;
          break;
        }
      }
      if (victim === undefined) break;
      this.stores.delete(victim);
      this.pending.delete(victim);
      this.exhausted.delete(victim);
    }
    return store;
  }

  private load(timeframe: Timeframe, bars: readonly Bar[], mode: LoadMode): HistoryResult | null {
    if (this.destroyed) return null;
    if (!isTimeframe(timeframe)) {
      this.fail('invalid-argument', 'unknown timeframe');
      return null;
    }
    const store = this.storeFor(timeframe);
    const isActive = timeframe === this.timeframe;
    const anchor = isActive ? chart.captureAnchor(this.state, store) : null;
    const switching = isActive && mode === 'set' && this.pendingSwitch?.timeframe === timeframe ? this.pendingSwitch : null;
    const result = mode === 'set' ? store.setHistory(bars) : store.mergeBars(bars, { markRepaired: mode === 'backfill' });
    if (mode === 'set' || mode === 'prepend') this.pending.delete(timeframe);
    if (mode === 'set') this.exhausted.delete(timeframe);
    if (mode === 'prepend' && result.insertedBeforeFirst === 0) this.exhausted.add(timeframe);
    if (mode === 'backfill') this.counters.barsRepaired += result.inserted + result.updated;
    if (result.rejected > 0) {
      this.counters.barsRejected += result.rejected;
      this.fail('invalid-bar', `${result.rejected} bars rejected: ${result.firstReason ?? 'invalid bar'}`);
    }
    if (isActive) {
      if (switching !== null) {
        this.pendingSwitch = null;
        this.state = chart.applySwitch(this.state, switching.anchor, store);
      } else {
        this.state = chart.restoreAnchor(this.state, anchor, store);
      }
      this.invalidate(LAYER_ALL);
      this.afterViewChange();
    }
    return result;
  }

  private applyToActive(store: SeriesStore, tick: Tick): TickResult {
    const anchor = chart.captureAnchor(this.state, store);
    const result = store.applyTick(tick);
    switch (result.status) {
      case 'applied':
        this.counters.ticksApplied++;
        if (result.created || result.dropped > 0) {
          this.state = chart.restoreAnchor(this.state, anchor, store);
          this.invalidate(LAYER_ALL);
          if (result.created) this.checkGap(store, result.index);
          this.afterViewChange();
        } else {
          const before = this.state.price.range;
          this.state = chart.refitPrice(this.state, store);
          const after = this.state.price.range;
          const axisChanged = before.min !== after.min || before.max !== after.max;
          this.invalidate(axisChanged ? LAYER_ALL : LAYER_MAIN | LAYER_OVERLAY);
        }
        break;
      case 'duplicate':
        this.counters.ticksDuplicate++;
        break;
      case 'sealed':
        this.counters.ticksSealed++;
        break;
      case 'rejected':
        this.counters.ticksRejected++;
        this.fail('invalid-tick', result.reason);
        break;
    }
    return result;
  }

  /** A live tick that opened a new newest bar after missing intervals is announced once. */
  private checkGap(store: SeriesStore, index: number): void {
    if (index <= 0 || index !== store.length - 1) return;
    if ((store.flagsAt(index) & FLAG_GAP_BEFORE) === 0) return;
    const fromTime = store.timeAt(index - 1) + store.interval;
    const toTime = store.timeAt(index);
    this.emit('gapDetected', {
      timeframe: store.timeframe,
      fromTime,
      toTime,
      missingBars: Math.round((toTime - fromTime) / store.interval),
    });
  }

  private crosshairInfo(): CrosshairInfo | null {
    const crosshair = this.state.crosshair;
    if (crosshair === null) return null;
    const store = this.current();
    const index = barIndexAtX(this.state.time, crosshair.x, store.length);
    const bar = index === null ? null : (store.barAt(index) ?? null);
    const time = bar !== null ? bar.time : store.length > 0 ? timeAtFloatIndex(store, xToIndex(this.state.time, crosshair.x)) : null;
    return { x: crosshair.x, y: crosshair.y, index, bar, time, price: yToPrice(this.state.price, crosshair.y) };
  }

  /** After the view or the data moved: report a changed visible range and ask for older history when needed. */
  private afterViewChange(): void {
    const range = chart.visibleRange(this.state, this.current());
    const last = this.lastRange;
    const changed =
      range === null
        ? last !== null
        : last === null || range.first !== last.first || range.last !== last.last || range.fromTime !== last.fromTime || range.toTime !== last.toTime;
    if (changed) {
      this.lastRange = range;
      this.emit('visibleRangeChange', range);
    }
    this.maybeRequestHistory();
  }

  private maybeRequestHistory(): void {
    const timeframe = this.timeframe;
    const store = this.current();
    if (store.length === 0) {
      this.requestOnce(timeframe, null);
      return;
    }
    if (this.exhausted.has(timeframe)) return;
    if (chart.leftEdgeIndex(this.state) < this.threshold) this.requestOnce(timeframe, store.timeAt(0));
  }

  private requestOnce(timeframe: Timeframe, before: number | null): void {
    if (this.pending.has(timeframe) && this.pending.get(timeframe) === before) return;
    this.pending.set(timeframe, before);
    this.emit('requestHistory', { timeframe, before });
  }

  private invalidate(layers: number): void {
    const callback = this.options.onInvalidate;
    if (this.destroyed || callback === undefined) return;
    try {
      callback(layers);
    } catch {
      this.counters.handlerErrors++;
    }
  }

  private fail(code: ErrorCode, message: string): void {
    this.emit('error', { code, message });
  }

  private emit<K extends keyof ChartCoreEvents>(event: K, payload: ChartCoreEvents[K]): void {
    const set = this.handlers.get(event);
    if (set === undefined || set.size === 0) return;
    for (const handler of [...set]) {
      try {
        handler(payload);
      } catch {
        this.counters.handlerErrors++;
      }
    }
  }
}

export function createChartCore(options?: ChartCoreOptions): ChartCore {
  return new ChartCore(options);
}
