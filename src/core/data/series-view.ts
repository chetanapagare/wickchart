/** Read-only view of an ordered series: all that the scales and the chart state need. */
export interface SeriesView {
  readonly length: number;
  /** Seconds per bar. */
  readonly interval: number;
  /** Bucket start (epoch seconds) of bar `index`, or NaN when out of range. */
  timeAt(index: number): number;
  /** Largest index whose time is <= `time`, or -1 when `time` precedes every bar. */
  indexAtOrBefore(time: number): number;
  /** Lowest low and highest high over the inclusive index range (clamped), or null when empty. */
  priceRange(first: number, last: number): { min: number; max: number } | null;
}
