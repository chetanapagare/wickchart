// Horizontal scale: logical bar index <-> CSS px. Pure functions: nothing is mutated, every result is a new object.
// The right edge is the anchor. `rightIndex` always sits at x = width, so a resize keeps the newest bars in place.

import type { BarRange, TimeScaleLimits, TimeScaleState } from './types';

/** Empty bars kept right of the newest bar when the view jumps to the latest data. */
export const DEFAULT_RIGHT_MARGIN_BARS = 3;

/** Zoom and scroll limits used unless the host passes its own. Spacing is in CSS px per bar. */
export const DEFAULT_TIME_LIMITS: TimeScaleLimits = {
  minBarSpacing: 0.5,
  maxBarSpacing: 100,
  maxRightOffsetBars: 30,
  minVisibleBars: 2,
};

/**
 * Creates a view of `length` bars: 8 px (by default) per bar, the newest bar followed by
 * DEFAULT_RIGHT_MARGIN_BARS of empty space. `width` is the plot width in CSS px; `barSpacing` is clamped to `limits`.
 */
export function createTimeScale(
  width: number,
  length: number,
  limits: TimeScaleLimits = DEFAULT_TIME_LIMITS,
  barSpacing = 8,
): TimeScaleState {
  const start = {
    width,
    barSpacing: clampSpacing(barSpacing, limits),
    rightIndex: length - 1 + DEFAULT_RIGHT_MARGIN_BARS,
  };
  return clampRightIndex(start, length, limits);
}

/** CSS px (from the left edge of the plot) of the centre of bar `index`. `index` may be fractional; larger indices lie further right. */
export function indexToX(s: TimeScaleState, index: number): number {
  return s.width - (s.rightIndex - index) * s.barSpacing;
}

/** Exact inverse of indexToX: the fractional bar index under `x` (CSS px from the left edge of the plot). */
export function xToIndex(s: TimeScaleState, x: number): number {
  return s.rightIndex - (s.width - x) / s.barSpacing;
}

/** Fractional bar indices at the left edge (x = 0) and the right edge (x = width) of the plot, so `from <= to`. */
export function visibleIndexRange(s: TimeScaleState): { from: number; to: number } {
  return { from: xToIndex(s, 0), to: xToIndex(s, s.width) };
}

/**
 * Inclusive integer range of the bars that overlap the plot, or null when there are none.
 * A bar covers its centre plus or minus half a bar spacing (index i covers i - 0.5 .. i + 0.5);
 * one that only touches an edge counts as visible. The range is clipped to [0, length - 1].
 */
export function visibleBars(s: TimeScaleState, length: number): BarRange | null {
  if (length <= 0) return null;
  const { from, to } = visibleIndexRange(s);
  const first = Math.max(0, Math.ceil(from - 0.5));
  const last = Math.min(length - 1, Math.floor(to + 0.5));
  return first <= last ? { first, last } : null;
}

/** `spacing` (CSS px between bar centres) limited to [limits.minBarSpacing, limits.maxBarSpacing]. */
export function clampSpacing(spacing: number, limits: TimeScaleLimits): number {
  return Math.min(limits.maxBarSpacing, Math.max(limits.minBarSpacing, spacing));
}

/**
 * Keeps `rightIndex` (a bar index, may be fractional) inside [minRight, maxRight]:
 * maxRight leaves `limits.maxRightOffsetBars` of empty space after the newest bar, and
 * minRight keeps `limits.minVisibleBars` bars in view (the max wins if the two cross).
 * With no bars (length 0) there is nothing to limit, so the view is returned as it is.
 */
export function clampRightIndex(s: TimeScaleState, length: number, limits: TimeScaleLimits): TimeScaleState {
  if (length <= 0) return { ...s };
  const maxRight = length - 1 + limits.maxRightOffsetBars;
  const minRight = Math.min(maxRight, limits.minVisibleBars - 1);
  return { ...s, rightIndex: Math.min(maxRight, Math.max(minRight, s.rightIndex)) };
}

/**
 * Drag pan. The content follows the pointer: `dx` (CSS px) > 0 moves the content right,
 * which reveals older bars (rightIndex decreases); dx < 0 reveals newer bars. The result is clamped.
 */
export function panByPixels(s: TimeScaleState, dx: number, length: number, limits: TimeScaleLimits): TimeScaleState {
  return clampRightIndex({ ...s, rightIndex: s.rightIndex - dx / s.barSpacing }, length, limits);
}

/** Keyboard pan. `bars` > 0 moves the view toward newer bars (rightIndex increases), bars < 0 toward older ones. The result is clamped. */
export function panByBars(s: TimeScaleState, bars: number, length: number, limits: TimeScaleLimits): TimeScaleState {
  return clampRightIndex({ ...s, rightIndex: s.rightIndex + bars }, length, limits);
}

/**
 * Zoom around `anchorX` (CSS px from the left edge, e.g. the cursor or the pinch centre).
 * `factor` > 1 widens the bars (zoom in), < 1 narrows them; the spacing is clamped to `limits`.
 * The fractional bar index under `anchorX` stays under `anchorX`, then rightIndex is clamped.
 * A factor that is zero, negative or not finite changes nothing.
 */
export function zoomAt(s: TimeScaleState, factor: number, anchorX: number, length: number, limits: TimeScaleLimits): TimeScaleState {
  if (!Number.isFinite(factor) || factor <= 0) return { ...s };
  const barSpacing = clampSpacing(s.barSpacing * factor, limits);
  const rightIndex = xToIndex(s, anchorX) + (s.width - anchorX) / barSpacing;
  return clampRightIndex({ ...s, barSpacing, rightIndex }, length, limits);
}

/**
 * Sets the plot width (CSS px). The right edge stays fixed: spacing and rightIndex do not change,
 * so a wider plot shows more older bars on the left. `length` and `limits` are not needed (the clamp
 * does not depend on the width); they only keep the call shape the same as the other transitions.
 */
export function resizeWidth(s: TimeScaleState, width: number, _length: number, _limits: TimeScaleLimits): TimeScaleState {
  return { ...s, width };
}

/** Jumps to the newest bar with `marginBars` of empty space after it (bars, may be 0). The result is clamped. */
export function scrollToLatest(
  s: TimeScaleState,
  length: number,
  limits: TimeScaleLimits,
  marginBars = DEFAULT_RIGHT_MARGIN_BARS,
): TimeScaleState {
  return clampRightIndex({ ...s, rightIndex: length - 1 + marginBars }, length, limits);
}

/**
 * Sets the spacing so that all `length` bars plus `marginBars` fit the width (clamped to `limits`),
 * then scrolls to the newest bar. With nothing to fit (length + marginBars <= 0) the spacing is kept.
 */
export function fitAll(
  s: TimeScaleState,
  length: number,
  limits: TimeScaleLimits,
  marginBars = DEFAULT_RIGHT_MARGIN_BARS,
): TimeScaleState {
  const bars = length + marginBars;
  const barSpacing = bars > 0 ? clampSpacing(s.width / bars, limits) : s.barSpacing;
  return scrollToLatest({ ...s, barSpacing }, length, limits, marginBars);
}

/** True when there is at least one bar and the centre of the newest bar lies in [0, width] (inclusive). */
export function isLastBarVisible(s: TimeScaleState, length: number): boolean {
  if (length <= 0) return false;
  const x = indexToX(s, length - 1);
  return x >= 0 && x <= s.width;
}

/**
 * Index of the bar nearest to `x` (CSS px from the left edge), rounding halves up,
 * or null when `x` is left of the first bar, right of the last bar, not a number, or there are no bars.
 */
export function barIndexAtX(s: TimeScaleState, x: number, length: number): number | null {
  const index = Math.round(xToIndex(s, x));
  if (!(index >= 0 && index <= length - 1)) return null;
  return index + 0; // Math.round(-0.4) is -0; adding 0 turns it into 0.
}
