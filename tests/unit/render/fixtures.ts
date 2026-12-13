// Shared builders for the renderer tests. Not a test file: vitest only runs *.test.ts.

import { SeriesStore } from '../../../src/core/data/series-store';
import { createChartState, refitPrice } from '../../../src/core/state/chart-state';
import type { ChartState } from '../../../src/core/state/chart-state';
import type { Bar, Timeframe } from '../../../src/core/types';
import { createRenderer } from '../../../src/render/renderer';
import type { FrameInput, Renderer, RendererOptions } from '../../../src/render/renderer';
import { createMockContext } from '../../helpers/mock-canvas';
import type { MockContext } from '../../helpers/mock-canvas';

/** 2026-12-13 00:00:00 UTC, aligned to every timeframe. */
export const T0 = 1_797_120_000;

export const INTERVAL: Record<Timeframe, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '1d': 86_400 };

/** `count` contiguous bars with a smooth deterministic price path around 100. */
export function makeBars(count: number, tf: Timeframe = '1m', volume = false, start = T0): Bar[] {
  return Array.from({ length: count }, (_, i) => {
    const open = 100 + 10 * Math.sin(i / 9);
    const close = 100 + 10 * Math.sin((i + 1) / 9);
    const bar: Bar = { time: start + i * INTERVAL[tf], open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close };
    if (volume) bar.volume = 1000 + (i % 7) * 100;
    return bar;
  });
}

export function makeSeries(bars: Bar[], tf: Timeframe = '1m'): SeriesStore {
  const store = new SeriesStore(tf);
  store.setHistory(bars);
  return store;
}

export interface Rig {
  renderer: Renderer;
  background: MockContext;
  main: MockContext;
  overlay: MockContext;
}

export function makeRig(cssWidth = 800, cssHeight = 400, dpr = 1, options: RendererOptions = { timeZone: 'UTC', locale: 'en-US' }): Rig {
  const background = createMockContext();
  const main = createMockContext();
  const overlay = createMockContext();
  const renderer = createRenderer({ background, main, overlay }, options);
  renderer.resize(cssWidth, cssHeight, dpr);
  return { renderer, background, main, overlay };
}

/** A chart state sized to the renderer's plot, showing the newest bars at `barSpacing` CSS px per bar. */
export function viewOf(rig: Rig, series: SeriesStore, barSpacing = 8, rightIndex = series.length - 1 + 3): ChartState {
  const { plot } = rig.renderer.layout();
  const state = createChartState(plot.width, plot.height, series);
  return refitPrice({ ...state, time: { ...state.time, barSpacing, rightIndex } }, series);
}

export function frameOf(series: SeriesStore, state: ChartState, patch: Partial<FrameInput> = {}): FrameInput {
  return { state, series, timeframe: series.timeframe, nowMs: 0, connection: 'idle', bands: [], showIntegrityLegend: false, ...patch };
}

/** Every `fillText` string, in order. */
export function texts(ctx: MockContext): string[] {
  return ctx.named('fillText').map((c) => String(c.args[0]));
}

/** Fill, stroke and fillRect calls: the expensive ones. */
export function paintCalls(ctx: MockContext): number {
  return ctx.count('fill') + ctx.count('stroke') + ctx.count('fillRect') + ctx.count('strokeRect');
}

export function rects(ctx: MockContext): number[][] {
  return ctx.named('rect').map((c) => c.args as number[]);
}

/** Values assigned to one property, in order, for example `assigned(ctx, 'fillStyle')`. */
export function assigned(ctx: MockContext, property: string): unknown[] {
  return ctx.named(`set ${property}`).map((c) => c.args[0]);
}
