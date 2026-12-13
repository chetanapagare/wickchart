// BACKGROUND layer: fill, grid, price labels, time labels, axis borders. Opaque, redrawn only when the scales change.

import { formatPrice, niceTicks, priceToY } from '../core/scale/price-scale';
import type { Env } from './env';
import { AXIS_PADDING } from './layout';
import { lineWidth, snapLine } from './pixel';
import type { TextMeter } from './text-meter';
import { chooseTimeLabels } from './time-axis';
import type { FrameInput } from './types';

/** Fewest CSS px between price ticks. */
const MIN_TICK_PX = 44;

export function drawBackground(ctx: CanvasRenderingContext2D, env: Env, meter: TextMeter, frame: FrameInput): void {
  const { theme, fonts, layout, dpr, labels } = env;
  const { plot, priceAxis, timeAxis } = layout;
  const { state, series } = frame;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, layout.width, layout.height);

  const ticks = niceTicks(state.price.range, plot.height, MIN_TICK_PX);
  env.axisDecimals = Math.max(env.decimals, ticks.decimals);
  const data = series.columns();
  chooseTimeLabels(labels, state.time, data.time, data.length, series.interval, env.fmt);

  // Grid: horizontal at the price ticks, vertical at the time labels. One path, one stroke, clipped to the plot.
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  ctx.beginPath();
  for (let k = 0; k < ticks.values.length; k++) {
    const y = snapLine(priceToY(state.price, ticks.values[k]!), dpr);
    ctx.moveTo(plot.x, y);
    ctx.lineTo(plot.x + plot.width, y);
  }
  for (let k = 0; k < labels.count; k++) {
    const x = snapLine(labels.x[k]!, dpr);
    ctx.moveTo(x, plot.y);
    ctx.lineTo(x, plot.y + plot.height);
  }
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = lineWidth(dpr);
  ctx.stroke();
  ctx.restore();

  // Axis borders.
  ctx.beginPath();
  const borderX = snapLine(priceAxis.x, dpr);
  const borderY = snapLine(timeAxis.y, dpr);
  ctx.moveTo(borderX, 0);
  ctx.lineTo(borderX, plot.height);
  ctx.moveTo(0, borderY);
  ctx.lineTo(layout.width, borderY);
  ctx.strokeStyle = theme.axisBorder;
  ctx.stroke();

  // Price labels: right-aligned in the fixed-width axis. maxWidth squeezes a label that is too wide instead of overflowing.
  ctx.fillStyle = theme.axisText;
  ctx.font = fonts.mono;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const half = theme.fontSize / 2;
  const maxWidth = Math.max(1, priceAxis.width - 2 * AXIS_PADDING);
  for (let k = 0; k < ticks.values.length; k++) {
    const y = priceToY(state.price, ticks.values[k]!);
    if (y < half || y > plot.height - half) continue;
    ctx.fillText(formatPrice(ticks.values[k]!, env.axisDecimals), layout.width - AXIS_PADDING, y, maxWidth);
  }

  // Time labels, centred under their bar. Day, month and year starts are bold.
  ctx.textAlign = 'center';
  const labelY = timeAxis.y + timeAxis.height / 2;
  let bold = -1;
  for (let k = 0; k < labels.count; k++) {
    const isBold = labels.bold[k]!;
    const font = isBold === 1 ? fonts.textBold : fonts.text;
    const x = labels.x[k]!;
    const halfWidth = meter(font, labels.text[k]!) / 2;
    if (x - halfWidth < 0 || x + halfWidth > plot.width) continue;
    if (isBold !== bold) {
      ctx.font = font;
      bold = isBold;
    }
    ctx.fillText(labels.text[k]!, x, labelY);
  }
}
