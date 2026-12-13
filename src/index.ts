// Public entry of the library. The chart API (createChart, createChartCore) lands in M2.
export type { Bar, Tick, Timeframe } from './core/types';

/** Library version. A unit test keeps it equal to package.json. */
export const version = '0.1.0';
