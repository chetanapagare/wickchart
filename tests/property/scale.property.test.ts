import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RIGHT_MARGIN_BARS,
  DEFAULT_TIME_LIMITS,
  autoFitRange,
  clampRightIndex,
  fitAll,
  formatPrice,
  indexToX,
  niceTicks,
  panByBars,
  panByPixels,
  priceToY,
  scaleRange,
  visibleBars,
  xToIndex,
  yToPrice,
  zoomAt,
} from '../../src/core/scale';
import type { PriceScaleState, TimeScaleLimits, TimeScaleState } from '../../src/core/scale';

const LIMITS = DEFAULT_TIME_LIMITS;

const finite = (min: number, max: number): fc.Arbitrary<number> => fc.double({ min, max, noNaN: true });

/** Any plausible view: widths up to a 4K screen, spacing inside the default limits, indices far from zero. */
const anyView: fc.Arbitrary<TimeScaleState> = fc.record({
  width: finite(1, 5000),
  barSpacing: finite(0.5, 100),
  rightIndex: finite(-1e4, 1e5),
});

/** A view in the middle of a 100k-bar series, so that small pans and zooms never reach a clamp. */
const midSeriesView: fc.Arbitrary<TimeScaleState> = fc.record({
  width: finite(100, 1000),
  barSpacing: finite(0.5, 100),
  rightIndex: finite(3000, 90000),
});
const LONG_SERIES = 100_000;

const anyLimits: fc.Arbitrary<TimeScaleLimits> = fc.record({
  minBarSpacing: finite(0.1, 2),
  maxBarSpacing: finite(10, 200),
  maxRightOffsetBars: fc.integer({ min: 0, max: 100 }),
  minVisibleBars: fc.integer({ min: 1, max: 50 }),
});

/** A price range anywhere from sub-cent to six figures, plus a height. */
const anyPriceScale: fc.Arbitrary<PriceScaleState> = fc
  .record({ height: finite(1, 4000), min: finite(-1e5, 1e5), span: finite(0.01, 1e5) })
  .map(({ height, min, span }) => ({ height, range: { min, max: min + span }, mode: 'auto' as const }));

describe('TimeScale properties', () => {
  it('xToIndex(indexToX(i)) is i for any state', () => {
    fc.assert(
      fc.property(anyView, finite(-1e4, 1e5), (view, index) => {
        expect(Math.abs(xToIndex(view, indexToX(view, index)) - index)).toBeLessThan(1e-9);
      }),
      { numRuns: 300 },
    );
  });

  it('indexToX(xToIndex(x)) is x for any state', () => {
    fc.assert(
      fc.property(anyView, finite(-1e4, 1e4), (view, x) => {
        expect(Math.abs(indexToX(view, xToIndex(view, x)) - x)).toBeLessThan(1e-6);
      }),
      { numRuns: 300 },
    );
  });

  it('zoomAt keeps the index under the anchor and the spacing inside the limits', () => {
    fc.assert(
      fc.property(midSeriesView, finite(0.001, 1000), finite(0, 1), (view, factor, anchorShare) => {
        const anchorX = anchorShare * view.width;
        const zoomed = zoomAt(view, factor, anchorX, LONG_SERIES, LIMITS);
        expect(Math.abs(xToIndex(zoomed, anchorX) - xToIndex(view, anchorX))).toBeLessThan(1e-9);
        expect(zoomed.barSpacing).toBeGreaterThanOrEqual(LIMITS.minBarSpacing);
        expect(zoomed.barSpacing).toBeLessThanOrEqual(LIMITS.maxBarSpacing);
        expect(zoomed.width).toBe(view.width);
      }),
      { numRuns: 300 },
    );
  });

  it('zooming in and then out by the same factor returns to the start when nothing clamps', () => {
    fc.assert(
      fc.property(midSeriesView, finite(1, 2), finite(0, 1), (view, factor, anchorShare) => {
        const anchorX = anchorShare * view.width;
        const spacing = Math.min(view.barSpacing, 40);
        const start = { ...view, barSpacing: spacing };
        const there = zoomAt(start, factor, anchorX, LONG_SERIES, LIMITS);
        const back = zoomAt(there, 1 / factor, anchorX, LONG_SERIES, LIMITS);
        expect(Math.abs(back.barSpacing - start.barSpacing)).toBeLessThan(1e-9);
        expect(Math.abs(back.rightIndex - start.rightIndex)).toBeLessThan(1e-6);
      }),
    );
  });

  it('panByPixels(dx) then panByPixels(-dx) returns to the start when nothing clamps', () => {
    fc.assert(
      fc.property(midSeriesView, finite(-500, 500), (view, dx) => {
        const there = panByPixels(view, dx, LONG_SERIES, LIMITS);
        const back = panByPixels(there, -dx, LONG_SERIES, LIMITS);
        expect(Math.abs(back.rightIndex - view.rightIndex)).toBeLessThan(1e-9);
        expect(back.barSpacing).toBe(view.barSpacing);
        expect(back.width).toBe(view.width);
      }),
      { numRuns: 300 },
    );
  });

  it('panByPixels and panByBars agree: dx px is dx / spacing bars toward older data', () => {
    fc.assert(
      fc.property(midSeriesView, finite(-500, 500), (view, dx) => {
        const byPixels = panByPixels(view, dx, LONG_SERIES, LIMITS);
        const byBars = panByBars(view, -dx / view.barSpacing, LONG_SERIES, LIMITS);
        expect(Math.abs(byPixels.rightIndex - byBars.rightIndex)).toBeLessThan(1e-9);
      }),
    );
  });

  it('clampRightIndex is idempotent and lands inside its bounds', () => {
    fc.assert(
      fc.property(
        fc.record({ width: finite(1, 5000), barSpacing: finite(0.5, 100), rightIndex: finite(-1e6, 1e6) }),
        fc.integer({ min: 1, max: 100_000 }),
        anyLimits,
        (view, length, limits) => {
          const once = clampRightIndex(view, length, limits);
          const maxRight = length - 1 + limits.maxRightOffsetBars;
          const minRight = Math.min(maxRight, limits.minVisibleBars - 1);
          expect(clampRightIndex(once, length, limits)).toEqual(once);
          expect(once.rightIndex).toBeGreaterThanOrEqual(minRight);
          expect(once.rightIndex).toBeLessThanOrEqual(maxRight);
          expect(once.width).toBe(view.width);
          expect(once.barSpacing).toBe(view.barSpacing);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('visibleBars stays inside the series and always includes the bar nearest the plot centre', () => {
    fc.assert(
      fc.property(anyView, fc.integer({ min: 1, max: 10_000 }), (view, length) => {
        const range = visibleBars(view, length);
        const centre = Math.round(xToIndex(view, view.width / 2));
        if (range) {
          expect(range.first).toBeGreaterThanOrEqual(0);
          expect(range.last).toBeLessThanOrEqual(length - 1);
          expect(range.first).toBeLessThanOrEqual(range.last);
        }
        if (centre >= 0 && centre <= length - 1) {
          expect(range).not.toBeNull();
          expect(range!.first).toBeLessThanOrEqual(centre);
          expect(range!.last).toBeGreaterThanOrEqual(centre);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('fitAll shows the whole series whenever the spacing limits allow it', () => {
    fc.assert(
      fc.property(finite(100, 4000), fc.integer({ min: 1, max: 4000 }), finite(0.5, 100), (width, length, spacing) => {
        // Below the minimum spacing the series cannot fit: that case is a limit, not a bug.
        fc.pre((length + DEFAULT_RIGHT_MARGIN_BARS) * LIMITS.minBarSpacing <= width);
        const fitted = fitAll({ width, barSpacing: spacing, rightIndex: 0 }, length, LIMITS);
        expect(visibleBars(fitted, length)).toEqual({ first: 0, last: length - 1 });
      }),
    );
  });
});

describe('PriceScale properties', () => {
  it('yToPrice(priceToY(p)) is p, and priceToY(yToPrice(y)) is y', () => {
    fc.assert(
      fc.property(anyPriceScale, finite(-0.5, 1.5), (scale, share) => {
        const price = scale.range.min + share * (scale.range.max - scale.range.min);
        expect(Math.abs(yToPrice(scale, priceToY(scale, price)) - price)).toBeLessThan(1e-9);
        const y = share * scale.height;
        expect(Math.abs(priceToY(scale, yToPrice(scale, y)) - y)).toBeLessThan(1e-4);
      }),
      { numRuns: 300 },
    );
  });

  it('priceToY is strictly decreasing: higher prices sit higher on screen', () => {
    fc.assert(
      fc.property(anyPriceScale, finite(0, 1), finite(0.01, 1), (scale, low, gap) => {
        const span = scale.range.max - scale.range.min;
        const a = scale.range.min + low * span;
        const b = a + gap * span;
        expect(priceToY(scale, b)).toBeLessThan(priceToY(scale, a));
      }),
    );
  });

  it('autoFitRange always contains its input, and is never empty with the default padding', () => {
    fc.assert(
      fc.property(
        finite(-1e9, 1e9),
        fc.oneof(fc.constant(0), finite(0, 1e9)),
        finite(0, 1),
        finite(0, 1),
        (min, span, top, bottom) => {
          const visible = { min, max: min + span };
          const padded = autoFitRange(visible, { top, bottom });
          expect(padded.min).toBeLessThanOrEqual(visible.min);
          expect(padded.max).toBeGreaterThanOrEqual(visible.max);
          const fitted = autoFitRange(visible);
          expect(fitted.max).toBeGreaterThan(fitted.min);
          expect(Number.isFinite(fitted.min) && Number.isFinite(fitted.max)).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('scaleRange multiplies the span and keeps the anchor at the same relative position', () => {
    fc.assert(
      fc.property(finite(-1e4, 1e4), finite(1, 1e4), finite(0.1, 10), finite(0, 1), (min, span, factor, anchorShare) => {
        const range = { min, max: min + span };
        const anchor = min + anchorShare * span;
        const scaled = scaleRange(range, factor, anchor);
        const newSpan = scaled.max - scaled.min;
        expect(Math.abs(newSpan / span - factor)).toBeLessThan(1e-9);
        expect(Math.abs((anchor - scaled.min) / newSpan - (anchor - range.min) / span)).toBeLessThan(1e-9);
      }),
      { numRuns: 300 },
    );
  });
});

describe('niceTicks properties', () => {
  const rangeAndHeight = fc.record({
    min: finite(-1e6, 1e6),
    exponent: fc.integer({ min: -6, max: 6 }),
    mantissa: finite(1, 9.99),
    height: fc.integer({ min: 100, max: 2000 }),
    minPx: fc.integer({ min: 10, max: 100 }),
  });

  /** The nice step just below `step`: 1e3 -> 5e2, 2e3 -> 1e3, 5e3 -> 2e3. */
  const previousNiceStep = (step: number): number => {
    const [mantissa, exponent] = step.toExponential().split('e') as [string, string];
    if (mantissa === '1') return Number(`5e${Number(exponent) - 1}`);
    return Number(`${mantissa === '2' ? 1 : 2}e${exponent}`);
  };

  it('gives in-range, ascending, evenly spaced, exactly printable ticks with a nice smallest step', () => {
    fc.assert(
      fc.property(rangeAndHeight, ({ min, exponent, mantissa, height, minPx }) => {
        const range = { min, max: min + mantissa * 10 ** exponent };
        const span = range.max - range.min;
        const maxTicks = Math.floor(height / minPx);
        const { step, decimals, values } = niceTicks(range, height, minPx);

        // Count, range and order.
        expect(values.length).toBeLessThanOrEqual(maxTicks + 1);
        for (const value of values) {
          expect(value).toBeGreaterThanOrEqual(range.min);
          expect(value).toBeLessThanOrEqual(range.max);
        }

        // The step is 1, 2 or 5 times a power of ten, and the smallest one that is wide enough.
        expect(['1', '2', '5']).toContain(step.toExponential().split('e')[0]);
        expect(step).toBeGreaterThanOrEqual(span / maxTicks);
        expect(previousNiceStep(step)).toBeLessThan(span / maxTicks);

        // Values are consecutive multiples of the step, with no float noise left over.
        for (let i = 0; i < values.length; i += 1) {
          const value = values[i]!;
          const multiple = Math.round(value / step);
          expect(Math.abs(value - multiple * step)).toBeLessThanOrEqual(1e-9 * Math.max(Math.abs(value), step));
          expect(Number(value.toFixed(decimals))).toBe(value);
          if (i > 0) {
            expect(value).toBeGreaterThan(values[i - 1]!);
            expect(multiple - Math.round(values[i - 1]! / step)).toBe(1);
          }
        }

        // Nothing is missing at either end: the gaps to the range ends are less than one step.
        if (values.length === 0) {
          expect(span).toBeLessThan(step * (1 + 1e-9));
        } else {
          expect(values[0]! - range.min).toBeLessThan(step * (1 + 1e-9));
          expect(range.max - values.at(-1)!).toBeLessThan(step * (1 + 1e-9));
        }
      }),
      { numRuns: 500 },
    );
  });

  it('never throws, hangs or returns NaN for any numbers at all', () => {
    const anyNumber = fc.oneof(fc.double(), fc.constant(0), fc.constant(-0), fc.integer());
    fc.assert(
      fc.property(anyNumber, anyNumber, anyNumber, anyNumber, (min, max, height, minPx) => {
        const { step, decimals, values } = niceTicks({ min, max }, height, minPx);
        expect(Number.isNaN(step)).toBe(false);
        expect(Number.isNaN(decimals)).toBe(false);
        expect(values.every((value) => Number.isFinite(value))).toBe(true);
        expect(values.length).toBeLessThanOrEqual(Math.max(1, Math.floor(height / minPx) || 1) + 1);
      }),
      { numRuns: 500 },
    );
  });
});

describe('formatPrice properties', () => {
  it('never prints a negative zero and keeps toFixed output otherwise', () => {
    fc.assert(
      fc.property(fc.oneof(finite(-1e-3, 1e-3), finite(-1e6, 1e6)), fc.integer({ min: 0, max: 8 }), (value, decimals) => {
        const text = formatPrice(value, decimals);
        expect(text).not.toMatch(/^-0(\.0+)?$/);
        expect(Math.abs(Number(text) - value)).toBeLessThanOrEqual(0.5 * 10 ** -decimals + 1e-9);
      }),
      { numRuns: 300 },
    );
  });

  it('returns an empty string for non-finite values', () => {
    const nonFinite = fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
    fc.assert(
      fc.property(nonFinite, fc.integer({ min: 0, max: 8 }), (value, decimals) => {
        expect(formatPrice(value, decimals)).toBe('');
      }),
    );
  });
});
