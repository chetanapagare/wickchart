import { describe, expect, it } from 'vitest';
import { generateHistory, HISTORY_START_SEC } from '../../../server/history-replay';
import { INTERVAL_SECONDS, INTERVALS } from '../../../server/history-normalize';

const NOW = Date.UTC(2026, 11, 13, 9, 5, 30) / 1000;

describe('generateHistory (replay mode)', () => {
  it('is deterministic', () => {
    const args = { symbol: 'BTC/USD', interval: '1m', limit: 50, nowSec: NOW } as const;
    expect(generateHistory(args)).toEqual(generateHistory(args));
    expect(generateHistory({ ...args, symbol: 'ETH/USD' }).c).not.toEqual(generateHistory(args).c);
  });

  it.each(INTERVALS)('aligns every bar to its %s bucket, oldest first, ending in the current bucket', (interval) => {
    const step = INTERVAL_SECONDS[interval];
    const cols = generateHistory({ symbol: 'BTC/USD', interval, limit: 40, nowSec: NOW });
    expect(cols.t).toHaveLength(40);
    expect(cols.t.every((t) => t % step === 0)).toBe(true);
    expect(cols.t.every((t, i) => i === 0 || t - cols.t[i - 1]! === step)).toBe(true);
    expect(cols.t.at(-1)).toBe(Math.floor(NOW / step) * step);
  });

  it('produces valid candles: low <= open,close <= high, all positive', () => {
    for (const interval of INTERVALS) {
      const { o, h, l, c } = generateHistory({ symbol: 'EUR/USD', interval, limit: 300, nowSec: NOW });
      for (let i = 0; i < o.length; i++) {
        expect(l[i]!).toBeLessThanOrEqual(Math.min(o[i]!, c[i]!));
        expect(h[i]!).toBeGreaterThanOrEqual(Math.max(o[i]!, c[i]!));
        expect(l[i]!).toBeGreaterThan(0);
      }
    }
  });

  it('stays near the default price of the symbol', () => {
    const { c } = generateHistory({ symbol: 'BTC/USD', interval: '1h', limit: 500, nowSec: NOW });
    expect(Math.min(...c)).toBeGreaterThan(48_000 * 0.6);
    expect(Math.max(...c)).toBeLessThan(48_000 * 1.6);
  });

  it('returns bars strictly before `end`, and pages join up exactly with one big request', () => {
    const big = generateHistory({ symbol: 'ETH/USD', interval: '5m', limit: 200, nowSec: NOW });
    const pageEnd = big.t[100]!;
    const older = generateHistory({ symbol: 'ETH/USD', interval: '5m', limit: 100, end: pageEnd, nowSec: NOW + 7200 });
    expect(older.t.at(-1)).toBe(big.t[99]);
    expect(older.t).toEqual(big.t.slice(0, 100));
    expect(older.c).toEqual(big.c.slice(0, 100));
    expect(older.o).toEqual(big.o.slice(0, 100));
  });

  it('adds volume only for symbols without a slash (stocks)', () => {
    expect(generateHistory({ symbol: 'BTC/USD', interval: '1m', limit: 5, nowSec: NOW }).v).toBeUndefined();
    const stock = generateHistory({ symbol: 'AAPL', interval: '1m', limit: 5, nowSec: NOW });
    expect(stock.v).toHaveLength(5);
    expect(stock.v!.every((v) => Number.isInteger(v) && v > 0)).toBe(true);
  });

  it('runs out of history at HISTORY_START_SEC (so `more` can become false)', () => {
    const cols = generateHistory({ symbol: 'BTC/USD', interval: '1d', limit: 10, end: HISTORY_START_SEC + 3 * 86_400, nowSec: NOW });
    expect(cols.t).toHaveLength(3);
    expect(cols.t[0]).toBe(HISTORY_START_SEC);
  });

  it('never creates bars from the future', () => {
    const cols = generateHistory({ symbol: 'BTC/USD', interval: '1m', limit: 10, end: NOW + 86_400, nowSec: NOW });
    expect(cols.t.at(-1)).toBe(Math.floor(NOW / 60) * 60);
  });
});
