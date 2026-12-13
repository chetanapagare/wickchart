import { describe, expect, it } from 'vitest';
import { SeriesStore } from '../../../src/core/data/series-store';
import { aggregateColumns, createColumns } from '../../../src/render/lod';
import { makeBars, makeSeries } from './fixtures';

describe('aggregateColumns', () => {
  it('merges bars that share a device-pixel column into one high-low column', () => {
    const series = new SeriesStore('1m');
    series.setHistory([
      { time: 0, open: 10, high: 12, low: 9, close: 11 },
      { time: 60, open: 11, high: 15, low: 10, close: 14 },
      { time: 120, open: 14, high: 14.5, low: 8, close: 9 },
      { time: 180, open: 9, high: 9.5, low: 8.5, close: 9.2 },
    ]);
    // spacing 0.4: bars 0..2 have centres at x = 0, 0.4, 0.8 (column 0); bar 3 is at x = 1.2 (column 1)
    const scale = { width: 10, barSpacing: 0.4, rightIndex: 3 + (10 - 1.2) / 0.4 };
    const out = createColumns(4);
    aggregateColumns(out, series.columns(), 0, 3, scale, 1);
    expect(out.count).toBe(2);
    expect([out.open[0], out.high[0], out.low[0], out.close[0]]).toEqual([10, 15, 8, 9]);
    expect([out.open[1], out.high[1], out.low[1], out.close[1]]).toEqual([9, 9.5, 8.5, 9.2]);
    expect(out.volume[0]).toBe(0);
  });

  it('marks empty columns with NaN, keeps the largest volume, and grows its buffers instead of overflowing', () => {
    const series = makeSeries(makeBars(50, '1m', true));
    const out = createColumns(2);
    aggregateColumns(out, series.columns(), 0, 49, { width: 400, barSpacing: 8, rightIndex: 49 }, 1);
    expect(out.high.length).toBeGreaterThanOrEqual(out.count);
    const empty = Array.from({ length: out.count }, (_, c) => c).filter((c) => Number.isNaN(out.high[c]!));
    expect(empty.length).toBe(out.count - 50); // one bar per 8 px column, empty columns in between
    expect(Math.max(...Array.from(out.volume.subarray(0, out.count)))).toBeGreaterThan(1000);
  });

  it('reuses the same buffers when they are big enough', () => {
    const series = makeSeries(makeBars(100));
    const out = createColumns(4096);
    const high = out.high;
    aggregateColumns(out, series.columns(), 0, 99, { width: 800, barSpacing: 1, rightIndex: 99 }, 2);
    expect(out.high).toBe(high);
  });
});
