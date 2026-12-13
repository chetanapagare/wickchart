import { describe, expect, it } from 'vitest';
import { LAYER_ALL, LAYER_BACKGROUND } from '../../../src/core/layers';
import { computeLayout, measureAxisWidth } from '../../../src/render/layout';
import { backingSize, candleWidths, snap, snapLine } from '../../../src/render/pixel';
import { DARK_THEME, mergeTheme } from '../../../src/render/theme';
import { createMockContext } from '../../helpers/mock-canvas';
import { frameOf, makeBars, makeRig, makeSeries, viewOf } from './fixtures';

describe('computeLayout', () => {
  it('puts the price axis on the right and the time axis at the bottom', () => {
    const l = computeLayout(800, 400, 70, DARK_THEME);
    expect(l.plot).toEqual({ x: 0, y: 0, width: 730, height: 400 - DARK_THEME.timeAxisHeight });
    expect(l.priceAxis).toEqual({ x: 730, y: 0, width: 70, height: l.plot.height });
    expect(l.timeAxis).toEqual({ x: 0, y: l.plot.height, width: 730, height: DARK_THEME.timeAxisHeight });
    expect([l.width, l.height]).toEqual([800, 400]);
  });

  it('never goes negative for a tiny or invalid size', () => {
    const l = computeLayout(30, 10, 70, DARK_THEME);
    expect(l.plot.width).toBeGreaterThanOrEqual(0);
    expect(l.plot.height).toBeGreaterThanOrEqual(0);
    expect(computeLayout(-5, Number.NaN, 70, DARK_THEME).plot.width).toBe(0);
  });
});

describe('measureAxisWidth', () => {
  it('depends only on the font and the decimals, and is measured once per pair', () => {
    const ctx = createMockContext();
    const first = measureAxisWidth(ctx, DARK_THEME, 2);
    const calls = ctx.count('measureText');
    expect(calls).toBe(1);
    expect(measureAxisWidth(ctx, DARK_THEME, 2)).toBe(first);
    expect(ctx.count('measureText')).toBe(calls);
    measureAxisWidth(ctx, DARK_THEME, 4);
    expect(ctx.count('measureText')).toBe(calls + 1);
  });

  it('measures again for another font', () => {
    const ctx = createMockContext();
    measureAxisWidth(ctx, DARK_THEME, 2);
    const wide = measureAxisWidth(ctx, mergeTheme(DARK_THEME, { fontSize: 16 }), 2);
    expect(ctx.count('measureText')).toBe(2);
    expect(wide).toBeGreaterThan(measureAxisWidth(ctx, DARK_THEME, 2));
  });

  it('fits a 6-digit price with 2 decimals and a forex price with 5', () => {
    const ctx = createMockContext();
    const label = (text: string): number => text.length * DARK_THEME.fontSize * 0.6;
    expect(measureAxisWidth(ctx, DARK_THEME, 2)).toBeGreaterThanOrEqual(label('100000.00'));
    expect(measureAxisWidth(ctx, DARK_THEME, 5)).toBeGreaterThanOrEqual(label('1.08430'));
  });
});

describe('renderer layout', () => {
  it('does not change when the labels change', () => {
    const rig = makeRig(800, 400, 1);
    const before = JSON.stringify(rig.renderer.layout());
    for (const scale of [1, 50, 0.001]) {
      const series = makeSeries(makeBars(200).map((b) => ({ ...b, open: b.open * scale, high: b.high * scale, low: b.low * scale, close: b.close * scale })));
      rig.renderer.draw(LAYER_ALL, frameOf(series, viewOf(rig, series)));
      expect(JSON.stringify(rig.renderer.layout())).toBe(before);
    }
  });

  it('changes only through setPriceDecimals, and re-measures', () => {
    const rig = makeRig(800, 400, 1);
    const w2 = rig.renderer.layout().priceAxis.width;
    rig.renderer.setPriceDecimals(8);
    const wider = rig.renderer.layout();
    expect(wider.priceAxis.width).not.toBe(w2);
    expect(wider.plot.width).toBe(800 - wider.priceAxis.width);
  });

  it('is recomputed by resize and keeps the same axis width', () => {
    const rig = makeRig(800, 400, 1);
    const axis = rig.renderer.layout().priceAxis.width;
    rig.renderer.resize(1200, 600, 2);
    const l = rig.renderer.layout();
    expect(l.priceAxis.width).toBe(axis);
    expect([l.width, l.height]).toEqual([1200, 600]);
  });
});

describe('pixel helpers', () => {
  it('backingSize rounds to whole device pixels', () => {
    expect(backingSize(800, 400, 2)).toEqual({ width: 1600, height: 800 });
    expect(backingSize(333, 200, 1.5)).toEqual({ width: 500, height: 300 }); // 499.5 rounds up
    expect(backingSize(100.4, 50.6, 1)).toEqual({ width: 100, height: 51 });
    expect(backingSize(0, 0, 2)).toEqual({ width: 1, height: 1 });
    expect(backingSize(100, 100, Number.NaN)).toEqual({ width: 100, height: 100 });
  });

  it('snap lands on a device pixel boundary and snapLine on the middle of a device pixel (1x) or a boundary (2x)', () => {
    for (const dpr of [1, 1.5, 2, 3]) {
      for (const v of [0.1, 3.3, 17.77, 123.456]) {
        expect(snap(v, dpr) * dpr).toBeCloseTo(Math.round(snap(v, dpr) * dpr), 9);
      }
    }
    expect(snapLine(10.3, 1)).toBe(10.5);
    expect(snapLine(10.3, 2)).toBe(10.5); // 20.6 device px rounds to 21 device px = 10.5 CSS px
    expect(snapLine(10.2, 2) * 2).toBe(20);
  });

  it('candleWidths gives whole device px, at least 1, with the wick centred (same parity) and a gap between bars', () => {
    for (const dpr of [1, 1.5, 2, 3]) {
      for (const spacing of [1.5, 2, 3, 5, 8, 13, 40]) {
        const { body, wick } = candleWidths(spacing, dpr);
        expect(Number.isInteger(body) && Number.isInteger(wick)).toBe(true);
        expect(wick).toBeGreaterThanOrEqual(1);
        expect(body).toBeGreaterThanOrEqual(wick);
        expect((body - wick) % 2).toBe(0);
        expect(body).toBeLessThanOrEqual(Math.max(wick, spacing * dpr));
      }
    }
  });

  it('LAYER_BACKGROUND is a distinct bit', () => {
    expect(LAYER_BACKGROUND & LAYER_ALL).toBe(LAYER_BACKGROUND);
  });
});
