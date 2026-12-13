// Shared shapes for the portable scale math. Pure data, no behaviour.

/** Horizontal view. Bars are evenly spaced by logical index (decision L7), so time gaps take no space. */
export interface TimeScaleState {
  /** Width of the plot area in CSS px (excludes the price axis). */
  width: number;
  /** CSS px between the centres of two adjacent bars. */
  barSpacing: number;
  /** Logical (fractional) bar index that sits at the right edge of the plot, x = width. */
  rightIndex: number;
}

export interface TimeScaleLimits {
  minBarSpacing: number;
  maxBarSpacing: number;
  /** Most bars of empty space that may show right of the last bar. */
  maxRightOffsetBars: number;
  /** Panning left stops when only this many bars would stay in view. */
  minVisibleBars: number;
}

/** Inclusive integer bar indices. */
export interface BarRange {
  first: number;
  last: number;
}

export interface PriceRange {
  min: number;
  max: number;
}

export interface PriceScaleState {
  /** Height of the plot area in CSS px. */
  height: number;
  /** Visible price range. y = 0 is range.max, y = height is range.min. */
  range: PriceRange;
  /** 'auto' follows the visible bars; 'manual' keeps `range` until reset. */
  mode: 'auto' | 'manual';
}

export interface NiceTicks {
  /** Distance between ticks: 1, 2 or 5 times a power of ten. */
  step: number;
  /** Decimals needed to print every tick exactly. */
  decimals: number;
  /** Ascending tick values inside the range. */
  values: number[];
}
