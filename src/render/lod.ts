// Level of detail. When bars are closer than about 1.5 px, bars that land in the same device-pixel
// column are merged into one high-low column, so the work follows the screen width and not the bar count.

import type { SeriesColumns } from '../core/data/series-store';
import { indexToX } from '../core/scale/time-scale';
import type { TimeScaleState } from '../core/scale/types';

/** Bar spacing (CSS px) under which candles are aggregated. */
export const LOD_SPACING = 1.5;

/** Per-column aggregates. Slot `c` is device-pixel column `base + c`. Buffers are reused between frames. */
export interface Columns {
  base: number;
  count: number;
  /** NaN in `high` marks an empty column. */
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  /** Largest volume of the bars in the column; 0 when none has one. */
  volume: Float64Array;
}

export function createColumns(capacity = 2048): Columns {
  return {
    base: 0,
    count: 0,
    open: new Float64Array(capacity),
    high: new Float64Array(capacity),
    low: new Float64Array(capacity),
    close: new Float64Array(capacity),
    volume: new Float64Array(capacity),
  };
}

/** Merges the visible bars `first..last` into `out`. Open is the first bar's, close the last bar's of each column. */
export function aggregateColumns(out: Columns, data: SeriesColumns, first: number, last: number, scale: TimeScaleState, dpr: number): void {
  const base = Math.floor(indexToX(scale, first) * dpr);
  const count = Math.floor(indexToX(scale, last) * dpr) - base + 1;
  if (out.high.length < count) {
    const capacity = Math.max(count, out.high.length * 2);
    out.open = new Float64Array(capacity);
    out.high = new Float64Array(capacity);
    out.low = new Float64Array(capacity);
    out.close = new Float64Array(capacity);
    out.volume = new Float64Array(capacity);
  }
  out.base = base;
  out.count = count;
  out.high.fill(Number.NaN, 0, count);
  out.volume.fill(0, 0, count);

  for (let i = first; i <= last; i++) {
    const c = Math.floor(indexToX(scale, i) * dpr) - base;
    if (c < 0 || c >= count) continue;
    if (Number.isNaN(out.high[c]!)) {
      out.open[c] = data.open[i]!;
      out.high[c] = data.high[i]!;
      out.low[c] = data.low[i]!;
    } else {
      if (data.high[i]! > out.high[c]!) out.high[c] = data.high[i]!;
      if (data.low[i]! < out.low[c]!) out.low[c] = data.low[i]!;
    }
    out.close[c] = data.close[i]!;
    if (data.volume[i]! > out.volume[c]!) out.volume[c] = data.volume[i]!;
  }
}
