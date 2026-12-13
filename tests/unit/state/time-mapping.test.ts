import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SeriesStore } from '../../../src/core/data/series-store';
import { floatIndexAtTime, timeAtFloatIndex } from '../../../src/core/state/time-mapping';
import type { Bar } from '../../../src/core/types';

const DAY = 1_700_006_400;

const bar = (m: number): Bar => ({ time: DAY + m * 60, open: 10, high: 12, low: 9, close: 11 });

/** Bars at minutes 0, 1, 2, 5, 6: one gap (minutes 3 and 4 are missing). */
function gappy(): SeriesStore {
  const s = new SeriesStore('1m');
  s.setHistory([0, 1, 2, 5, 6].map(bar));
  return s;
}

describe('floatIndexAtTime', () => {
  it('puts the bucket start on the left edge of a bar and the bucket middle on its centre', () => {
    const s = gappy();
    expect(floatIndexAtTime(s, DAY)).toBeCloseTo(-0.5, 12);
    expect(floatIndexAtTime(s, DAY + 30)).toBeCloseTo(0, 12);
    expect(floatIndexAtTime(s, DAY + 59.999)).toBeCloseTo(0.5, 3);
    expect(floatIndexAtTime(s, DAY + 60)).toBeCloseTo(0.5, 12);
    expect(floatIndexAtTime(s, DAY + 90)).toBeCloseTo(1, 12);
  });

  it('collapses a gap onto the boundary between its two bars', () => {
    const s = gappy();
    expect(floatIndexAtTime(s, DAY + 180)).toBeCloseTo(2.5, 12);
    expect(floatIndexAtTime(s, DAY + 270)).toBeCloseTo(2.5, 12);
    expect(floatIndexAtTime(s, DAY + 300)).toBeCloseTo(2.5, 12); // start of the next bar: continuous
  });

  it('extrapolates one interval per index before the first and after the last bar', () => {
    const s = gappy();
    expect(floatIndexAtTime(s, DAY - 60)).toBeCloseTo(-1.5, 12);
    expect(floatIndexAtTime(s, DAY + 9 * 60)).toBeCloseTo(6.5, 12);
  });

  it('is NaN for an empty series or a non-finite time', () => {
    expect(Number.isNaN(floatIndexAtTime(new SeriesStore('1m'), DAY))).toBe(true);
    expect(Number.isNaN(floatIndexAtTime(gappy(), Number.NaN))).toBe(true);
  });

  it('works for a single bar', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(0)]);
    expect(floatIndexAtTime(s, DAY + 30)).toBeCloseTo(0, 12);
    expect(floatIndexAtTime(s, DAY + 150)).toBeCloseTo(2, 12);
    expect(floatIndexAtTime(s, DAY - 30)).toBeCloseTo(-1, 12);
  });
});

describe('timeAtFloatIndex', () => {
  it('maps bar centres to bucket middles and edges to bucket starts', () => {
    const s = gappy();
    expect(timeAtFloatIndex(s, 0)).toBeCloseTo(DAY + 30, 6);
    expect(timeAtFloatIndex(s, -0.5)).toBeCloseTo(DAY, 6);
    expect(timeAtFloatIndex(s, 3)).toBeCloseTo(DAY + 330, 6);
  });

  it('returns the start of the later bar on a gap boundary', () => {
    expect(timeAtFloatIndex(gappy(), 2.5)).toBeCloseTo(DAY + 300, 6);
  });

  it('extrapolates before the first and after the last bar', () => {
    const s = gappy();
    expect(timeAtFloatIndex(s, -1.5)).toBeCloseTo(DAY - 60, 6);
    expect(timeAtFloatIndex(s, 6.5)).toBeCloseTo(DAY + 9 * 60, 6);
  });

  it('is NaN for an empty series or a non-finite index', () => {
    expect(Number.isNaN(timeAtFloatIndex(new SeriesStore('1m'), 0))).toBe(true);
    expect(Number.isNaN(timeAtFloatIndex(gappy(), Number.NaN))).toBe(true);
  });
});

describe('time mapping properties', () => {
  const seriesArb = fc
    .uniqueArray(fc.integer({ min: 0, max: 300 }), { minLength: 1, maxLength: 30 })
    .map((minutes) => {
      const s = new SeriesStore('1m');
      s.setHistory(minutes.map(bar));
      return s;
    });

  it('index -> time -> index returns the same index', () => {
    fc.assert(
      fc.property(seriesArb, fc.double({ min: -5, max: 40, noNaN: true }), (s, x) => {
        expect(floatIndexAtTime(s, timeAtFloatIndex(s, x))).toBeCloseTo(x, 6);
      }),
      { numRuns: 300 },
    );
  });

  it('time -> index -> time returns the same time for times inside bars or outside the series', () => {
    fc.assert(
      fc.property(seriesArb, fc.integer({ min: -5, max: 40 }), fc.double({ min: 0, max: 0.999, noNaN: true }), (s, k, frac) => {
        // a time inside bucket k of the (possibly extrapolated) bar grid
        const i = Math.min(Math.max(k, 0), s.length - 1);
        const t = k >= 0 && k < s.length ? s.timeAt(k) + frac * 60 : k < 0 ? s.timeAt(0) + (k + frac) * 60 : s.timeAt(i) + (k - i + frac) * 60;
        expect(timeAtFloatIndex(s, floatIndexAtTime(s, t))).toBeCloseTo(t, 4);
      }),
      { numRuns: 300 },
    );
  });

  it('is monotonic: a later time never maps to an earlier index', () => {
    fc.assert(
      fc.property(seriesArb, fc.double({ min: -600, max: 20_000, noNaN: true }), fc.double({ min: 0, max: 5_000, noNaN: true }), (s, t, dt) => {
        expect(floatIndexAtTime(s, DAY + t + dt)).toBeGreaterThanOrEqual(floatIndexAtTime(s, DAY + t) - 1e-9);
      }),
      { numRuns: 300 },
    );
  });
});
