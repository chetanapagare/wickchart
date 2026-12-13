// Where each region sits, in CSS px. The price axis is on the right with a width that depends only on
// the font and the number of decimals, so changing labels can never move the plot.

import type { Theme } from './theme';
import { fontString } from './theme';

export { backingSize } from './pixel';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Layout {
  /** CSS px. */
  width: number;
  height: number;
  plot: Rect;
  priceAxis: Rect;
  timeAxis: Rect;
}

/** Space between a price label and the edges of the axis. */
export const AXIS_PADDING = 8;
const MIN_AXIS_WIDTH = 40;
const MAX_INTEGER_DIGITS = 6;

export function computeLayout(cssWidth: number, cssHeight: number, axisWidthPx: number, theme: Theme): Layout {
  const width = Math.max(0, cssWidth);
  const height = Math.max(0, cssHeight);
  const axisWidth = Math.min(axisWidthPx, width);
  const axisHeight = Math.min(theme.timeAxisHeight, height);
  const plot: Rect = { x: 0, y: 0, width: width - axisWidth, height: height - axisHeight };
  return {
    width,
    height,
    plot,
    priceAxis: { x: plot.width, y: 0, width: axisWidth, height: plot.height },
    timeAxis: { x: 0, y: plot.height, width: plot.width, height: axisHeight },
  };
}

const measured = new WeakMap<object, Map<string, number>>();

/**
 * Width of the price axis for labels with `decimals` decimals: the widest plausible label
 * (nines, with fewer integer digits as decimals grow) plus padding. Measured once per (font, decimals) and context.
 */
export function measureAxisWidth(ctx: CanvasRenderingContext2D, theme: Theme, decimals: number): number {
  const places = Math.max(0, Math.min(100, Math.floor(decimals)));
  const font = fontString(theme.fontSize, theme.monoFamily);
  const key = `${font}|${places}`;
  let cache = measured.get(ctx);
  if (cache === undefined) {
    cache = new Map();
    measured.set(ctx, cache);
  }
  let width = cache.get(key);
  if (width === undefined) {
    const integerDigits = Math.max(2, Math.min(MAX_INTEGER_DIGITS, 8 - places));
    const label = `${'9'.repeat(integerDigits)}${places > 0 ? '.' : ''}${'9'.repeat(places)}`;
    const previous = ctx.font;
    ctx.font = font;
    width = Math.max(MIN_AXIS_WIDTH, Math.ceil(ctx.measureText(label).width) + 2 * AXIS_PADDING);
    ctx.font = previous;
    cache.set(key, width);
  }
  return width;
}
