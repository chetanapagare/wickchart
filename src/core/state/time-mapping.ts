import type { SeriesView } from '../data/series-view';

/**
 * Logical (fractional) index of a time. Bar i covers the times [t_i, t_i + interval) and the indices
 * [i - 0.5, i + 0.5), so a bar's centre is index i. A time inside a gap between two bars collapses
 * onto the boundary between them (the scale gives gaps no width, decision L7). Before the first bar
 * and after the last, one interval is one index. NaN for an empty series.
 */
export function floatIndexAtTime(series: SeriesView, time: number): number {
  const n = series.length;
  if (n === 0 || !Number.isFinite(time)) return Number.NaN;
  const i = series.indexAtOrBefore(time);
  if (i < 0) return (time - series.timeAt(0)) / series.interval - 0.5;
  const fraction = (time - series.timeAt(i)) / series.interval;
  if (fraction < 1 || i === n - 1) return i - 0.5 + fraction;
  return i + 0.5;
}

/**
 * Inverse of {@link floatIndexAtTime}. An index on the boundary after a gap gives the start of the
 * later bar. NaN for an empty series.
 */
export function timeAtFloatIndex(series: SeriesView, index: number): number {
  const n = series.length;
  if (n === 0 || !Number.isFinite(index)) return Number.NaN;
  const j = Math.floor(index + 0.5);
  if (j < 0) return series.timeAt(0) + (index + 0.5) * series.interval;
  if (j > n - 1) return series.timeAt(n - 1) + (index + 0.5 - (n - 1)) * series.interval;
  return series.timeAt(j) + (index - j + 0.5) * series.interval;
}
