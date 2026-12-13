// Vertical scale: price <-> CSS px, auto-fit with padding, drag and shift, nice ticks.
// Pure functions: nothing is mutated, every result is a new object. y = 0 is the top (range.max), y = height the bottom (range.min).

import type { NiceTicks, PriceRange, PriceScaleState } from './types';

/** Empty space around the data, as fractions of the data span (0.1 = 10%). */
export interface PricePadding {
  top: number;
  bottom: number;
}

/** 10% of the data span above the highest price, 8% below the lowest. */
export const DEFAULT_PRICE_PADDING: PricePadding = { top: 0.1, bottom: 0.08 };

/** Smallest price span the scale holds, so that dividing by the span is always safe. */
const MIN_SPAN = 1e-9;

/** Most ticks niceTicks will ever return, so that a wrong pixel size cannot make it loop for ages. */
const MAX_TICKS = 1000;

/** A fresh scale `height` CSS px tall showing `range`, in auto mode. */
export function createPriceScale(height: number, range: PriceRange): PriceScaleState {
  return { height, range: { ...range }, mode: 'auto' };
}

/**
 * The range to show for visible data: `max` grows by span * padding.top and `min` shrinks by
 * span * padding.bottom (prices, not px). A flat range (min === max) has no span to pad,
 * so 1% of the price (at least 1e-9) is used as the span instead. Needs finite numbers with min <= max.
 */
export function autoFitRange(visible: PriceRange, padding: PricePadding = DEFAULT_PRICE_PADDING): PriceRange {
  const span = visible.max > visible.min ? visible.max - visible.min : Math.max(Math.abs(visible.max) * 0.01, MIN_SPAN);
  return { min: visible.min - span * padding.bottom, max: visible.max + span * padding.top };
}

/** CSS px from the top of the plot for `price`: 0 at range.max, `height` at range.min; larger prices are higher (smaller y). */
export function priceToY(s: PriceScaleState, price: number): number {
  return ((s.range.max - price) * s.height) / (s.range.max - s.range.min);
}

/** Exact inverse of priceToY: the price at `y` CSS px from the top of the plot. Needs height > 0. */
export function yToPrice(s: PriceScaleState, y: number): number {
  return s.range.max - (y * (s.range.max - s.range.min)) / s.height;
}

/**
 * Refits to the prices of the visible bars (null when none are visible). Only in 'auto' mode:
 * a 'manual' scale keeps its range. `padding` defaults to DEFAULT_PRICE_PADDING.
 */
export function withVisibleBars(s: PriceScaleState, visible: PriceRange | null, padding?: PricePadding): PriceScaleState {
  if (s.mode === 'manual' || visible === null) return { ...s, range: { ...s.range } };
  return { ...s, range: autoFitRange(visible, padding) };
}

/** Sets the plot height in CSS px. The price range does not change. */
export function resizeHeight(s: PriceScaleState, height: number): PriceScaleState {
  return { ...s, height, range: { ...s.range } };
}

/** Pins the range and switches to 'manual' mode. A span below 1e-9 is widened symmetrically around its centre to 1e-9. */
export function setManualRange(s: PriceScaleState, range: PriceRange): PriceScaleState {
  if (range.max - range.min >= MIN_SPAN) return { ...s, range: { ...range }, mode: 'manual' };
  const centre = (range.min + range.max) / 2;
  return { ...s, range: { min: centre - MIN_SPAN / 2, max: centre + MIN_SPAN / 2 }, mode: 'manual' };
}

/** Switches back to 'auto' mode. The range stays as it is until the next withVisibleBars. */
export function resetToAuto(s: PriceScaleState): PriceScaleState {
  return { ...s, range: { ...s.range }, mode: 'auto' };
}

/**
 * Scales the span of `range` by `factor` (> 1 widens) around `anchorPrice`, which keeps its relative
 * position inside the range (0 = min, 1 = max) even when it lies outside. A factor that is zero,
 * negative or not finite returns the range unchanged.
 */
export function scaleRange(range: PriceRange, factor: number, anchorPrice: number): PriceRange {
  if (!Number.isFinite(factor) || factor <= 0) return { ...range };
  return {
    min: anchorPrice - (anchorPrice - range.min) * factor,
    max: anchorPrice + (range.max - anchorPrice) * factor,
  };
}

/**
 * Price-axis drag, `dy` in CSS px. Dragging down (dy > 0) widens the range, so the candles get smaller;
 * up narrows it. The factor is exp(dy * sensitivity) and the range centre stays put. Always 'manual'.
 */
export function dragScale(s: PriceScaleState, dy: number, sensitivity = 0.005): PriceScaleState {
  const centre = (s.range.min + s.range.max) / 2;
  return setManualRange(s, scaleRange(s.range, Math.exp(dy * sensitivity), centre));
}

/**
 * Vertical pan, `dyPx` in CSS px. The content follows the pointer: dyPx > 0 (pointer down) moves the
 * content down, so the range moves UP by dyPx / height * span. Always 'manual'. Needs height > 0.
 */
export function shiftRange(s: PriceScaleState, dyPx: number): PriceScaleState {
  const shift = (dyPx / s.height) * (s.range.max - s.range.min);
  return setManualRange(s, { min: s.range.min + shift, max: s.range.max + shift });
}

// The text '5e-2' parses to the double nearest 0.05, which `5 * 10 ** -2` does not promise.
const decimal = (mantissa: number, exponent: number): number => Number(`${mantissa}e${exponent}`);

/**
 * Tick values for a price axis `heightPx` CSS px tall. The step is 1, 2 or 5 times a power of ten:
 * the smallest one that is at least span / max(1, floor(heightPx / minPxBetweenTicks)). `values` are the
 * multiples of the step inside [min, max], ascending, built from whole numbers of 10^-decimals so no
 * rounding error builds up; `decimals` is the digit count that prints every tick exactly.
 * A degenerate range, a tiny height or a range too fine for double precision gives empty `values`, never an error.
 */
export function niceTicks(range: PriceRange, heightPx: number, minPxBetweenTicks = 40): NiceTicks {
  const fit = Math.floor(heightPx / minPxBetweenTicks);
  const maxTicks = Number.isFinite(fit) && fit > 1 ? Math.min(fit, MAX_TICKS) : 1;
  const wanted = (range.max - range.min) / maxTicks;
  if (!(wanted > 0) || !Number.isFinite(wanted)) return { step: 1, decimals: 0, values: [] };

  let exponent = Math.floor(Math.log10(wanted));
  let mantissa = [1, 2, 5].find((m) => decimal(m, exponent) >= wanted);
  if (mantissa === undefined) {
    mantissa = 1;
    exponent += 1;
  }
  const step = decimal(mantissa, exponent);
  const decimals = Math.max(0, -exponent);
  const scale = decimal(1, decimals); // every tick is a whole number of 1 / scale
  const unit = Math.round(step * scale); // the step, as a whole number of 1 / scale

  // Past 2^53 units a tick can no longer be told from its neighbour.
  if (!(Math.max(Math.abs(range.min), Math.abs(range.max)) * scale < Number.MAX_SAFE_INTEGER)) {
    return { step, decimals, values: [] };
  }

  // One multiple beyond each end is tried, then the exact tick value decides if it is inside.
  const values: number[] = [];
  const lastMultiple = Math.floor(range.max / step) + 1;
  for (let k = Math.ceil(range.min / step) - 1; k <= lastMultiple; k += 1) {
    const value = (k * unit) / scale;
    if (value >= range.min && value <= range.max) values.push(value);
  }
  return { step, decimals, values };
}

/**
 * `value` with exactly `decimals` digits after the point (clamped to 0..100), and never a negative
 * zero: "-0", "-0.00" and so on are printed without the sign. NaN and infinities give ''.
 */
export function formatPrice(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return '';
  const text = value.toFixed(Math.min(100, Math.max(0, decimals)));
  return /^-0(\.0+)?$/.test(text) ? text.slice(1) : text;
}
