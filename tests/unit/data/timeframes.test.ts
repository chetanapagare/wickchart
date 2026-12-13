import { describe, expect, it } from 'vitest';
import { TIMEFRAME_SECONDS, bucketStart, isTimeframe } from '../../../src/core/data/timeframes';

const DAY = 1_700_006_400; // 2023-11-15T00:00:00Z

describe('timeframes', () => {
  it('has interval lengths in seconds for every timeframe', () => {
    expect(TIMEFRAME_SECONDS).toEqual({ '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '1d': 86400 });
  });

  it('uses a test base that is UTC-midnight aligned', () => {
    expect(DAY % 86400).toBe(0);
  });

  it('aligns a time to the start of its UTC bucket, boundaries included', () => {
    expect(bucketStart(DAY + 59, '1m')).toBe(DAY);
    expect(bucketStart(DAY + 60, '1m')).toBe(DAY + 60);
    expect(bucketStart(DAY + 299, '5m')).toBe(DAY);
    expect(bucketStart(DAY + 300, '5m')).toBe(DAY + 300);
    expect(bucketStart(DAY + 899, '15m')).toBe(DAY);
    expect(bucketStart(DAY + 900, '15m')).toBe(DAY + 900);
    expect(bucketStart(DAY + 3599, '1h')).toBe(DAY);
    expect(bucketStart(DAY + 3600, '1h')).toBe(DAY + 3600);
    expect(bucketStart(DAY + 86399, '1d')).toBe(DAY);
    expect(bucketStart(DAY + 86400, '1d')).toBe(DAY + 86400);
  });

  it('leaves aligned times unchanged and floors fractional seconds', () => {
    expect(bucketStart(DAY, '1m')).toBe(DAY);
    expect(bucketStart(DAY + 59.999, '1m')).toBe(DAY);
    expect(bucketStart(DAY + 60.001, '1m')).toBe(DAY + 60);
  });

  it('recognises exactly the five timeframes', () => {
    for (const tf of ['1m', '5m', '15m', '1h', '1d']) expect(isTimeframe(tf)).toBe(true);
    for (const bad of ['1s', '2m', '1D', '', 'week', 5, null, undefined, {}]) expect(isTimeframe(bad)).toBe(false);
  });
});
