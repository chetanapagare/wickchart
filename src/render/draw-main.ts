// MAIN layer: integrity bands, live-bar highlight, volume, gap markers, candles, repaired markers, live price line.
// Transparent (sits over the background). Everything is clipped to the plot, only visible bars are touched, and each
// colour is one path and one fill: a frame costs a handful of fill/stroke calls however many bars are in view.

import { FLAG_GAP_BEFORE, FLAG_LIVE, FLAG_REPAIRED } from '../core/data/series-store';
import type { SeriesColumns } from '../core/data/series-store';
import { formatPrice, priceToY } from '../core/scale/price-scale';
import { indexToX, visibleBars } from '../core/scale/time-scale';
import type { BarRange } from '../core/scale/types';
import { floatIndexAtTime } from '../core/state/time-mapping';
import type { Env } from './env';
import { formatCountdown } from './format';
import { AXIS_PADDING } from './layout';
import { aggregateColumns, LOD_SPACING } from './lod';
import { candleWidths, lineDevicePx, lineWidth, snap, snapLine } from './pixel';
import type { FrameInput } from './types';

const TAU = Math.PI * 2;
const VOLUME_FRACTION = 0.18;
const MIN_BAND_PX = 2;
/** Under this spacing (CSS px) per-bar dots are not drawn: they would smear into a line. */
const MIN_DOT_SPACING = 2;
const DASH = [4, 3];
const NO_DASH: number[] = [];

export function drawMain(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput): void {
  const { layout, dpr } = env;
  const { plot } = layout;
  const { state, series } = frame;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, layout.width, layout.height);
  const data = series.columns();
  if (data.length === 0) return;

  const range = visibleBars(state.time, data.length);
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  if (range !== null) {
    const lod = state.time.barSpacing < LOD_SPACING;
    if (lod) aggregateColumns(env.columns, data, range.first, range.last, state.time, dpr);
    drawBands(ctx, env, frame);
    drawLiveHighlight(ctx, env, frame, data, range);
    if (series.hasVolume) drawVolume(ctx, env, frame, data, range, lod);
    drawGaps(ctx, env, frame, data, range);
    if (lod) drawColumnCandles(ctx, env, frame);
    else drawCandles(ctx, env, frame, data, range);
    drawRepaired(ctx, env, frame, data, range);
  }
  drawPriceLine(ctx, env, frame, data);
  ctx.restore();
  drawPriceLabels(ctx, env, frame, data);
}

/** Reconnect and stale windows as translucent vertical bands: one path and one fill per kind. */
function drawBands(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput): void {
  const { bands, state, series } = frame;
  const { plot } = env.layout;
  for (let pass = 0; pass < 2; pass++) {
    const kind = pass === 0 ? 'reconnect' : 'stale';
    let any = false;
    ctx.beginPath();
    for (let k = 0; k < bands.length; k++) {
      const band = bands[k]!;
      if (band.kind !== kind) continue;
      const x1 = indexToX(state.time, floatIndexAtTime(series, band.fromTime));
      const x2 = indexToX(state.time, floatIndexAtTime(series, band.toTime));
      if (!(x2 >= 0 && x1 <= plot.width)) continue; // also skips NaN
      const left = Math.max(0, x1);
      ctx.rect(left, 0, Math.max(MIN_BAND_PX, Math.min(plot.width, x2) - left), plot.height);
      any = true;
    }
    if (!any) continue;
    ctx.fillStyle = kind === 'reconnect' ? env.theme.reconnectBand : env.theme.staleBand;
    ctx.fill();
  }
}

/** A faint column behind the forming candle (the newest bar, once a live tick has touched it). */
function drawLiveHighlight(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput, data: SeriesColumns, range: BarRange): void {
  const last = data.length - 1;
  if (range.last !== last || (data.flags[last]! & FLAG_LIVE) === 0) return;
  const { time } = frame.state;
  const left = snap(indexToX(time, last) - time.barSpacing / 2, env.dpr);
  const right = snap(indexToX(time, last) + time.barSpacing / 2, env.dpr);
  ctx.fillStyle = env.theme.liveHighlight;
  ctx.fillRect(left, 0, Math.max(right - left, 1 / env.dpr), env.layout.plot.height);
}

/** Volume in the bottom 18% of the plot, scaled to the largest visible volume. Bars without volume are skipped. */
function drawVolume(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput, data: SeriesColumns, range: BarRange, lod: boolean): void {
  const { dpr, theme } = env;
  const { time } = frame.state;
  const paneDevice = Math.round(env.layout.plot.height * VOLUME_FRACTION * dpr);
  const bottomDevice = Math.round(env.layout.plot.height * dpr);
  const body = lod ? 1 : candleWidths(time.barSpacing, dpr).body;
  const cols = env.columns;

  let max = 0;
  if (lod) for (let c = 0; c < cols.count; c++) max = Math.max(max, cols.volume[c]!);
  else for (let i = range.first; i <= range.last; i++) if (data.volume[i]! > max) max = data.volume[i]!;
  if (!(max > 0)) return;

  for (let pass = 0; pass < 2; pass++) {
    const up = pass === 0;
    ctx.beginPath();
    if (lod) {
      for (let c = 0; c < cols.count; c++) {
        const v = cols.volume[c]!;
        if (!(v > 0) || (cols.close[c]! >= cols.open[c]!) !== up) continue;
        const h = Math.max(1, Math.round((v / max) * paneDevice));
        ctx.rect((cols.base + c) / dpr, (bottomDevice - h) / dpr, 1 / dpr, h / dpr);
      }
    } else {
      for (let i = range.first; i <= range.last; i++) {
        const v = data.volume[i]!;
        if (!(v > 0) || (data.close[i]! >= data.open[i]!) !== up) continue;
        const h = Math.max(1, Math.round((v / max) * paneDevice));
        const left = Math.round(indexToX(time, i) * dpr - body / 2);
        ctx.rect(left / dpr, (bottomDevice - h) / dpr, body / dpr, h / dpr);
      }
    }
    ctx.fillStyle = up ? theme.volumeUp : theme.volumeDown;
    ctx.fill();
  }
}

/** A dashed separator on the left edge of each bar that follows a missing interval, with a small cap. One path, one stroke. */
function drawGaps(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput, data: SeriesColumns, range: BarRange): void {
  const { dpr, theme } = env;
  let any = false;
  let lastColumn = Number.NaN;
  ctx.beginPath();
  for (let i = range.first; i <= range.last; i++) {
    if ((data.flags[i]! & FLAG_GAP_BEFORE) === 0) continue;
    const edge = indexToX(frame.state.time, i - 0.5);
    const column = Math.floor(edge * dpr);
    if (column === lastColumn) continue; // many gaps in one device column: draw one marker
    lastColumn = column;
    const x = snapLine(edge, dpr);
    ctx.moveTo(x, 0);
    ctx.lineTo(x, env.layout.plot.height);
    ctx.moveTo(x - 2, 3);
    ctx.lineTo(x + 2, 3);
    any = true;
  }
  if (!any) return;
  ctx.strokeStyle = theme.gapMarker;
  ctx.lineWidth = lineWidth(dpr);
  ctx.setLineDash(DASH);
  ctx.stroke();
  ctx.setLineDash(NO_DASH);
}

const WICKS = 1;
const BODIES = 2;

/**
 * Candles, one pass per direction. Wick and body are rectangles snapped to whole device pixels (body at least 1 device px
 * tall). Same colour for wick and body: one path, one fill. A hollow rising body is a ring (outer minus inner rectangle,
 * even-odd fill), so its wick goes in a path of its own.
 */
function drawCandles(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput, data: SeriesColumns, range: BarRange): void {
  const { theme } = env;
  for (let pass = 0; pass < 2; pass++) {
    const up = pass === 0;
    const bodyColor = up ? theme.up : theme.down;
    const wickColor = up ? theme.wickUp : theme.wickDown;
    const hollow = up && theme.hollowUp;
    if (wickColor === bodyColor && !hollow) {
      candlePath(ctx, env, frame, data, range, up, WICKS | BODIES, false);
      ctx.fillStyle = bodyColor;
      ctx.fill();
    } else {
      candlePath(ctx, env, frame, data, range, up, WICKS, false);
      ctx.fillStyle = wickColor;
      ctx.fill();
      candlePath(ctx, env, frame, data, range, up, BODIES, hollow);
      ctx.fillStyle = bodyColor;
      ctx.fill(hollow ? 'evenodd' : 'nonzero');
    }
  }
}

/** Builds the path of the wicks and/or bodies of every visible bar that rises (`up`) or falls. No allocation per bar. */
function candlePath(
  ctx: CanvasRenderingContext2D,
  env: Env,
  frame: FrameInput,
  data: SeriesColumns,
  range: BarRange,
  up: boolean,
  parts: number,
  hollow: boolean,
): void {
  const { dpr } = env;
  const { time, price } = frame.state;
  const { body, wick } = candleWidths(time.barSpacing, dpr);
  const edge = lineDevicePx(dpr); // outline thickness of a hollow body, in device px
  ctx.beginPath();
  for (let i = range.first; i <= range.last; i++) {
    const open = data.open[i]!;
    const close = data.close[i]!;
    if ((close >= open) !== up) continue;
    const centre = indexToX(time, i) * dpr;
    if ((parts & WICKS) !== 0) {
      const top = Math.round(priceToY(price, data.high[i]!) * dpr);
      const bottom = Math.round(priceToY(price, data.low[i]!) * dpr);
      ctx.rect(Math.round(centre - wick / 2) / dpr, top / dpr, wick / dpr, Math.max(1, bottom - top) / dpr);
    }
    if ((parts & BODIES) !== 0) {
      const top = Math.round(priceToY(price, up ? close : open) * dpr);
      let bottom = Math.round(priceToY(price, up ? open : close) * dpr);
      if (bottom - top < 1) bottom = top + 1;
      const left = Math.round(centre - body / 2);
      ctx.rect(left / dpr, top / dpr, body / dpr, (bottom - top) / dpr);
      if (hollow && body > 2 * edge && bottom - top > 2 * edge) {
        ctx.rect((left + edge) / dpr, (top + edge) / dpr, (body - 2 * edge) / dpr, (bottom - top - 2 * edge) / dpr);
      }
    }
  }
}

/** Level of detail: one high-low column per device pixel, rising and falling columns in one path each. */
function drawColumnCandles(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput): void {
  const { dpr, theme, columns: cols } = env;
  const { price } = frame.state;
  for (let pass = 0; pass < 2; pass++) {
    const up = pass === 0;
    ctx.beginPath();
    for (let c = 0; c < cols.count; c++) {
      const high = cols.high[c]!;
      if (Number.isNaN(high) || (cols.close[c]! >= cols.open[c]!) !== up) continue;
      const top = Math.round(priceToY(price, high) * dpr);
      const bottom = Math.round(priceToY(price, cols.low[c]!) * dpr);
      ctx.rect((cols.base + c) / dpr, top / dpr, 1 / dpr, Math.max(1, bottom - top) / dpr);
    }
    ctx.fillStyle = up ? theme.up : theme.down;
    ctx.fill();
  }
}

/** A small dot under the low of each repaired (backfilled) bar. One path, one fill. */
function drawRepaired(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput, data: SeriesColumns, range: BarRange): void {
  const { time, price } = frame.state;
  if (time.barSpacing < MIN_DOT_SPACING) return;
  const radius = 2.5;
  let any = false;
  ctx.beginPath();
  for (let i = range.first; i <= range.last; i++) {
    if ((data.flags[i]! & FLAG_REPAIRED) === 0) continue;
    const x = indexToX(time, i);
    const y = priceToY(price, data.low[i]!) + 7;
    ctx.moveTo(x + radius, y);
    ctx.arc(x, y, radius, 0, TAU);
    any = true;
  }
  if (!any) return;
  ctx.fillStyle = env.theme.repairedMarker;
  ctx.fill();
}

/** Green when the newest close is above the previous close (or the bar's open for a lone bar), red below, neutral when equal. */
function livePriceColor(env: Env, data: SeriesColumns): string {
  const n = data.length;
  const close = data.close[n - 1]!;
  const reference = n > 1 ? data.close[n - 2]! : data.open[n - 1]!;
  return close > reference ? env.theme.up : close < reference ? env.theme.down : env.theme.priceLine;
}

/** The dashed live price line across the plot (inside the plot clip; hidden when the price is off screen). */
function drawPriceLine(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput, data: SeriesColumns): void {
  const { dpr, layout } = env;
  const y = priceToY(frame.state.price, data.close[data.length - 1]!);
  if (!(y >= 0 && y <= layout.plot.height)) return;
  const line = snapLine(y, dpr);
  ctx.beginPath();
  ctx.moveTo(0, line);
  ctx.lineTo(layout.plot.width, line);
  ctx.strokeStyle = livePriceColor(env, data);
  ctx.lineWidth = lineWidth(dpr);
  ctx.setLineDash(DASH);
  ctx.stroke();
  ctx.setLineDash(NO_DASH);
}

/** The price pill on the axis (clamped to the plot when the price is off screen) and the countdown to the bar close under it. */
function drawPriceLabels(ctx: CanvasRenderingContext2D, env: Env, frame: FrameInput, data: SeriesColumns): void {
  const { theme, fonts, layout } = env;
  const { plot, priceAxis } = layout;
  const n = data.length;
  const pillHeight = Math.round(theme.fontSize + 8);
  const y = priceToY(frame.state.price, data.close[n - 1]!);
  const top = Math.max(0, Math.round(Math.min(Math.max(y - pillHeight / 2, 0), plot.height - pillHeight)));
  const countdownTop = top + 2 * pillHeight <= plot.height ? top + pillHeight : Math.max(0, top - pillHeight);
  const bucketEnd = data.time[n - 1]! + frame.series.interval;
  const x = layout.width - AXIS_PADDING;
  const maxWidth = Math.max(1, priceAxis.width - 2 * AXIS_PADDING);

  ctx.beginPath();
  ctx.rect(priceAxis.x, top, priceAxis.width, pillHeight);
  ctx.rect(priceAxis.x, countdownTop, priceAxis.width, pillHeight);
  ctx.fillStyle = livePriceColor(env, data);
  ctx.fill();
  ctx.fillStyle = theme.priceLabelText;
  ctx.font = fonts.monoBold;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(formatPrice(data.close[n - 1]!, env.axisDecimals), x, top + pillHeight / 2, maxWidth);
  ctx.fillText(formatCountdown(bucketEnd * 1000 - frame.nowMs), x, countdownTop + pillHeight / 2, maxWidth);
}
