import type { Timeframe } from '../types';

/** Length of one bar in seconds. Buckets are aligned to UTC. */
export const TIMEFRAME_SECONDS: Readonly<Record<Timeframe, number>> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '1d': 86400,
};

/** True for exactly the five supported timeframes. */
export function isTimeframe(value: unknown): value is Timeframe {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(TIMEFRAME_SECONDS, value);
}

/** Start of the bucket that contains `timeSec` (epoch seconds, may be fractional). */
export function bucketStart(timeSec: number, timeframe: Timeframe): number {
  const interval = TIMEFRAME_SECONDS[timeframe];
  return Math.floor(timeSec / interval) * interval;
}
