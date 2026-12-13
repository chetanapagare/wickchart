import { describe, expect, it } from 'vitest';
import { SeriesStore } from '../../../src/core/data/series-store';
import { TIMEFRAME_SECONDS } from '../../../src/core/data/timeframes';
import type { GestureAction } from '../../../src/core/input/types';
import { DEFAULT_RIGHT_MARGIN_BARS, DEFAULT_TIME_LIMITS } from '../../../src/core/scale/time-scale';
import * as ts from '../../../src/core/scale/time-scale';
import {
  MIN_BARS_AFTER_SWITCH,
  applyGesture,
  applySwitch,
  captureAnchor,
  captureSwitch,
  createChartState,
  dragPriceScale,
  hideCrosshair,
  isFollowingLive,
  leftEdgeIndex,
  moveCrosshair,
  pan,
  panBars,
  resetPriceScale,
  resize,
  restoreAnchor,
  scrollToLatest,
  scrollToStart,
  setManualPriceRange,
  switchTimeframe,
  visibleRange,
  zoom,
} from '../../../src/core/state/chart-state';
import { timeAtFloatIndex } from '../../../src/core/state/time-mapping';
import type { Bar, Timeframe } from '../../../src/core/types';

const DAY = 1_700_006_400;

/** Contiguous bars k = from..to-1; prices rise with k so older bars sit lower. */
function bars(tf: Timeframe, from: number, to: number): Bar[] {
  const step = TIMEFRAME_SECONDS[tf];
  return Array.from({ length: to - from }, (_, i) => {
    const k = from + i;
    return { time: DAY + k * step, open: 100 + k, high: 105 + k, low: 95 + k, close: 102 + k };
  });
}

function series(tf: Timeframe, count: number, options = {}): SeriesStore {
  const s = new SeriesStore(tf, options);
  s.setHistory(bars(tf, 0, count));
  return s;
}

const tickAt = (sec: number, price: number, seq: number) => ({ symbol: 'X', time: Math.round(sec * 1000), price, seq });

describe('createChartState', () => {
  it('shows the latest bars and fits the price range to them', () => {
    const s = series('1m', 300);
    const st = createChartState(800, 400, s);
    expect(st.time.width).toBe(800);
    expect(st.price.height).toBe(400);
    expect(st.time.rightIndex).toBeCloseTo(299 + DEFAULT_RIGHT_MARGIN_BARS, 9);
    expect(ts.isLastBarVisible(st.time, 300)).toBe(true);
    expect(st.price.mode).toBe('auto');
    const visible = ts.visibleBars(st.time, 300)!;
    const range = s.priceRange(visible.first, visible.last)!;
    expect(st.price.range.min).toBeLessThan(range.min);
    expect(st.price.range.max).toBeGreaterThan(range.max);
    expect(st.crosshair).toBeNull();
  });

  it('copes with an empty series', () => {
    const st = createChartState(800, 400, new SeriesStore('1m'));
    expect(Number.isFinite(st.time.rightIndex)).toBe(true);
    expect(Number.isFinite(st.price.range.min)).toBe(true);
    expect(isFollowingLive(st, new SeriesStore('1m'))).toBe(false);
  });
});

describe('pan and zoom', () => {
  const s = series('1m', 300);
  const st = createChartState(800, 400, s);

  it('pans so the content follows the pointer, and refits the price range to the new view', () => {
    const after = pan(st, 400, s); // 400 px = 50 bars older
    expect(after.time.rightIndex).toBeCloseTo(st.time.rightIndex - 50, 9);
    expect(after.price.range.max).toBeLessThan(st.price.range.max);
    expect(after.price.mode).toBe('auto');
  });

  it('stops panning at the oldest bars and a bounded margin after the newest', () => {
    expect(pan(st, 1e9, s).time.rightIndex).toBe(DEFAULT_TIME_LIMITS.minVisibleBars - 1);
    expect(pan(st, -1e9, s).time.rightIndex).toBe(299 + DEFAULT_TIME_LIMITS.maxRightOffsetBars);
  });

  it('pans by bars from the keyboard: positive moves toward newer bars', () => {
    const back = pan(st, 400, s);
    expect(panBars(back, 10, s).time.rightIndex).toBeCloseTo(back.time.rightIndex + 10, 9);
    expect(panBars(back, -10, s).time.rightIndex).toBeCloseTo(back.time.rightIndex - 10, 9);
  });

  it('zooms around the anchor: the index under the anchor does not move', () => {
    const back = pan(st, 200, s);
    const before = ts.xToIndex(back.time, 300);
    const after = zoom(back, 2, 300, s);
    expect(after.time.barSpacing).toBeCloseTo(back.time.barSpacing * 2, 9);
    expect(ts.xToIndex(after.time, 300)).toBeCloseTo(before, 9);
  });

  it('zooms around the latest bar when following live and the anchor is null', () => {
    const after = zoom(st, 1.5, null, s);
    expect(ts.indexToX(after.time, 299)).toBeCloseTo(ts.indexToX(st.time, 299), 9);
  });

  it('zooms around the plot centre when scrolled back and the anchor is null', () => {
    const back = pan(st, 400, s);
    const after = zoom(back, 1.5, null, s);
    expect(ts.xToIndex(after.time, 400)).toBeCloseTo(ts.xToIndex(back.time, 400), 9);
  });

  it('respects the bar-spacing limits', () => {
    expect(zoom(st, 1e6, 400, s).time.barSpacing).toBe(DEFAULT_TIME_LIMITS.maxBarSpacing);
    expect(zoom(st, 1e-6, 400, s).time.barSpacing).toBe(DEFAULT_TIME_LIMITS.minBarSpacing);
  });
});

describe('crosshair', () => {
  const s = series('1m', 100);
  const st = createChartState(800, 400, s);

  it('stores the pointer position and hides it again without touching the scales', () => {
    const shown = moveCrosshair(st, 10, 20);
    expect(shown.crosshair).toEqual({ x: 10, y: 20 });
    expect(shown.time).toBe(st.time);
    expect(shown.price).toBe(st.price);
    expect(hideCrosshair(shown).crosshair).toBeNull();
  });

  it('ignores non-finite positions', () => {
    expect(moveCrosshair(st, Number.NaN, 5)).toBe(st);
    expect(moveCrosshair(st, 5, Number.POSITIVE_INFINITY)).toBe(st);
  });
});

describe('scroll shortcuts', () => {
  const s = series('1m', 300);
  const st = createChartState(800, 400, s);

  it('scrollToLatest brings the newest bar back with the default margin', () => {
    const back = pan(st, 3000, s);
    expect(isFollowingLive(back, s)).toBe(false);
    const latest = scrollToLatest(back, s);
    expect(isFollowingLive(latest, s)).toBe(true);
    expect(latest.time.rightIndex).toBeCloseTo(299 + DEFAULT_RIGHT_MARGIN_BARS, 9);
  });

  it('scrollToStart shows the oldest bar fully at the left edge', () => {
    const start = scrollToStart(st, s);
    expect(ts.indexToX(start.time, 0)).toBeCloseTo(start.time.barSpacing / 2, 9);
    expect(isFollowingLive(start, s)).toBe(false);
  });

  it('does nothing harmful on an empty series', () => {
    const empty = new SeriesStore('1m');
    const e = createChartState(800, 400, empty);
    expect(scrollToStart(e, empty)).toBe(e);
    expect(Number.isFinite(scrollToLatest(e, empty).time.rightIndex)).toBe(true);
  });
});

describe('price scale', () => {
  const s = series('1m', 300);
  const st = createChartState(800, 400, s);

  it('a manual range survives panning until it is reset', () => {
    const manual = setManualPriceRange(st, { min: 10, max: 20 });
    expect(manual.price.mode).toBe('manual');
    expect(pan(manual, 400, s).price.range).toEqual({ min: 10, max: 20 });
    const reset = resetPriceScale(manual, s);
    expect(reset.price.mode).toBe('auto');
    expect(reset.price.range.min).toBeGreaterThan(200);
  });

  it('dragging the axis down widens the range and switches to manual', () => {
    const dragged = dragPriceScale(st, 100);
    expect(dragged.price.mode).toBe('manual');
    expect(dragged.price.range.max - dragged.price.range.min).toBeGreaterThan(st.price.range.max - st.price.range.min);
  });
});

describe('resize', () => {
  const s = series('1m', 300);
  const st = createChartState(800, 400, s);

  it('keeps the right edge, changes the sizes and refits the price range', () => {
    const after = resize(st, 400, 300, s);
    expect(after.time.width).toBe(400);
    expect(after.price.height).toBe(300);
    expect(after.time.rightIndex).toBe(st.time.rightIndex);
    expect(after.price.range.min).toBeGreaterThan(st.price.range.min);
  });

  it('ignores a zero, negative or non-finite size', () => {
    expect(resize(st, 0, 300, s)).toBe(st);
    expect(resize(st, 400, -1, s)).toBe(st);
    expect(resize(st, Number.NaN, 300, s)).toBe(st);
  });
});

describe('applyGesture', () => {
  const s = series('1m', 300);
  const st = moveCrosshair(createChartState(800, 400, s), 100, 50);
  const cases: Array<[GestureAction, ReturnType<typeof pan>]> = [
    [{ type: 'pan', dx: 80 }, pan(st, 80, s)],
    [{ type: 'pan-bars', bars: -5 }, panBars(st, -5, s)],
    [{ type: 'zoom', factor: 1.3, anchorX: 250 }, zoom(st, 1.3, 250, s)],
    [{ type: 'zoom', factor: 1.3, anchorX: null }, zoom(st, 1.3, null, s)],
    [{ type: 'crosshair', x: 5, y: 6 }, moveCrosshair(st, 5, 6)],
    [{ type: 'crosshair-hide' }, hideCrosshair(st)],
    [{ type: 'price-scale-drag', dy: 30 }, dragPriceScale(st, 30)],
    [{ type: 'price-scale-reset' }, resetPriceScale(st, s)],
    [{ type: 'scroll-to-latest' }, scrollToLatest(st, s)],
    [{ type: 'scroll-to-start' }, scrollToStart(st, s)],
  ];
  it.each(cases)('maps %j to the matching transition', (action, expected) => {
    expect(applyGesture(st, action, s)).toEqual(expected);
  });
});

describe('view anchors around data changes', () => {
  it('keeps the newest bar at the same x when a bar is appended while following live', () => {
    const s = series('1m', 300);
    const st = createChartState(800, 400, s);
    const anchor = captureAnchor(st, s);
    s.applyTick(tickAt(DAY + 300 * 60 + 5, 500, 1)); // new bar, index 300
    const after = restoreAnchor(st, anchor, s);
    expect(s.length).toBe(301);
    expect(ts.indexToX(after.time, 300)).toBeCloseTo(ts.indexToX(st.time, 299), 9);
  });

  it('keeps the view still when a bar is appended while scrolled back', () => {
    const s = series('1m', 300);
    const st = pan(createChartState(800, 400, s), 400, s);
    const anchor = captureAnchor(st, s);
    s.applyTick(tickAt(DAY + 300 * 60 + 5, 500, 1));
    expect(restoreAnchor(st, anchor, s).time.rightIndex).toBeCloseTo(st.time.rightIndex, 9);
  });

  it('keeps the same time at the same x when older history is prepended', () => {
    const s = new SeriesStore('1m');
    s.setHistory(bars('1m', 100, 300));
    const st = pan(createChartState(800, 400, s), 400, s);
    const timeAtRightEdge = timeAtFloatIndex(s, ts.xToIndex(st.time, 800));
    const anchor = captureAnchor(st, s);
    const result = s.mergeBars(bars('1m', 0, 100));
    expect(result.insertedBeforeFirst).toBe(100);
    const after = restoreAnchor(st, anchor, s);
    expect(after.time.rightIndex).toBeCloseTo(st.time.rightIndex + 100, 9);
    expect(timeAtFloatIndex(s, ts.xToIndex(after.time, 800))).toBeCloseTo(timeAtRightEdge, 3);
  });

  it('keeps the same time at the same x when the oldest bars are trimmed', () => {
    const s = series('1m', 100, { capacity: 100 });
    const st = pan(createChartState(800, 400, s), 100, s);
    const timeAtRightEdge = timeAtFloatIndex(s, ts.xToIndex(st.time, 800));
    const anchor = captureAnchor(st, s);
    const result = s.applyTick(tickAt(DAY + 100 * 60, 500, 1));
    expect(result.status === 'applied' && result.dropped).toBeGreaterThan(0);
    const after = restoreAnchor(st, anchor, s);
    expect(timeAtFloatIndex(s, ts.xToIndex(after.time, 800))).toBeCloseTo(timeAtRightEdge, 3);
  });

  it('shows the latest bars when there was nothing to anchor to (first load)', () => {
    const s = new SeriesStore('1m');
    const st = createChartState(800, 400, s);
    const anchor = captureAnchor(st, s);
    expect(anchor).toBeNull();
    s.setHistory(bars('1m', 0, 300));
    const after = restoreAnchor(st, anchor, s);
    expect(after.time.rightIndex).toBeCloseTo(299 + DEFAULT_RIGHT_MARGIN_BARS, 9);
    expect(after.price.range.max).toBeGreaterThan(300);
  });
});

describe('switchTimeframe (time-anchored, L4-2)', () => {
  const s1m = series('1m', 600);
  const s15m = series('15m', 40);

  it('keeps the moment under the crosshair at the same x', () => {
    let st = pan(createChartState(800, 400, s1m), 800, s1m);
    st = moveCrosshair(st, 300, 120);
    const moment = timeAtFloatIndex(s1m, ts.xToIndex(st.time, 300));
    const after = switchTimeframe(st, s1m, s15m);
    expect(timeAtFloatIndex(s15m, ts.xToIndex(after.time, 300))).toBeCloseTo(moment, 3);
    expect(after.crosshair).toEqual({ x: 300, y: 120 });
  });

  it('keeps the moment at the plot centre when scrolled back and there is no crosshair', () => {
    const st = pan(createChartState(800, 400, s1m), 800, s1m);
    const moment = timeAtFloatIndex(s1m, ts.xToIndex(st.time, 400));
    const after = switchTimeframe(st, s1m, s15m);
    expect(timeAtFloatIndex(s15m, ts.xToIndex(after.time, 400))).toBeCloseTo(moment, 3);
  });

  it('keeps the newest bar at the same x when following live', () => {
    const st = createChartState(800, 400, s1m);
    const after = switchTimeframe(st, s1m, s15m);
    expect(ts.indexToX(after.time, 39)).toBeCloseTo(ts.indexToX(st.time, 599), 6);
    expect(isFollowingLive(after, s15m)).toBe(true);
  });

  it('keeps a comparable time span, but never fewer than the minimum number of bars', () => {
    const st = createChartState(800, 400, s1m); // 100 one-minute bars = 6.7 fifteen-minute bars
    const coarse = switchTimeframe(st, s1m, s15m);
    expect(coarse.time.width / coarse.time.barSpacing).toBeCloseTo(MIN_BARS_AFTER_SWITCH, 6);
    const same = switchTimeframe(st, s1m, s1m);
    expect(same.time.barSpacing).toBeCloseTo(st.time.barSpacing, 9);
    expect(same.time.rightIndex).toBeCloseTo(st.time.rightIndex, 9);
  });

  it('zooms in on a finer timeframe to show the same span, within the spacing limits', () => {
    const st = createChartState(800, 400, s15m);
    const fine = switchTimeframe(st, s15m, s1m);
    expect(fine.time.barSpacing).toBeGreaterThanOrEqual(DEFAULT_TIME_LIMITS.minBarSpacing);
    expect(fine.time.barSpacing).toBeLessThan(st.time.barSpacing);
    expect(ts.isLastBarVisible(fine.time, 600)).toBe(true);
  });

  it('returns to automatic price scaling for the new timeframe', () => {
    const manual = setManualPriceRange(createChartState(800, 400, s1m), { min: 1, max: 2 });
    const after = switchTimeframe(manual, s1m, s15m);
    expect(after.price.mode).toBe('auto');
    expect(after.price.range.min).toBeGreaterThan(50);
  });

  it('handles an empty source (first load) and an empty target', () => {
    const empty = new SeriesStore('1m');
    const fresh = createChartState(800, 400, empty);
    const loaded = switchTimeframe(fresh, empty, s15m);
    expect(loaded.time.rightIndex).toBeCloseTo(39 + DEFAULT_RIGHT_MARGIN_BARS, 9);
    const st = createChartState(800, 400, s1m);
    const toEmpty = switchTimeframe(st, s1m, new SeriesStore('5m'));
    expect(toEmpty.time).toEqual(st.time);
  });
});

describe('visible range helpers', () => {
  const s = series('1m', 300);
  const st = createChartState(800, 400, s);

  it('reports the visible bars and times', () => {
    const r = visibleRange(st, s)!;
    expect(r.last).toBe(299);
    expect(r.first).toBe(Math.ceil(ts.xToIndex(st.time, 0) - 0.5));
    expect(r.fromTime).toBeLessThan(r.toTime);
    expect(r.toTime).toBeGreaterThan(DAY + 299 * 60);
  });

  it('reports nothing for an empty series', () => {
    expect(visibleRange(createChartState(800, 400, new SeriesStore('1m')), new SeriesStore('1m'))).toBeNull();
  });

  it('leftEdgeIndex is the fractional index at x = 0', () => {
    expect(leftEdgeIndex(st)).toBeCloseTo(ts.xToIndex(st.time, 0), 9);
    expect(leftEdgeIndex(scrollToStart(st, s))).toBeLessThan(1);
  });
});

describe('captureSwitch / applySwitch (switching before the target is loaded)', () => {
  const s1m = series('1m', 600);
  const s15m = series('15m', 40);

  it('applying a captured switch gives exactly what switchTimeframe gives', () => {
    let st = pan(createChartState(800, 400, s1m), 800, s1m);
    st = moveCrosshair(st, 300, 120);
    const anchor = captureSwitch(st, s1m);
    expect(anchor).not.toBeNull();
    expect(applySwitch(st, anchor!, s15m)).toEqual(switchTimeframe(st, s1m, s15m));
  });

  it('can be applied later, with a different target, and still shows the captured moment', () => {
    const st = pan(createChartState(800, 400, s1m), 800, s1m);
    const moment = timeAtFloatIndex(s1m, ts.xToIndex(st.time, 400));
    const anchor = captureSwitch(st, s1m)!;
    const after = applySwitch(st, anchor, s15m);
    expect(timeAtFloatIndex(s15m, ts.xToIndex(after.time, 400))).toBeCloseTo(moment, 3);
  });

  it('keeps the anchor proportionally in place when the plot was resized in between', () => {
    const st = pan(createChartState(800, 400, s1m), 800, s1m);
    const moment = timeAtFloatIndex(s1m, ts.xToIndex(st.time, 400));
    const anchor = captureSwitch(st, s1m)!;
    const narrow = resize(st, 400, 400, s1m);
    const after = applySwitch(narrow, anchor, s15m);
    expect(timeAtFloatIndex(s15m, ts.xToIndex(after.time, 200))).toBeCloseTo(moment, 3);
  });

  it('follows the live edge when it was following live', () => {
    const st = createChartState(800, 400, s1m);
    const after = applySwitch(st, captureSwitch(st, s1m)!, s15m);
    expect(isFollowingLive(after, s15m)).toBe(true);
  });

  it('captures nothing from an empty source, and leaves the state alone for an empty target', () => {
    const empty = new SeriesStore('1m');
    expect(captureSwitch(createChartState(800, 400, empty), empty)).toBeNull();
    const st = createChartState(800, 400, s1m);
    expect(applySwitch(st, captureSwitch(st, s1m)!, new SeriesStore('5m'))).toBe(st);
  });
});
