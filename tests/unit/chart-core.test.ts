import { describe, expect, it } from 'vitest';
import { createChartCore } from '../../src/core/chart-core';
import type { ChartCore, ChartCoreEvents, ChartCoreOptions } from '../../src/core/chart-core';
import { FLAG_REPAIRED } from '../../src/core/data/series-store';
import { TIMEFRAME_SECONDS } from '../../src/core/data/timeframes';
import { LAYER_ALL, LAYER_MAIN, LAYER_OVERLAY } from '../../src/core/layers';
import * as ts from '../../src/core/scale/time-scale';
import { isFollowingLive } from '../../src/core/state/chart-state';
import { timeAtFloatIndex } from '../../src/core/state/time-mapping';
import type { Bar, Tick, Timeframe } from '../../src/core/types';

const DAY = 1_700_006_400;

function bars(tf: Timeframe, from: number, to: number): Bar[] {
  const step = TIMEFRAME_SECONDS[tf];
  return Array.from({ length: to - from }, (_, i) => {
    const k = from + i;
    return { time: DAY + k * step, open: 100 + k, high: 105 + k, low: 95 + k, close: 102 + k };
  });
}

const tick = (sec: number, price: number, seq: number, symbol = 'BTC/USD'): Tick => ({
  symbol,
  time: Math.round(sec * 1000),
  price,
  seq,
});

function setup(options: ChartCoreOptions = {}) {
  const invalidations: number[] = [];
  const c = createChartCore({ width: 800, height: 400, symbol: 'BTC/USD', onInvalidate: (l) => invalidations.push(l), ...options });
  return { c, invalidations };
}

function collect<K extends keyof ChartCoreEvents>(c: ChartCore, event: K): Array<ChartCoreEvents[K]> {
  const out: Array<ChartCoreEvents[K]> = [];
  c.on(event, (payload) => out.push(payload));
  return out;
}

describe('createChartCore: basics', () => {
  it('starts with sensible defaults and zeroed stats', () => {
    const c = createChartCore();
    expect(c.getTimeframe()).toBe('1m');
    expect(c.getSymbol()).toBeNull();
    expect(c.getState().time.width).toBe(800);
    expect(c.getState().price.height).toBe(400);
    expect(c.animating).toBe(false);
    expect(c.stats()).toEqual({
      ticksApplied: 0,
      ticksDuplicate: 0,
      ticksSealed: 0,
      ticksRejected: 0,
      ticksIgnored: 0,
      barsRejected: 0,
      barsRepaired: 0,
      handlerErrors: 0,
    });
    c.destroy();
  });

  it('asks for history once when the symbol is set, and not again while that request is pending', () => {
    const { c } = setup({ symbol: 'ETH/USD' });
    const requests = collect(c, 'requestHistory');
    c.setSymbol('BTC/USD');
    expect(requests).toEqual([{ timeframe: '1m', before: null }]);
    c.resize(900, 400);
    expect(requests).toHaveLength(1);
  });

  it('shows the latest bars after the first history load and reports the visible range', () => {
    const { c, invalidations } = setup();
    const ranges = collect(c, 'visibleRangeChange');
    c.setSymbol('BTC/USD');
    const result = c.setHistory('1m', bars('1m', 0, 300));
    expect(result).toMatchObject({ accepted: 300, rejected: 0 });
    expect(isFollowingLive(c.getState(), c.getSeries())).toBe(true);
    expect(ranges.at(-1)?.last).toBe(299);
    expect(invalidations.at(-1)).toBe(LAYER_ALL);
  });

  it('reports rejected history bars as one error event', () => {
    const { c } = setup();
    const errors = collect(c, 'error');
    const bad = { time: DAY, open: 5, high: 1, low: 9, close: 5 };
    const result = c.setHistory('1m', [bad, bad, ...bars('1m', 0, 3)]);
    expect(result).toMatchObject({ accepted: 3, rejected: 2 });
    expect(errors).toEqual([{ code: 'invalid-bar', message: expect.stringContaining('2 bars rejected') }]);
    expect(c.stats().barsRejected).toBe(2);
  });

  it('refuses an unknown timeframe without throwing', () => {
    const { c } = setup();
    const errors = collect(c, 'error');
    expect(c.setHistory('2m' as Timeframe, bars('1m', 0, 3))).toBeNull();
    expect(errors).toEqual([{ code: 'invalid-argument', message: expect.any(String) }]);
  });
});

describe('createChartCore: live ticks', () => {
  it('routes a tick to every cached timeframe of the symbol', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 100));
    c.setHistory('5m', bars('5m', 0, 20));
    expect(c.pushTick(tick(DAY + 100 * 60 + 5, 500, 1))).toMatchObject({ status: 'applied', created: true });
    expect(c.getSeries().length).toBe(101);
    c.setTimeframe('5m');
    expect(c.getSeries().length).toBe(21);
    expect(c.getSeries().lastBar()?.close).toBe(500);
  });

  it('ignores ticks of another symbol, and accepts any symbol when none is set', () => {
    const { c } = setup();
    expect(c.pushTick(tick(DAY, 5, 1, 'ETH/USD'))).toEqual({ status: 'ignored' });
    expect(c.stats().ticksIgnored).toBe(1);
    expect(c.getSeries().length).toBe(0);
    const open = createChartCore({ symbol: null });
    expect(open.pushTick(tick(DAY, 5, 1, 'ETH/USD')).status).toBe('applied');
  });

  it('counts duplicates and reports invalid ticks as error events', () => {
    const { c } = setup();
    const errors = collect(c, 'error');
    expect(c.pushTick(tick(DAY + 5, 7, 1)).status).toBe('applied');
    expect(c.pushTick(tick(DAY + 5, 7, 1)).status).toBe('duplicate');
    expect(c.pushTick({ ...tick(DAY, 5, 9), price: Number.NaN }).status).toBe('rejected');
    expect(errors).toEqual([{ code: 'invalid-tick', message: expect.any(String) }]);
    expect(c.stats()).toMatchObject({ ticksApplied: 1, ticksDuplicate: 1, ticksRejected: 1 });
  });

  it('accepts restarted seq numbers after newProxyRun(), keeping the bar open', () => {
    const { c } = setup();
    c.pushTick(tick(DAY + 5, 10, 1));
    c.pushTick(tick(DAY + 6, 12, 2));
    expect(c.pushTick(tick(DAY + 7, 20, 1)).status).toBe('duplicate');
    c.newProxyRun();
    expect(c.pushTick(tick(DAY + 7, 20, 1)).status).toBe('applied');
    const last = c.getSeries().lastBar();
    expect(last).toMatchObject({ open: 10, high: 20, low: 10, close: 20 });
  });

  it('redraws only what a tick can change', () => {
    const { c, invalidations } = setup();
    c.setHistory('1m', bars('1m', 0, 100));
    invalidations.length = 0;
    c.pushTick(tick(DAY + 99 * 60 + 5, 201, 1)); // same close, inside the price range
    expect(invalidations).toEqual([LAYER_MAIN | LAYER_OVERLAY]);
    invalidations.length = 0;
    c.pushTick(tick(DAY + 99 * 60 + 6, 250, 2)); // new high: the price axis changes
    expect(invalidations).toEqual([LAYER_ALL]);
  });

  it('keeps the newest bar still while following live, and the view still when scrolled back', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 300));
    const live = c.getState();
    c.pushTick(tick(DAY + 300 * 60 + 5, 500, 1));
    expect(ts.indexToX(c.getState().time, 300)).toBeCloseTo(ts.indexToX(live.time, 299), 9);

    c.dispatch({ type: 'pan', dx: 400 });
    const back = c.getState();
    c.pushTick(tick(DAY + 301 * 60 + 5, 501, 2));
    expect(c.getState().time.rightIndex).toBeCloseTo(back.time.rightIndex, 9);
  });

  it('announces a gap when a live tick arrives after missing intervals', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 10));
    const gaps = collect(c, 'gapDetected');
    c.pushTick(tick(DAY + 15 * 60 + 5, 120, 1));
    expect(gaps).toEqual([{ timeframe: '1m', fromTime: DAY + 10 * 60, toTime: DAY + 15 * 60, missingBars: 5 }]);
    c.pushTick(tick(DAY + 16 * 60 + 5, 121, 2));
    expect(gaps).toHaveLength(1);
  });
});

describe('createChartCore: lazy history', () => {
  it('asks for older bars at the left edge once, and stops when nothing older exists', () => {
    const { c } = setup({ requestHistoryThresholdBars: 20 });
    c.setSymbol('BTC/USD');
    c.setHistory('1m', bars('1m', 100, 300));
    const requests = collect(c, 'requestHistory');

    c.dispatch({ type: 'pan', dx: 800 }); // 100 bars back: the left edge is near the oldest bar
    expect(requests).toEqual([{ timeframe: '1m', before: DAY + 100 * 60 }]);
    c.dispatch({ type: 'pan', dx: 10 });
    expect(requests).toHaveLength(1);

    const result = c.prependHistory('1m', bars('1m', 0, 100));
    expect(result).toMatchObject({ inserted: 100, insertedBeforeFirst: 100 });
    expect(requests).toHaveLength(1);

    c.dispatch({ type: 'pan', dx: 1600 });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual({ timeframe: '1m', before: DAY });

    c.prependHistory('1m', []);
    c.dispatch({ type: 'pan', dx: 10 });
    expect(requests).toHaveLength(2);
  });

  it('asks again after a failed request', () => {
    const { c } = setup({ requestHistoryThresholdBars: 20 });
    c.setHistory('1m', bars('1m', 100, 300));
    const requests = collect(c, 'requestHistory');
    c.dispatch({ type: 'pan', dx: 800 });
    expect(requests).toHaveLength(1);
    c.historyFailed('1m');
    c.dispatch({ type: 'pan', dx: 8 });
    expect(requests).toHaveLength(2);
  });

  it('keeps the same time at the same x when older bars are prepended', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 100, 300));
    c.dispatch({ type: 'pan', dx: 400 });
    const before = c.getState();
    const moment = timeAtFloatIndex(c.getSeries(), ts.xToIndex(before.time, 800));
    c.prependHistory('1m', bars('1m', 0, 100));
    expect(timeAtFloatIndex(c.getSeries(), ts.xToIndex(c.getState().time, 800))).toBeCloseTo(moment, 3);
  });

  it('flags backfilled bars as repaired and counts them', () => {
    const { c } = setup();
    c.setHistory('1m', [...bars('1m', 0, 1), ...bars('1m', 3, 4)]);
    const result = c.backfillHistory('1m', bars('1m', 1, 3));
    expect(result).toMatchObject({ inserted: 2 });
    const flags = Array.from(c.getSeries().columns().flags);
    expect(flags.map((f) => (f & FLAG_REPAIRED) !== 0)).toEqual([false, true, true, false]);
    expect(c.stats().barsRepaired).toBe(2);
  });

  it('merges a single provider bar into the active series', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 10));
    c.pushBar({ time: DAY + 10 * 60, open: 1, high: 2, low: 1, close: 2 });
    expect(c.getSeries().length).toBe(11);
    expect(c.getSeries().lastBar()).toEqual({ time: DAY + 10 * 60, open: 1, high: 2, low: 1, close: 2 });
  });
});

describe('createChartCore: timeframes and symbols', () => {
  it('switches timeframe, keeps the crosshair moment, and announces the change', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 600));
    c.setHistory('5m', bars('5m', 0, 120));
    const changes = collect(c, 'timeframeChange');
    c.dispatch({ type: 'pan', dx: 800 });
    c.dispatch({ type: 'crosshair', x: 300, y: 100 });
    const moment = timeAtFloatIndex(c.getSeries(), ts.xToIndex(c.getState().time, 300));
    c.setTimeframe('5m');
    expect(changes).toEqual([{ timeframe: '5m' }]);
    expect(c.getTimeframe()).toBe('5m');
    expect(timeAtFloatIndex(c.getSeries(), ts.xToIndex(c.getState().time, 300))).toBeCloseTo(moment, 3);
  });

  it('ignores the current timeframe, rejects unknown ones, and asks for history when the target is empty', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 50));
    const changes = collect(c, 'timeframeChange');
    const errors = collect(c, 'error');
    const requests = collect(c, 'requestHistory');
    c.setTimeframe('1m');
    expect(changes).toHaveLength(0);
    c.setTimeframe('2m' as Timeframe);
    expect(errors).toEqual([{ code: 'invalid-argument', message: expect.any(String) }]);
    expect(c.getTimeframe()).toBe('1m');
    c.setTimeframe('15m');
    expect(requests).toEqual([{ timeframe: '15m', before: null }]);
    expect(changes).toEqual([{ timeframe: '15m' }]);
  });

  it('evicts the least recently used cached timeframe beyond the limit, never the active one', () => {
    const { c } = setup({ maxStores: 2 });
    c.setHistory('1m', bars('1m', 0, 50));
    c.setHistory('5m', bars('5m', 0, 50));
    c.setHistory('15m', bars('15m', 0, 50));
    const requests = collect(c, 'requestHistory');
    c.setTimeframe('5m');
    expect(requests).toContainEqual({ timeframe: '5m', before: null });
  });

  it('drops all cached data when the symbol changes', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 50));
    c.setSymbol('ETH/USD');
    expect(c.getSymbol()).toBe('ETH/USD');
    expect(c.getSeries().length).toBe(0);
    expect(c.pushTick(tick(DAY, 5, 1, 'BTC/USD')).status).toBe('ignored');
    expect(c.pushTick(tick(DAY, 5, 2, 'ETH/USD')).status).toBe('applied');
  });
});

describe('createChartCore: input, resize and redraw flags', () => {
  it('turns pointer and wheel input into pan and zoom', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 300));
    const start = c.getState();
    c.input({ type: 'pointerdown', id: 1, kind: 'mouse', x: 400, y: 200, t: 0, zone: 'plot', button: 0 });
    c.input({ type: 'pointermove', id: 1, kind: 'mouse', x: 300, y: 200, t: 16, zone: 'plot' });
    c.input({ type: 'pointerup', id: 1, kind: 'mouse', x: 300, y: 200, t: 32, zone: 'plot' });
    expect(c.getState().time.rightIndex).toBeCloseTo(start.time.rightIndex + 12.5, 9);
    const before = c.getState().time.barSpacing;
    c.input({ type: 'wheel', x: 400, y: 200, dx: 0, dy: -100, unit: 'pixel', ctrl: false, shift: false, zone: 'plot', t: 100 });
    expect(c.getState().time.barSpacing).toBeGreaterThan(before);
  });

  it('redraws only the overlay for a crosshair move, and reports what is under it', () => {
    const { c, invalidations } = setup();
    c.setHistory('1m', bars('1m', 0, 100));
    const moves = collect(c, 'crosshairMove');
    invalidations.length = 0;
    c.dispatch({ type: 'crosshair', x: 776, y: 100 });
    expect(invalidations).toEqual([LAYER_OVERLAY]);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ x: 776, y: 100, index: 99 });
    expect(moves[0]?.bar?.time).toBe(DAY + 99 * 60);
    c.dispatch({ type: 'crosshair-hide' });
    expect(moves.at(-1)).toBeNull();
    c.dispatch({ type: 'crosshair-hide' });
    expect(moves).toHaveLength(2);
  });

  it('ignores a pan of zero pixels (a vertical drag)', () => {
    const { c, invalidations } = setup();
    c.setHistory('1m', bars('1m', 0, 100));
    invalidations.length = 0;
    c.dispatch({ type: 'pan', dx: 0 });
    expect(invalidations).toHaveLength(0);
  });

  it('resizes, redraws everything, and ignores an empty size', () => {
    const { c, invalidations } = setup();
    c.setHistory('1m', bars('1m', 0, 100));
    invalidations.length = 0;
    c.resize(500, 300);
    expect(c.getState().time.width).toBe(500);
    expect(c.getState().price.height).toBe(300);
    expect(invalidations).toEqual([LAYER_ALL]);
    c.resize(0, 300);
    expect(c.getState().time.width).toBe(500);
    expect(invalidations).toHaveLength(1);
  });

  it('does not redraw for a series that is not on screen', () => {
    const { c, invalidations } = setup();
    c.setHistory('1m', bars('1m', 0, 50));
    invalidations.length = 0;
    c.setHistory('5m', bars('5m', 0, 50));
    expect(invalidations).toHaveLength(0);
  });
});

describe('createChartCore: events and teardown', () => {
  it('isolates a throwing handler from the others and from the core', () => {
    const { c } = setup();
    const calls: string[] = [];
    c.on('error', () => {
      throw new Error('boom');
    });
    c.on('error', () => calls.push('second'));
    expect(() => c.pushTick({} as Tick)).not.toThrow();
    expect(calls).toEqual(['second']);
    expect(c.stats().handlerErrors).toBe(1);
  });

  it('stops calling a handler after off()', () => {
    const { c } = setup();
    const calls: number[] = [];
    const handler = () => calls.push(1);
    c.on('error', handler);
    c.pushTick({} as Tick);
    c.off('error', handler);
    c.pushTick({} as Tick);
    expect(calls).toHaveLength(1);
  });

  it('makes every method a safe no-op after destroy(), and destroy() twice is safe', () => {
    const { c, invalidations } = setup();
    c.setHistory('1m', bars('1m', 0, 50));
    const errors = collect(c, 'error');
    const state = c.getState();
    c.destroy();
    c.destroy();
    invalidations.length = 0;
    expect(c.pushTick(tick(DAY, 5, 1))).toEqual({ status: 'ignored' });
    expect(c.setHistory('1m', bars('1m', 0, 5))).toBeNull();
    expect(() => {
      c.setTimeframe('5m');
      c.setSymbol('X');
      c.resize(10, 10);
      c.dispatch({ type: 'pan', dx: 5 });
      c.input({ type: 'tick', t: 1 });
      c.scrollToLatest();
      c.newProxyRun();
      c.on('error', () => undefined);
    }).not.toThrow();
    expect(invalidations).toHaveLength(0);
    expect(errors).toHaveLength(0);
    expect(c.getState()).toBe(state);
    expect(c.getVisibleRange()).toBeNull();
  });
});

describe('createChartCore: switching before the target is loaded', () => {
  const centreOf = (c: ChartCore) => {
    const r = c.getVisibleRange()!;
    return (r.fromTime + r.toTime) / 2;
  };

  it('keeps the moment on screen once the new timeframe arrives', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 600));
    c.dispatch({ type: 'pan', dx: 1500 });
    const moment = centreOf(c);
    c.setTimeframe('15m'); // nothing loaded for 15m yet
    c.setHistory('15m', bars('15m', 0, 100));
    const range = c.getVisibleRange()!;
    expect(range.fromTime).toBeLessThanOrEqual(moment);
    expect(range.toTime).toBeGreaterThanOrEqual(moment);
    expect(Math.abs(centreOf(c) - moment)).toBeLessThanOrEqual(900);
  });

  it('does not wait for the data when it is already cached (unchanged behaviour)', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 600));
    c.setHistory('15m', bars('15m', 0, 100));
    c.dispatch({ type: 'pan', dx: 1500 });
    const moment = centreOf(c);
    c.setTimeframe('15m');
    expect(Math.abs(centreOf(c) - moment)).toBeLessThanOrEqual(900);
  });

  it('is cancelled by the user moving the view before the data arrives', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 600));
    c.dispatch({ type: 'pan', dx: 1500 });
    c.setTimeframe('15m');
    c.dispatch({ type: 'scroll-to-latest' });
    c.setHistory('15m', bars('15m', 0, 100));
    expect(c.getVisibleRange()!.last).toBeGreaterThanOrEqual(99);
  });

  it('is not cancelled by the mouse merely moving over the chart', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 600));
    c.dispatch({ type: 'pan', dx: 1500 });
    const moment = centreOf(c);
    c.setTimeframe('15m');
    c.dispatch({ type: 'crosshair', x: 10, y: 10 });
    c.dispatch({ type: 'crosshair-hide' });
    c.setHistory('15m', bars('15m', 0, 100));
    const range = c.getVisibleRange()!;
    expect(range.fromTime).toBeLessThanOrEqual(moment);
    expect(range.toTime).toBeGreaterThanOrEqual(moment);
  });

  it('is used once: a later refresh of the same timeframe keeps the view where the user left it', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 600));
    c.dispatch({ type: 'pan', dx: 1500 });
    c.setTimeframe('15m');
    c.setHistory('15m', bars('15m', 0, 100));
    c.dispatch({ type: 'pan', dx: -200 });
    const before = c.getVisibleRange()!;
    c.setHistory('15m', bars('15m', 0, 100));
    const after = c.getVisibleRange()!;
    expect(Math.abs(after.fromTime - before.fromTime)).toBeLessThanOrEqual(900);
    expect(Math.abs(after.toTime - before.toTime)).toBeLessThanOrEqual(900);
  });

  it('is dropped when the symbol changes', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 600));
    c.dispatch({ type: 'pan', dx: 1500 });
    c.setTimeframe('15m');
    c.setSymbol('ETH/USD');
    c.setHistory('15m', bars('15m', 0, 100));
    expect(c.getVisibleRange()!.last).toBeGreaterThanOrEqual(99);
  });

  it('only the last requested timeframe counts', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 600));
    c.dispatch({ type: 'pan', dx: 1500 });
    const moment = centreOf(c);
    c.setTimeframe('15m');
    c.setTimeframe('5m');
    c.setHistory('15m', bars('15m', 0, 100)); // a stale answer for a timeframe no longer on screen
    c.setHistory('5m', bars('5m', 0, 300));
    const range = c.getVisibleRange()!;
    expect(range.fromTime).toBeLessThanOrEqual(moment);
    expect(range.toTime).toBeGreaterThanOrEqual(moment);
  });

  it('stops inertia on a timeframe switch so it cannot cancel the pending anchor', () => {
    const { c } = setup();
    c.setHistory('1m', bars('1m', 0, 600));
    c.input({ type: 'pointerdown', id: 1, kind: 'mouse', x: 300, y: 100, t: 0, zone: 'plot', button: 0 });
    c.input({ type: 'pointermove', id: 1, kind: 'mouse', x: 400, y: 100, t: 20, zone: 'plot' });
    c.input({ type: 'pointermove', id: 1, kind: 'mouse', x: 500, y: 100, t: 40, zone: 'plot' });
    c.input({ type: 'pointerup', id: 1, kind: 'mouse', x: 500, y: 100, t: 60, zone: 'plot' });
    expect(c.animating).toBe(true);
    const anchorX = c.getState().crosshair!.x;
    const before = timeAtFloatIndex(c.getSeries(), ts.xToIndex(c.getState().time, anchorX));

    c.setTimeframe('15m');
    expect(c.animating).toBe(false);
    c.input({ type: 'tick', t: 500 });
    c.setHistory('15m', bars('15m', 0, 100));

    const after = timeAtFloatIndex(c.getSeries(), ts.xToIndex(c.getState().time, anchorX));
    expect(Math.abs(after - before)).toBeLessThanOrEqual(900);
  });

  it('applies carried anchor immediately when jumping from an unloaded timeframe to a cached one', () => {
    const { c } = setup();
    c.setHistory('5m', bars('5m', 0, 300));
    c.setHistory('1m', bars('1m', 0, 600));
    c.setTimeframe('1m');
    c.dispatch({ type: 'pan', dx: 1500 });
    const moment = centreOf(c);
    c.setTimeframe('15m'); // unloaded
    c.setTimeframe('5m'); // already cached
    const range = c.getVisibleRange()!;
    expect(range.fromTime).toBeLessThanOrEqual(moment);
    expect(range.toTime).toBeGreaterThanOrEqual(moment);
  });
});
