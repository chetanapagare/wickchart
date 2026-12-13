// Public entry of the library: the browser chart (createChart), the headless core, and the integrity bookkeeping.
export type { Bar, Tick, Timeframe } from './core/types';
export { createChart } from './api/create-chart';
export type { Chart, ChartOptionUpdate, ChartOptions, ChartStats, ConnectionStatus, IntegrityBand, LatencyStats } from './api/create-chart';
export { createChartCore, ChartCore } from './core/chart-core';
export { IntegrityTracker } from './core/integrity';
export type { FeedHealth, IntegrityBandRange, IntegrityOptions } from './core/integrity';
export { DARK_THEME, LIGHT_THEME, mergeTheme } from './render';
export type { Theme } from './render';
export type {
  ChartCoreEvents,
  ChartCoreOptions,
  CoreStats,
  CrosshairInfo,
  ErrorCode,
  GapInfo,
  HistoryRequest,
  PushResult,
} from './core/chart-core';
export type { HistoryResult, TickResult } from './core/data/series-store';
export type { GestureAction, InputEvent } from './core/input/types';

/** Library version. A unit test keeps it equal to package.json. */
export const version = '0.1.0';
