import type { SeriesView } from '../data/series-view';
import type { GestureAction } from '../input/types';
import * as ps from '../scale/price-scale';
import * as ts from '../scale/time-scale';
import type { PriceRange, PriceScaleState, TimeScaleLimits, TimeScaleState } from '../scale/types';
import { floatIndexAtTime, timeAtFloatIndex } from './time-mapping';

/** After a timeframe switch the view shows at least this many bars, so a coarse timeframe is never two giant candles. */
export const MIN_BARS_AFTER_SWITCH = 30;

export interface Crosshair {
  x: number;
  y: number;
}

/** Everything about the view that is not data. Immutable: every transition returns a new object. */
export interface ChartState {
  readonly time: TimeScaleState;
  readonly price: PriceScaleState;
  readonly limits: TimeScaleLimits;
  readonly crosshair: Crosshair | null;
}

/** Where the view was before the data changed, so it can be put back by time (see restoreAnchor). */
export interface ViewAnchor {
  /** Time at the right edge of the plot. */
  time: number;
  /** The newest bar was visible: the view follows live data. */
  following: boolean;
  /** Bars of empty space right of the newest bar (only meaningful when following). */
  marginBars: number;
}

export interface VisibleRange {
  first: number;
  last: number;
  /** Time at x = 0 and x = width (epoch seconds). */
  fromTime: number;
  toTime: number;
}

/** Re-fits an automatic price scale to the bars now in view. Manual scales are left alone. */
function refit(state: ChartState, series: SeriesView): ChartState {
  if (state.price.mode !== 'auto') return state;
  const visible = ts.visibleBars(state.time, series.length);
  const range = visible === null ? null : series.priceRange(visible.first, visible.last);
  const price = ps.withVisibleBars(state.price, range);
  return price === state.price ? state : { ...state, price };
}

/** Fits the price scale to the bars in view. Call after the data changed without moving the view. */
export function refitPrice(state: ChartState, series: SeriesView): ChartState {
  return refit(state, series);
}

export function createChartState(
  width: number,
  height: number,
  series: SeriesView,
  limits: TimeScaleLimits = ts.DEFAULT_TIME_LIMITS,
): ChartState {
  const state: ChartState = {
    time: ts.createTimeScale(width, series.length, limits),
    price: ps.createPriceScale(height, { min: 0, max: 1 }),
    limits,
    crosshair: null,
  };
  return refit(state, series);
}

/** Keeps the right edge fixed. A zero, negative or non-finite size (a hidden container) is ignored. */
export function resize(state: ChartState, width: number, height: number, series: SeriesView): ChartState {
  if (!(width > 0 && height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return state;
  const time = ts.resizeWidth(state.time, width, series.length, state.limits);
  return refit({ ...state, time, price: ps.resizeHeight(state.price, height) }, series);
}

/** dx > 0: the content follows the pointer to the right, revealing older bars. */
export function pan(state: ChartState, dx: number, series: SeriesView): ChartState {
  return refit({ ...state, time: ts.panByPixels(state.time, dx, series.length, state.limits) }, series);
}

/** bars > 0 moves the view toward newer bars. */
export function panBars(state: ChartState, bars: number, series: SeriesView): ChartState {
  return refit({ ...state, time: ts.panByBars(state.time, bars, series.length, state.limits) }, series);
}

/** True when the newest bar is in view: the chart follows live data. */
export function isFollowingLive(state: ChartState, series: SeriesView): boolean {
  return ts.isLastBarVisible(state.time, series.length);
}

/**
 * factor > 1 zooms in. A null anchor means "the keyboard": the newest bar when following live,
 * so it stays put, otherwise the plot centre.
 */
export function zoom(state: ChartState, factor: number, anchorX: number | null, series: SeriesView): ChartState {
  const x = anchorX ?? (isFollowingLive(state, series) ? ts.indexToX(state.time, series.length - 1) : state.time.width / 2);
  return refit({ ...state, time: ts.zoomAt(state.time, factor, x, series.length, state.limits) }, series);
}

export function moveCrosshair(state: ChartState, x: number, y: number): ChartState {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return state;
  return { ...state, crosshair: { x, y } };
}

export function hideCrosshair(state: ChartState): ChartState {
  return state.crosshair === null ? state : { ...state, crosshair: null };
}

export function scrollToLatest(state: ChartState, series: SeriesView): ChartState {
  return refit({ ...state, time: ts.scrollToLatest(state.time, series.length, state.limits) }, series);
}

/** Puts the oldest bar fully inside the left edge. */
export function scrollToStart(state: ChartState, series: SeriesView): ChartState {
  if (series.length === 0) return state;
  const rightIndex = state.time.width / state.time.barSpacing - 0.5;
  const time = ts.clampRightIndex({ ...state.time, rightIndex }, series.length, state.limits);
  return refit({ ...state, time }, series);
}

export function setManualPriceRange(state: ChartState, range: PriceRange): ChartState {
  return { ...state, price: ps.setManualRange(state.price, range) };
}

/** Price-axis drag: dy > 0 (down) widens the range; the scale becomes manual. */
export function dragPriceScale(state: ChartState, dy: number): ChartState {
  return { ...state, price: ps.dragScale(state.price, dy) };
}

export function resetPriceScale(state: ChartState, series: SeriesView): ChartState {
  return refit({ ...state, price: ps.resetToAuto(state.price) }, series);
}

/** The one place a gesture action becomes a state transition. */
export function applyGesture(state: ChartState, action: GestureAction, series: SeriesView): ChartState {
  switch (action.type) {
    case 'pan':
      return pan(state, action.dx, series);
    case 'pan-bars':
      return panBars(state, action.bars, series);
    case 'zoom':
      return zoom(state, action.factor, action.anchorX, series);
    case 'crosshair':
      return moveCrosshair(state, action.x, action.y);
    case 'crosshair-hide':
      return hideCrosshair(state);
    case 'price-scale-drag':
      return dragPriceScale(state, action.dy);
    case 'price-scale-reset':
      return resetPriceScale(state, series);
    case 'scroll-to-latest':
      return scrollToLatest(state, series);
    case 'scroll-to-start':
      return scrollToStart(state, series);
  }
}

// ----------------------------------------------------- data changes and anchors

/**
 * Call BEFORE the data changes (a bar appended or inserted, older history prepended, bars trimmed,
 * a refreshed window merged). Null when there is nothing to anchor to yet (first load).
 */
export function captureAnchor(state: ChartState, series: SeriesView): ViewAnchor | null {
  if (series.length === 0) return null;
  return {
    time: timeAtFloatIndex(series, state.time.rightIndex),
    following: ts.isLastBarVisible(state.time, series.length),
    marginBars: state.time.rightIndex - (series.length - 1),
  };
}

/**
 * Call AFTER the data changed. A view that followed live keeps its margin after the newest bar;
 * any other view keeps the same TIME at the right edge, whatever happened to the indices before it.
 * A null anchor (first load) shows the latest bars.
 */
export function restoreAnchor(state: ChartState, anchor: ViewAnchor | null, series: SeriesView): ChartState {
  if (series.length === 0) return state;
  if (anchor === null) return scrollToLatest(state, series);
  const rightIndex = anchor.following ? series.length - 1 + anchor.marginBars : floatIndexAtTime(series, anchor.time);
  if (!Number.isFinite(rightIndex)) return scrollToLatest(state, series);
  const time = ts.clampRightIndex({ ...state.time, rightIndex }, series.length, state.limits);
  return refit({ ...state, time }, series);
}

/**
 * What a timeframe switch remembers about the view it leaves: the moment to keep in place, where it was on
 * screen, and how much time was visible. It can be applied later, so a switch to a timeframe whose history
 * is still loading keeps the moment too (decision D18).
 */
export interface SwitchAnchor {
  /** The moment to keep in place (epoch seconds). */
  time: number;
  /** Where that moment was in the plot (CSS px), and the plot width it was measured in. */
  x: number;
  width: number;
  /** The time that was on screen. */
  leftTime: number;
  rightTime: number;
  /** Following live with no crosshair: keep the newest bar at `x` instead of a fixed moment. */
  liveEdge: boolean;
}

/**
 * The anchor of a time-anchored switch (decision L4-2): the moment under the crosshair; else, when following
 * live, the newest bar; else the plot centre. Null when there is nothing on screen to anchor to.
 */
export function captureSwitch(state: ChartState, from: SeriesView): SwitchAnchor | null {
  if (from.length === 0) return null;
  const t = state.time;
  const following = ts.isLastBarVisible(t, from.length);
  const x = state.crosshair !== null ? state.crosshair.x : following ? ts.indexToX(t, from.length - 1) : t.width / 2;
  return {
    time: timeAtFloatIndex(from, ts.xToIndex(t, x)),
    x,
    width: t.width,
    leftTime: timeAtFloatIndex(from, ts.xToIndex(t, 0)),
    rightTime: timeAtFloatIndex(from, ts.xToIndex(t, t.width)),
    liveEdge: state.crosshair === null && following,
  };
}

/**
 * Shows `to` with the captured moment at the same x (scaled if the plot was resized meanwhile). The time span on
 * screen stays comparable, with at least MIN_BARS_AFTER_SWITCH bars. The price scale returns to auto.
 */
export function applySwitch(state: ChartState, anchor: SwitchAnchor, to: SeriesView): ChartState {
  if (to.length === 0) return state;
  const t = state.time;
  const anchorX = anchor.width > 0 ? anchor.x * (t.width / anchor.width) : t.width / 2;
  const span = floatIndexAtTime(to, anchor.rightTime) - floatIndexAtTime(to, anchor.leftTime);
  const bars = Number.isFinite(span) && span > MIN_BARS_AFTER_SWITCH ? span : MIN_BARS_AFTER_SWITCH;
  const barSpacing = ts.clampSpacing(t.width / bars, state.limits);

  const anchorIndex = anchor.liveEdge ? to.length - 1 : floatIndexAtTime(to, anchor.time);
  const rightIndex = anchorIndex + (t.width - anchorX) / barSpacing;
  if (!Number.isFinite(rightIndex)) return scrollToLatest({ ...state, price: ps.resetToAuto(state.price) }, to);

  const time = ts.clampRightIndex({ ...t, barSpacing, rightIndex }, to.length, state.limits);
  return refit({ ...state, time, price: ps.resetToAuto(state.price) }, to);
}

/** Time-anchored timeframe switch (decision L4-2) when both series are at hand: capture, then apply. */
export function switchTimeframe(state: ChartState, from: SeriesView, to: SeriesView): ChartState {
  if (to.length === 0) return state;
  const anchor = captureSwitch(state, from);
  if (anchor === null) return scrollToLatest({ ...state, price: ps.resetToAuto(state.price) }, to);
  return applySwitch(state, anchor, to);
}

// ---------------------------------------------------------------- read-outs

/** Bars and times in view, for the `visibleRangeChange` event and the API. Null when there is no data. */
export function visibleRange(state: ChartState, series: SeriesView): VisibleRange | null {
  const bars = ts.visibleBars(state.time, series.length);
  if (bars === null) return null;
  return {
    first: bars.first,
    last: bars.last,
    fromTime: timeAtFloatIndex(series, ts.xToIndex(state.time, 0)),
    toTime: timeAtFloatIndex(series, ts.xToIndex(state.time, state.time.width)),
  };
}

/** Fractional index at the left edge. Below a small threshold the chart should ask for older history. */
export function leftEdgeIndex(state: ChartState): number {
  return ts.xToIndex(state.time, 0);
}
