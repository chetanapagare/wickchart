// OVERLAY layer: crosshair, price and time pills, OHLC legend, feed-health badge, integrity legend.
// Transparent and cheap: mouse movement redraws only this layer. Everything is drawn on the canvas, never as DOM.

import { formatPrice, yToPrice } from '../core/scale/price-scale';
import { barIndexAtX, xToIndex, indexToX } from '../core/scale/time-scale';
import { timeAtFloatIndex } from '../core/state/time-mapping';
import type { Env } from './env';
import { formatLegend } from './format';
import { AXIS_PADDING } from './layout';
import { lineWidth, snapLine } from './pixel';
import type { TextMeter } from './text-meter';
import type { ConnectionStatus, FrameInput } from './types';

const TAU = Math.PI * 2;
const DASH = [4, 3];
const SWATCH_DASH = [3, 2];
const NO_DASH: number[] = [];
const MARGIN = 6;
const PILL_PADDING = 6;
const ROW_HEIGHT = 16;

const BADGE_TEXT: Record<ConnectionStatus, string> = {
  live: 'LIVE',
  reconnecting: 'RECONNECTING',
  stale: 'STALE',
  down: 'DOWN',
  simulated: 'SIMULATED',
  idle: '',
};

const INTEGRITY_ROWS = [
  { kind: 'gap', label: 'gap: missing bars' },
  { kind: 'repaired', label: 'repaired: backfilled' },
  { kind: 'stale', label: 'stale: no live data' },
  { kind: 'reconnect', label: 'reconnect: link lost' },
] as const;

export function drawOverlay(ctx: CanvasRenderingContext2D, env: Env, meter: TextMeter, frame: FrameInput): void {
  const { layout, dpr } = env;
  const { plot } = layout;
  const { state, series } = frame;
  const n = series.length;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, layout.width, layout.height);

  let hovered = -1;
  const cross = state.crosshair;
  if (cross !== null && cross.x >= 0 && cross.x <= plot.width && cross.y >= 0 && cross.y <= plot.height) {
    const index = barIndexAtX(state.time, cross.x, n);
    hovered = index ?? -1;
    // Snap to the bar centre; past the last bar there is nothing to snap to, so follow the pointer.
    const x = index !== null ? indexToX(state.time, index) : cross.x;
    const time = index !== null ? series.timeAt(index) : timeAtFloatIndex(series, xToIndex(state.time, cross.x));
    drawCrosshair(ctx, env, meter, frame, x, cross.y, time);
  }

  const bar = series.barAt(hovered >= 0 ? hovered : n - 1);
  if (bar !== undefined) drawLegend(ctx, env, meter, formatLegend(bar, env.axisDecimals), bar.close >= bar.open);
  drawBadge(ctx, env, meter, frame.connection);
  if (frame.showIntegrityLegend) drawIntegrityLegend(ctx, env, meter);
}

function drawCrosshair(ctx: CanvasRenderingContext2D, env: Env, meter: TextMeter, frame: FrameInput, x: number, y: number, time: number): void {
  const { theme, fonts, layout, dpr } = env;
  const { plot, priceAxis, timeAxis } = layout;
  const pillHeight = Math.round(theme.fontSize + 8);

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  ctx.beginPath();
  const lineX = snapLine(x, dpr);
  const lineY = snapLine(y, dpr);
  ctx.moveTo(lineX, 0);
  ctx.lineTo(lineX, plot.height);
  ctx.moveTo(0, lineY);
  ctx.lineTo(plot.width, lineY);
  ctx.strokeStyle = theme.crosshair;
  ctx.lineWidth = lineWidth(dpr);
  ctx.setLineDash(DASH);
  ctx.stroke();
  ctx.setLineDash(NO_DASH);
  ctx.restore();

  // Price pill on the axis, at the pointer's height.
  const top = Math.max(0, Math.round(Math.min(Math.max(y - pillHeight / 2, 0), plot.height - pillHeight)));
  ctx.fillStyle = theme.labelBackground;
  ctx.fillRect(priceAxis.x, top, priceAxis.width, pillHeight);
  ctx.fillStyle = theme.labelText;
  ctx.font = fonts.mono;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const maxWidth = Math.max(1, priceAxis.width - 2 * AXIS_PADDING);
  ctx.fillText(formatPrice(yToPrice(frame.state.price, y), env.axisDecimals), layout.width - AXIS_PADDING, top + pillHeight / 2, maxWidth);

  // Time pill on the bottom axis: the bar's full date and time.
  if (!Number.isFinite(time)) return;
  const label = env.fmt.full(time, frame.timeframe);
  const width = meter(fonts.textBold, label) + 2 * PILL_PADDING;
  const left = Math.round(Math.min(Math.max(x - width / 2, 0), layout.width - width));
  ctx.fillStyle = theme.labelBackground;
  ctx.fillRect(left, timeAxis.y + 2, width, timeAxis.height - 4);
  ctx.fillStyle = theme.labelText;
  ctx.font = fonts.textBold;
  ctx.textAlign = 'left';
  ctx.fillText(label, left + PILL_PADDING, timeAxis.y + timeAxis.height / 2);
}

/** `O H L C  +x.xx%  V` in the top-left corner, coloured by the bar's direction. */
function drawLegend(ctx: CanvasRenderingContext2D, env: Env, meter: TextMeter, text: string, rising: boolean): void {
  const { theme, fonts } = env;
  const height = theme.legendFontSize + 8;
  ctx.fillStyle = theme.legendBackground;
  ctx.fillRect(MARGIN, MARGIN, meter(fonts.legend, text) + 2 * PILL_PADDING, height);
  ctx.fillStyle = rising ? theme.up : theme.down;
  ctx.font = fonts.legend;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, MARGIN + PILL_PADDING, MARGIN + height / 2);
}

function statusColor(env: Env, status: ConnectionStatus): string {
  const { theme } = env;
  switch (status) {
    case 'live':
      return theme.statusLive;
    case 'reconnecting':
      return theme.statusReconnecting;
    case 'stale':
      return theme.statusStale;
    case 'down':
      return theme.statusDown;
    case 'simulated':
      return theme.statusSimulated;
    case 'idle':
      return theme.axisText;
  }
}

/** Feed-health badge in the top-right corner: a dot and a word, so colour is never the only signal. Returns its height (0 when idle). */
function drawBadge(ctx: CanvasRenderingContext2D, env: Env, meter: TextMeter, status: ConnectionStatus): number {
  const label = BADGE_TEXT[status];
  if (label === '') return 0;
  const { theme, fonts, layout } = env;
  const height = theme.legendFontSize + 8;
  const width = 2 * PILL_PADDING + 14 + meter(fonts.textBold, label);
  const left = layout.plot.width - MARGIN - width;
  ctx.fillStyle = theme.legendBackground;
  ctx.fillRect(left, MARGIN, width, height);
  ctx.beginPath();
  ctx.arc(left + PILL_PADDING + 4, MARGIN + height / 2, 4, 0, TAU);
  ctx.fillStyle = statusColor(env, status);
  ctx.fill();
  ctx.fillStyle = theme.legendText;
  ctx.font = fonts.textBold;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, left + PILL_PADDING + 14, MARGIN + height / 2);
  return height;
}

/** Compact key for the four integrity markers, under the badge. */
/** Bottom-left of the plot: the newest bars are at the right, so the key must not cover them. */
function drawIntegrityLegend(ctx: CanvasRenderingContext2D, env: Env, meter: TextMeter): void {
  const { theme, fonts, layout } = env;
  let widest = 0;
  for (const row of INTEGRITY_ROWS) widest = Math.max(widest, meter(fonts.text, row.label));
  const width = 2 * PILL_PADDING + 16 + widest;
  const height = INTEGRITY_ROWS.length * ROW_HEIGHT + 2 * PILL_PADDING - 4;
  const left = MARGIN;
  const top = layout.plot.height - MARGIN - height;
  ctx.fillStyle = theme.legendBackground;
  ctx.fillRect(left, top, width, height);

  ctx.font = fonts.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let r = 0; r < INTEGRITY_ROWS.length; r++) {
    const row = INTEGRITY_ROWS[r]!;
    const cy = top + PILL_PADDING - 2 + r * ROW_HEIGHT + ROW_HEIGHT / 2;
    const cx = left + PILL_PADDING + 4;
    ctx.beginPath();
    if (row.kind === 'gap') {
      ctx.moveTo(cx, cy - 5);
      ctx.lineTo(cx, cy + 5);
      ctx.strokeStyle = theme.gapMarker;
      ctx.lineWidth = 1;
      ctx.setLineDash(SWATCH_DASH);
      ctx.stroke();
      ctx.setLineDash(NO_DASH);
    } else if (row.kind === 'repaired') {
      ctx.arc(cx, cy, 2.5, 0, TAU);
      ctx.fillStyle = theme.repairedMarker;
      ctx.fill();
    } else {
      ctx.rect(cx - 4, cy - 4, 8, 8);
      ctx.fillStyle = row.kind === 'stale' ? theme.statusStale : theme.statusReconnecting;
      ctx.fill();
    }
    ctx.fillStyle = theme.legendText;
    ctx.fillText(row.label, left + PILL_PADDING + 16, cy);
  }
}
