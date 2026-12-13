import { describe, expect, it } from 'vitest';
import { LAYER_MAIN } from '../../../src/core/layers';
import { formatPrice, priceToY } from '../../../src/core/scale/price-scale';
import { indexToX, visibleBars } from '../../../src/core/scale/time-scale';
import type { ChartState } from '../../../src/core/state/chart-state';
import { floatIndexAtTime } from '../../../src/core/state/time-mapping';
import type { Bar } from '../../../src/core/types';
import { DARK_THEME, mergeTheme } from '../../../src/render/theme';
import type { MockContext } from '../../helpers/mock-canvas';
import { assigned, frameOf, makeBars, makeRig, makeSeries, paintCalls, rects, texts, viewOf } from './fixtures';

/** Rectangles under 40 device px wide: candles, wicks and volume bars (not the clip or the axis pills). */
function barRects(ctx: MockContext, dpr = 1): number[][] {
  return rects(ctx).filter((r) => r[2]! * dpr <= 40);
}

function finiteArgs(ctx: MockContext): boolean {
  return ctx.calls.every((c) => c.args.every((a) => typeof a !== 'number' || Number.isFinite(a)));
}

describe('main layer: batching', () => {
  it('draws 5,000 visible bars with a handful of fill/stroke calls', () => {
    const rig = makeRig(10_000, 400, 1);
    const series = makeSeries(makeBars(5000));
    const state = viewOf(rig, series, 1.9);
    expect(visibleBars(state.time, 5000)).toEqual({ first: 0, last: 4999 });
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    expect(rects(rig.main).length).toBeGreaterThanOrEqual(2 * 5000); // a wick and a body for every bar
    expect(paintCalls(rig.main)).toBeLessThanOrEqual(12);
    expect(rig.main.count('fill')).toBe(3); // rising, falling, the two axis pills
    expect(rig.main.count('stroke')).toBe(1); // the live price line
  });

  it('stays at a handful of calls with volume, and at dpr 2', () => {
    const rig = makeRig(10_000, 400, 2);
    const series = makeSeries(makeBars(5000, '1m', true));
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series, 1.9)));
    expect(paintCalls(rig.main)).toBeLessThanOrEqual(12);
  });

  it('draws a hollow rising body as a ring (even-odd fill) when hollowUp is on, and a solid one otherwise', () => {
    const series = makeSeries(makeBars(80));
    const hollow = makeRig(800, 400, 1, { theme: mergeTheme(DARK_THEME, { hollowUp: true }), timeZone: 'UTC' });
    hollow.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(hollow, series)));
    expect(hollow.main.named('fill').filter((c) => c.args[0] === 'evenodd')).toHaveLength(1);
    const solid = makeRig(800, 400, 1);
    solid.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(solid, series)));
    expect(solid.main.named('fill').filter((c) => c.args[0] === 'evenodd')).toHaveLength(0);
  });
});

describe('main layer: level of detail', () => {
  it('aggregates below 1.5 px spacing: work follows the screen width, not the bar count', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(5000));
    const { plot } = rig.renderer.layout();
    const state = viewOf(rig, series, plot.width / 5003);
    expect(state.time.barSpacing).toBeLessThan(1.5);
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    const bars = barRects(rig.main);
    expect(bars.length).toBeGreaterThan(100);
    expect(bars.length).toBeLessThanOrEqual(plot.width + 2);
    expect(bars.every((r) => r[2] === 1)).toBe(true); // one device pixel wide
    expect(paintCalls(rig.main)).toBeLessThanOrEqual(12);
  });

  it('switches at 1.5 px: about 2 rects per bar above it, at most 1 per bar below it', () => {
    const series = makeSeries(makeBars(200));
    const count = (spacing: number): number => {
      const rig = makeRig(800, 400, 1);
      rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series, spacing)));
      return barRects(rig.main).length;
    };
    expect(count(1.6)).toBeGreaterThanOrEqual(2 * 190);
    expect(count(1.4)).toBeLessThanOrEqual(200);
  });

  it('keeps volume in the aggregated columns', () => {
    const rig = makeRig(800, 400, 2);
    const series = makeSeries(makeBars(3000, '1m', true));
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series, 0.2)));
    expect(assigned(rig.main, 'fillStyle')).toEqual(expect.arrayContaining([DARK_THEME.volumeUp, DARK_THEME.volumeDown]));
    expect(finiteArgs(rig.main)).toBe(true);
    expect(paintCalls(rig.main)).toBeLessThanOrEqual(12);
  });
});

describe('main layer: only the visible range is drawn', () => {
  it('ignores bars far outside the view', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(20_000));
    const state = viewOf(rig, series, 8, 10_100);
    const range = visibleBars(state.time, 20_000)!;
    const visible = range.last - range.first + 1;
    expect(visible).toBeLessThan(120);
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    const bars = barRects(rig.main);
    expect(bars.length).toBeGreaterThan(visible); // they are drawn...
    expect(bars.length).toBeLessThanOrEqual(2 * visible); // ...and nothing else is
    const { plot } = rig.renderer.layout();
    for (const [x, y] of bars) {
      expect(x).toBeGreaterThan(-10);
      expect(x).toBeLessThan(plot.width + 10);
      expect(y).toBeGreaterThanOrEqual(-5);
      expect(y).toBeLessThanOrEqual(plot.height + 5);
    }
  });

  it('draws no candles when every bar is scrolled out of view', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(100));
    const state = viewOf(rig, series, 8, 10_000);
    expect(visibleBars(state.time, 100)).toBeNull();
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    expect(barRects(rig.main)).toHaveLength(0);
    expect(finiteArgs(rig.main)).toBe(true);
  });
});

describe('main layer: pixel snapping', () => {
  it.each([1, 1.5, 2])('body and wick edges land on whole device pixels at dpr %s', (dpr) => {
    const rig = makeRig(800, 400, dpr);
    const bars = makeBars(120);
    bars[50] = { ...bars[50]!, open: 100, close: 100, high: 101, low: 99 }; // a doji: the body must still be 1 device px tall
    const series = makeSeries(bars);
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series, 7.3, 119 + 3)));
    const shapes = barRects(rig.main, dpr);
    expect(shapes.length).toBeGreaterThan(150);
    for (const r of shapes) {
      for (const v of r) expect(Math.abs(v * dpr - Math.round(v * dpr))).toBeLessThan(1e-6);
      expect(r[2]! * dpr).toBeGreaterThanOrEqual(1 - 1e-6);
      expect(r[3]! * dpr).toBeGreaterThanOrEqual(1 - 1e-6);
    }
  });

  it('gives every body the same width at any sub-pixel position (no shimmer while panning)', () => {
    const rig = makeRig(800, 400, 1.5);
    const series = makeSeries(makeBars(120));
    const widths = new Set<number>();
    for (let k = 0; k < 10; k++) {
      rig.main.reset();
      rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series, 7.3, 122 - k * 0.13)));
      for (const r of barRects(rig.main, 1.5)) if (r[2]! * 1.5 > 1.5) widths.add(Math.round(r[2]! * 1.5));
    }
    expect(widths.size).toBe(1);
  });
});

describe('main layer: integrity markers', () => {
  it('draws a dashed separator with a cap at each bar that follows a gap, in one stroke', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(200).filter((_, i) => i !== 150 && i !== 170));
    const state = viewOf(rig, series);
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    expect(rig.main.count('stroke')).toBe(2); // the gap markers and the live price line
    const lines = rig.main.named('moveTo').filter((c) => c.args[1] === 0).map((c) => c.args[0] as number);
    const flagged = [150, 169]; // the bars after the two missing ones
    expect(lines).toHaveLength(flagged.length);
    flagged.forEach((index, k) => expect(Math.abs(lines[k]! - indexToX(state.time, index - 0.5))).toBeLessThanOrEqual(1));
    expect(assigned(rig.main, 'strokeStyle')).toContain(DARK_THEME.gapMarker);
  });

  it('draws no gap marker when there is no gap', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(200));
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series)));
    expect(rig.main.count('stroke')).toBe(1);
    expect(assigned(rig.main, 'strokeStyle')).not.toContain(DARK_THEME.gapMarker);
  });

  it('draws one dot under the low of each repaired bar, and none otherwise', () => {
    const bars = makeBars(200);
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(bars);
    series.mergeBars([{ ...bars[150]!, high: bars[150]!.high + 3 }], { markRepaired: true });
    const state = viewOf(rig, series);
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    expect(rig.main.count('arc')).toBe(1);
    const [x, y] = rig.main.named('arc')[0]!.args as number[];
    expect(x).toBeCloseTo(indexToX(state.time, 150), 6);
    expect(y).toBeGreaterThan(priceToY(state.price, series.barAt(150)!.low));
    expect(assigned(rig.main, 'fillStyle')).toContain(DARK_THEME.repairedMarker);

    const plain = makeRig(800, 400, 1);
    const clean = makeSeries(bars);
    plain.renderer.draw(LAYER_MAIN, frameOf(clean, viewOf(plain, clean)));
    expect(plain.main.count('arc')).toBe(0);
  });

  it('highlights the forming candle once a live tick touched it, and not before', () => {
    const rig = makeRig(800, 400, 1);
    const bars = makeBars(100);
    const series = makeSeries(bars);
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series)));
    expect(rig.main.count('fillRect')).toBe(0);

    series.applyTick({ symbol: 'X', time: (bars[99]!.time + 5) * 1000, price: 101, seq: 1 });
    rig.main.reset();
    const state = viewOf(rig, series);
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    expect(rig.main.count('fillRect')).toBe(1);
    const [x, , w] = rig.main.named('fillRect')[0]!.args as number[];
    expect(x! + w! / 2).toBeCloseTo(indexToX(state.time, 99), 0);
    expect(w).toBeCloseTo(8, 0);
    expect(assigned(rig.main, 'fillStyle')).toContain(DARK_THEME.liveHighlight);
  });

  it('shades integrity bands behind the candles, one fill per kind', () => {
    const rig = makeRig(800, 400, 1);
    const bars = makeBars(120);
    const series = makeSeries(bars);
    const state = viewOf(rig, series);
    const bands = [
      { fromTime: bars[60]!.time, toTime: bars[70]!.time, kind: 'stale' as const },
      { fromTime: bars[90]!.time, toTime: bars[95]!.time, kind: 'reconnect' as const },
      { fromTime: bars[10]!.time, toTime: bars[12]!.time, kind: 'stale' as const },
    ];
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state, { bands }));
    const fills = assigned(rig.main, 'fillStyle');
    expect(fills).toEqual(expect.arrayContaining([DARK_THEME.staleBand, DARK_THEME.reconnectBand]));
    expect(fills.filter((f) => f === DARK_THEME.staleBand)).toHaveLength(1);
    expect(fills.indexOf(DARK_THEME.staleBand)).toBeLessThan(fills.indexOf(DARK_THEME.up)); // behind the candles
    const { plot } = rig.renderer.layout();
    const band = rects(rig.main).find((r) => r[3] === plot.height && Math.abs(r[2]! - 10 * 8) < 1e-6);
    expect(band).toBeDefined();
    expect(band![0]).toBeCloseTo(indexToX(state.time, floatIndexAtTime(series, bars[60]!.time)), 6);

    rig.main.reset();
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    expect(assigned(rig.main, 'fillStyle')).not.toContain(DARK_THEME.staleBand);
  });
});

describe('main layer: volume pane', () => {
  it('draws volume bars in the bottom 18% of the plot when the history has volume, skipping bars without one', () => {
    const rig = makeRig(800, 400, 1);
    const bars: Bar[] = makeBars(100, '1m', true).map((b, i) =>
      i % 2 === 0 ? b : { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close },
    );
    const series = makeSeries(bars);
    expect(series.hasVolume).toBe(true);
    const state = viewOf(rig, series);
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    expect(assigned(rig.main, 'fillStyle')).toEqual(expect.arrayContaining([DARK_THEME.volumeUp, DARK_THEME.volumeDown]));
    const { plot } = rig.renderer.layout();
    const volume = barRects(rig.main).filter((r) => Math.abs(r[1]! + r[3]! - plot.height) < 1e-6);
    const visible = visibleBars(state.time, 100)!;
    let withVolume = 0;
    for (let i = visible.first; i <= visible.last; i++) if (i % 2 === 0) withVolume++;
    expect(volume).toHaveLength(withVolume);
    for (const r of volume) expect(r[3]).toBeLessThanOrEqual(plot.height * 0.18 + 1e-6);
  });

  it('draws no volume pane when the history has no volume', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(100));
    expect(series.hasVolume).toBe(false);
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series)));
    const fills = assigned(rig.main, 'fillStyle');
    expect(fills).not.toContain(DARK_THEME.volumeUp);
    expect(fills).not.toContain(DARK_THEME.volumeDown);
  });
});

describe('main layer: live price line and countdown', () => {
  it('shows the price on the axis and the time left to the candle close under it', () => {
    const rig = makeRig(800, 400, 1);
    const bars = makeBars(100);
    const series = makeSeries(bars);
    const bucketEnd = bars[99]!.time + 60;
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series), { nowMs: (bucketEnd - 42) * 1000 }));
    expect(texts(rig.main)).toEqual([formatPrice(series.lastBar()!.close, 2), '00:42']);
    const price = rig.main.named('fillText')[0]!.args as [string, number, number];
    const countdown = rig.main.named('fillText')[1]!.args as [string, number, number];
    expect(countdown[2]).toBeGreaterThan(price[2]); // under the price label
    expect(countdown[1]).toBe(price[1]);
  });

  it('counts down to the end of the bucket of the timeframe and clamps at zero', () => {
    const rig = makeRig(800, 400, 1);
    const bars = makeBars(50, '1h');
    const series = makeSeries(bars, '1h');
    const end = (bars[49]!.time + 3600) * 1000;
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series), { nowMs: end - 3_725_000 }));
    expect(texts(rig.main)[1]).toBe('1:02:05');
    rig.main.reset();
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series), { nowMs: end + 90_000 }));
    expect(texts(rig.main)[1]).toBe('00:00');
  });

  it('colours the line by the last close against the previous close', () => {
    const colourFor = (previousClose: number, lastClose: number): unknown => {
      const rig = makeRig(800, 400, 1);
      const bars = makeBars(20);
      bars[18] = { ...bars[18]!, close: previousClose, high: Math.max(previousClose, bars[18]!.open) + 1, low: Math.min(previousClose, bars[18]!.open) - 1 };
      bars[19] = { ...bars[19]!, open: previousClose, close: lastClose, high: Math.max(previousClose, lastClose) + 1, low: Math.min(previousClose, lastClose) - 1 };
      const series = makeSeries(bars);
      rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series)));
      return assigned(rig.main, 'strokeStyle').at(-1);
    };
    expect(colourFor(100, 101)).toBe(DARK_THEME.up);
    expect(colourFor(101, 100)).toBe(DARK_THEME.down);
    expect(colourFor(100, 100)).toBe(DARK_THEME.priceLine);
  });

  it('clamps the pill to the axis and hides the line when the price is off screen', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(100));
    const base = viewOf(rig, series);
    const state: ChartState = { ...base, price: { ...base.price, range: { min: 500, max: 600 }, mode: 'manual' } };
    rig.renderer.draw(LAYER_MAIN, frameOf(series, state));
    expect(rig.main.count('stroke')).toBe(0);
    expect(texts(rig.main)).toHaveLength(2);
    expect(finiteArgs(rig.main)).toBe(true);
  });
});
