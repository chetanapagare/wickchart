import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRICE_PADDING,
  autoFitRange,
  createPriceScale,
  dragScale,
  formatPrice,
  niceTicks,
  priceToY,
  resetToAuto,
  resizeHeight,
  scaleRange,
  setManualRange,
  shiftRange,
  withVisibleBars,
  yToPrice,
} from '../../../src/core/scale/price-scale';
import type { PriceRange, PriceScaleState } from '../../../src/core/scale/types';

/** 400 px tall, prices 100..200: y = 0 is 200, y = 400 is 100. */
const S: PriceScaleState = { height: 400, range: { min: 100, max: 200 }, mode: 'auto' };

const close = (actual: number, expected: number, digits = 10): void => {
  expect(actual).toBeCloseTo(expected, digits);
};

describe('createPriceScale', () => {
  it('starts in auto mode with a copy of the range', () => {
    const range: PriceRange = { min: 100, max: 200 };
    const scale = createPriceScale(400, range);
    expect(scale).toEqual(S);
    expect(scale.range).not.toBe(range);
  });
});

describe('autoFitRange', () => {
  it('adds the default padding: 10% on top, 8% below', () => {
    expect(DEFAULT_PRICE_PADDING).toEqual({ top: 0.1, bottom: 0.08 });
    const fitted = autoFitRange({ min: 100, max: 200 });
    close(fitted.min, 92);
    close(fitted.max, 210);
  });

  it('takes a custom padding', () => {
    const fitted = autoFitRange({ min: 100, max: 200 }, { top: 0.2, bottom: 0.5 });
    close(fitted.min, 50);
    close(fitted.max, 220);
  });

  it('gives a flat range a span of 1% of the price', () => {
    const fitted = autoFitRange({ min: 100, max: 100 });
    close(fitted.min, 99.92);
    close(fitted.max, 100.1);
  });

  it('uses the absolute price for a negative flat range', () => {
    const fitted = autoFitRange({ min: -50, max: -50 });
    close(fitted.min, -50.04);
    close(fitted.max, -49.95);
  });

  it('never returns an empty range, not even for a flat price of zero', () => {
    const fitted = autoFitRange({ min: 0, max: 0 });
    expect(Number.isFinite(fitted.min) && Number.isFinite(fitted.max)).toBe(true);
    expect(fitted.max).toBeGreaterThan(fitted.min);
    close(fitted.min, -8e-11, 15);
    close(fitted.max, 1e-10, 15);
  });

  it('contains the input and does not mutate it', () => {
    const visible = Object.freeze({ min: 3.5, max: 9.25 });
    const fitted = autoFitRange(visible);
    expect(fitted.min).toBeLessThan(3.5);
    expect(fitted.max).toBeGreaterThan(9.25);
  });
});

describe('priceToY and yToPrice', () => {
  it('put the top of the range at y = 0 and the bottom at y = height', () => {
    expect(priceToY(S, 200)).toBe(0);
    expect(priceToY(S, 100)).toBe(400);
    expect(priceToY(S, 150)).toBe(200);
    expect(priceToY(S, 175)).toBe(100);
  });

  it('map prices outside the range outside the plot', () => {
    expect(priceToY(S, 225)).toBe(-100);
    expect(priceToY(S, 90)).toBe(440);
  });

  it('invert each other exactly', () => {
    expect(yToPrice(S, 0)).toBe(200);
    expect(yToPrice(S, 400)).toBe(100);
    expect(yToPrice(S, 100)).toBe(175);
    expect(yToPrice(S, -100)).toBe(225);
    for (const price of [100, 123.456, 150, 199.99, 250, 99]) {
      close(yToPrice(S, priceToY(S, price)), price, 9);
    }
  });

  it('work on negative prices', () => {
    const negative: PriceScaleState = { height: 200, range: { min: -30, max: -10 }, mode: 'auto' };
    expect(priceToY(negative, -10)).toBe(0);
    expect(priceToY(negative, -30)).toBe(200);
    expect(yToPrice(negative, 100)).toBe(-20);
  });
});

describe('withVisibleBars', () => {
  it('refits the range in auto mode', () => {
    const next = withVisibleBars(S, { min: 10, max: 20 });
    expect(next.mode).toBe('auto');
    expect(next.height).toBe(400);
    expect(next.range).toEqual(autoFitRange({ min: 10, max: 20 }));
  });

  it('passes a custom padding on', () => {
    const next = withVisibleBars(S, { min: 10, max: 20 }, { top: 0, bottom: 0 });
    expect(next.range).toEqual({ min: 10, max: 20 });
  });

  it('keeps the state when there are no visible bars', () => {
    const next = withVisibleBars(S, null);
    expect(next).toEqual(S);
    expect(next).not.toBe(S);
  });

  it('leaves a manual range alone', () => {
    const manual = setManualRange(S, { min: 1, max: 2 });
    expect(withVisibleBars(manual, { min: 10, max: 20 })).toEqual(manual);
  });
});

describe('resizeHeight', () => {
  it('changes the height only and rescales the mapping', () => {
    const resized = resizeHeight(S, 200);
    expect(resized).toEqual({ height: 200, range: { min: 100, max: 200 }, mode: 'auto' });
    expect(priceToY(resized, 200)).toBe(0);
    expect(priceToY(resized, 100)).toBe(200);
  });
});

describe('setManualRange', () => {
  it('switches to manual mode with a copy of the range', () => {
    const range = { min: 5, max: 6 };
    const next = setManualRange(S, range);
    expect(next).toEqual({ height: 400, range: { min: 5, max: 6 }, mode: 'manual' });
    expect(next.range).not.toBe(range);
  });

  it('widens a degenerate range symmetrically to 1e-9', () => {
    const next = setManualRange(S, { min: 150, max: 150 });
    // At 150 one ulp is 2.8e-14, so the widened span is only good to about 1e-13.
    close(next.range.max - next.range.min, 1e-9, 12);
    close((next.range.min + next.range.max) / 2, 150, 12);
    const narrow = setManualRange(S, { min: 0, max: 1e-10 });
    close(narrow.range.min, -4.5e-10, 15);
    close(narrow.range.max, 5.5e-10, 15);
  });

  it('leaves a range that is wide enough alone', () => {
    expect(setManualRange(S, { min: 1, max: 1.001 }).range).toEqual({ min: 1, max: 1.001 });
  });
});

describe('resetToAuto', () => {
  it('switches back to auto and keeps the range until the next refit', () => {
    const manual = setManualRange(S, { min: 1, max: 2 });
    const reset = resetToAuto(manual);
    expect(reset).toEqual({ height: 400, range: { min: 1, max: 2 }, mode: 'auto' });
    expect(withVisibleBars(reset, { min: 10, max: 20 }).range).toEqual(autoFitRange({ min: 10, max: 20 }));
  });
});

describe('scaleRange', () => {
  it('scales the span by the factor around the anchor', () => {
    expect(scaleRange({ min: 100, max: 200 }, 2, 150)).toEqual({ min: 50, max: 250 });
    expect(scaleRange({ min: 100, max: 200 }, 0.5, 150)).toEqual({ min: 125, max: 175 });
  });

  it('keeps the anchor at the same relative position', () => {
    const scaled = scaleRange({ min: 100, max: 200 }, 0.5, 120);
    close(scaled.max - scaled.min, 50);
    close((120 - scaled.min) / (scaled.max - scaled.min), 0.2);
    expect(scaled).toEqual({ min: 110, max: 160 });
  });

  it('keeps an anchor outside the range fixed too', () => {
    const scaled = scaleRange({ min: 100, max: 200 }, 2, 300);
    close((300 - scaled.min) / (scaled.max - scaled.min), 2);
  });

  it('ignores a factor that is zero, negative or not finite', () => {
    const range = { min: 100, max: 200 };
    for (const factor of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const result = scaleRange(range, factor, 150);
      expect(result).toEqual(range);
      expect(result).not.toBe(range);
    }
  });
});

describe('dragScale', () => {
  it('widens the range when dragged down, around the centre', () => {
    const dragged = dragScale(S, 100);
    expect(dragged.mode).toBe('manual');
    close(dragged.range.max - dragged.range.min, 100 * Math.exp(0.5));
    close((dragged.range.min + dragged.range.max) / 2, 150);
  });

  it('narrows the range when dragged up', () => {
    const dragged = dragScale(S, -100);
    close(dragged.range.max - dragged.range.min, 100 * Math.exp(-0.5));
    close((dragged.range.min + dragged.range.max) / 2, 150);
  });

  it('uses the given sensitivity', () => {
    close(dragScale(S, 50, 0.02).range.max - dragScale(S, 50, 0.02).range.min, 100 * Math.E);
  });

  it('goes manual even for a zero drag and keeps the range', () => {
    expect(dragScale(S, 0)).toEqual({ ...S, mode: 'manual' });
  });

  it('never collapses the range below 1e-9', () => {
    const dragged = dragScale(S, -6000);
    close(dragged.range.max - dragged.range.min, 1e-9, 12);
    close((dragged.range.min + dragged.range.max) / 2, 150, 9);
  });

  it('ignores a drag that is not a number', () => {
    expect(dragScale(S, Number.NaN).range).toEqual(S.range);
  });
});

describe('shiftRange', () => {
  it('moves the range up when the pointer moves down, by dy / height of the span', () => {
    const shifted = shiftRange(S, 40);
    expect(shifted.mode).toBe('manual');
    close(shifted.range.min, 110);
    close(shifted.range.max, 210);
  });

  it('moves the range down when the pointer moves up', () => {
    const shifted = shiftRange(S, -100);
    close(shifted.range.min, 75);
    close(shifted.range.max, 175);
  });

  it('makes the content follow the pointer: every price lands dy px lower', () => {
    const shifted = shiftRange(S, 40);
    for (const price of [100, 150, 180]) {
      close(priceToY(shifted, price), priceToY(S, price) + 40, 9);
    }
  });

  it('keeps the span', () => {
    const shifted = shiftRange(S, 33);
    close(shifted.range.max - shifted.range.min, 100);
  });
});

describe('niceTicks', () => {
  const cases: Array<{ name: string; range: PriceRange; step: number; decimals: number; values: number[] }> = [
    {
      name: 'span 0.0003',
      range: { min: 0, max: 0.0003 },
      step: 0.00005,
      decimals: 5,
      values: [0, 0.00005, 0.0001, 0.00015, 0.0002, 0.00025, 0.0003],
    },
    { name: 'span 0.7', range: { min: 0, max: 0.7 }, step: 0.1, decimals: 1, values: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7] },
    { name: 'span 1', range: { min: 0, max: 1 }, step: 0.1, decimals: 1, values: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] },
    { name: 'span 37', range: { min: 0, max: 37 }, step: 5, decimals: 0, values: [0, 5, 10, 15, 20, 25, 30, 35] },
    { name: 'span 4300', range: { min: 0, max: 4300 }, step: 500, decimals: 0, values: [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000] },
    {
      name: 'span 1e6',
      range: { min: 0, max: 1e6 },
      step: 100000,
      decimals: 0,
      values: [0, 1e5, 2e5, 3e5, 4e5, 5e5, 6e5, 7e5, 8e5, 9e5, 1e6],
    },
    {
      name: 'a range that is not anchored at zero',
      range: { min: 99.92, max: 100.1 },
      step: 0.02,
      decimals: 2,
      values: [99.92, 99.94, 99.96, 99.98, 100, 100.02, 100.04, 100.06, 100.08, 100.1],
    },
    {
      name: 'a large offset',
      range: { min: 123456.7, max: 123456.9 },
      step: 0.02,
      decimals: 2,
      values: [123456.7, 123456.72, 123456.74, 123456.76, 123456.78, 123456.8, 123456.82, 123456.84, 123456.86, 123456.88, 123456.9],
    },
    { name: 'a negative range', range: { min: -37, max: -3 }, step: 5, decimals: 0, values: [-35, -30, -25, -20, -15, -10, -5] },
    {
      name: 'a negative range with decimals',
      range: { min: -0.7, max: -0.1 },
      step: 0.1,
      decimals: 1,
      values: [-0.7, -0.6, -0.5, -0.4, -0.3, -0.2, -0.1],
    },
    {
      name: 'a range across zero',
      range: { min: -1, max: 1 },
      step: 0.2,
      decimals: 1,
      values: [-1, -0.8, -0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6, 0.8, 1],
    },
  ];

  for (const { name, range, step, decimals, values } of cases) {
    it(`picks a 1/2/5 step and exact values for ${name}`, () => {
      expect(niceTicks(range, 400)).toEqual({ step, decimals, values });
    });
  }

  it('returns an unsigned zero, never -0', () => {
    const { values } = niceTicks({ min: -1, max: 1 }, 400);
    expect(Object.is(values[5], 0)).toBe(true);
    expect(niceTicks({ min: -0.3, max: 5 }, 400).values.every((value) => !Object.is(value, -0))).toBe(true);
  });

  it('includes ticks that sit exactly on the range ends', () => {
    const { values } = niceTicks({ min: 0, max: 100 }, 400);
    expect(values[0]).toBe(0);
    expect(values.at(-1)).toBe(100);
    expect(values).toHaveLength(11);
  });

  it('spaces ticks at least minPxBetweenTicks apart', () => {
    expect(niceTicks({ min: 0, max: 100 }, 400, 100)).toEqual({ step: 50, decimals: 0, values: [0, 50, 100] });
  });

  it('survives a tiny height: at most one step per range, never an error', () => {
    for (const height of [30, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(niceTicks({ min: 0, max: 37 }, height)).toEqual({ step: 50, decimals: 0, values: [0] });
    }
  });

  it('may return no ticks when a tiny height leaves none inside the range', () => {
    expect(niceTicks({ min: 1.1, max: 1.9 }, 10)).toEqual({ step: 1, decimals: 0, values: [] });
  });

  it('survives a degenerate range with an empty result', () => {
    for (const range of [
      { min: 5, max: 5 },
      { min: 10, max: 0 },
      { min: Number.NaN, max: 1 },
      { min: 0, max: Number.POSITIVE_INFINITY },
      { min: Number.NEGATIVE_INFINITY, max: Number.POSITIVE_INFINITY },
    ]) {
      const ticks = niceTicks(range, 400);
      expect(ticks.values).toEqual([]);
      expect(ticks.step).toBeGreaterThan(0);
      expect(Number.isFinite(ticks.step)).toBe(true);
    }
  });

  it('does not hang or throw on a range too fine for double precision', () => {
    for (const range of [
      { min: 1e15, max: 1e15 + 0.5 },
      { min: 0, max: 5e-324 },
      { min: 1, max: 1 + Number.EPSILON },
      { min: 0, max: 1e-319 },
    ]) {
      const ticks = niceTicks(range, 400);
      expect(ticks.values.length).toBeLessThanOrEqual(11);
      expect(ticks.step).toBeGreaterThan(0);
      expect(Number.isFinite(ticks.step)).toBe(true);
      expect(Number.isFinite(ticks.decimals)).toBe(true);
    }
  });
});

describe('formatPrice', () => {
  it('prints with a fixed number of decimals', () => {
    expect(formatPrice(1234.5, 2)).toBe('1234.50');
    expect(formatPrice(0.00005, 5)).toBe('0.00005');
    expect(formatPrice(5, 0)).toBe('5');
    expect(formatPrice(-1.5, 1)).toBe('-1.5');
  });

  it('turns every negative zero into an unsigned zero', () => {
    expect(formatPrice(-0, 0)).toBe('0');
    expect(formatPrice(-0, 2)).toBe('0.00');
    expect(formatPrice(-0.001, 2)).toBe('0.00');
    expect(formatPrice(-0.04, 1)).toBe('0.0');
    expect(formatPrice(-0.4, 0)).toBe('0');
  });

  it('keeps the sign of values that are not zero after rounding', () => {
    expect(formatPrice(-0.04, 2)).toBe('-0.04');
    expect(formatPrice(-0.6, 0)).toBe('-1');
    expect(formatPrice(-10, 0)).toBe('-10');
  });

  it('returns an empty string for NaN and infinities', () => {
    expect(formatPrice(Number.NaN, 2)).toBe('');
    expect(formatPrice(Number.POSITIVE_INFINITY, 2)).toBe('');
    expect(formatPrice(Number.NEGATIVE_INFINITY, 2)).toBe('');
  });

  it('never throws on out-of-range decimals', () => {
    expect(formatPrice(1.6, -1)).toBe('2');
    expect(formatPrice(1.5, 500)).toHaveLength(102);
    expect(formatPrice(1.5, Number.NaN)).toBe('2');
  });
});

describe('purity', () => {
  it('never mutates its arguments and returns new objects', () => {
    const state = Object.freeze({ height: 400, range: Object.freeze({ min: 100, max: 200 }), mode: 'auto' as const });
    const results: PriceScaleState[] = [
      withVisibleBars(state, { min: 1, max: 2 }),
      withVisibleBars(state, null),
      resizeHeight(state, 300),
      setManualRange(state, { min: 1, max: 2 }),
      resetToAuto(state),
      dragScale(state, 10),
      shiftRange(state, 10),
    ];
    for (const result of results) {
      expect(result).not.toBe(state);
      expect(result.range).not.toBe(state.range);
    }
    expect(state).toEqual(S);
  });
});
