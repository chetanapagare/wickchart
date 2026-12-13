import { describe, expect, it } from 'vitest';
import { validateBar, validateTick } from '../../../src/core/data/validation';

const goodTick = { symbol: 'BTC/USD', time: 1_700_006_400_000, price: 100 };
const goodBar = { time: 1_700_006_400, open: 10, high: 12, low: 9, close: 11 };

describe('validateTick', () => {
  it('accepts a minimal tick and one with seq and rt', () => {
    expect(validateTick(goodTick)).toEqual({ ok: true });
    expect(validateTick({ ...goodTick, seq: 0, rt: 1_700_006_400_100 })).toEqual({ ok: true });
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['a string', 'tick'],
    ['an empty object', {}],
    ['a missing symbol', { time: 1, price: 1 }],
    ['an empty symbol', { ...goodTick, symbol: '' }],
    ['a non-string symbol', { ...goodTick, symbol: 7 }],
    ['a NaN time', { ...goodTick, time: Number.NaN }],
    ['an infinite time', { ...goodTick, time: Number.POSITIVE_INFINITY }],
    ['a negative time', { ...goodTick, time: -1 }],
    ['a string time', { ...goodTick, time: '1700006400000' }],
    ['a NaN price', { ...goodTick, price: Number.NaN }],
    ['an infinite price', { ...goodTick, price: Number.POSITIVE_INFINITY }],
    ['a zero price', { ...goodTick, price: 0 }],
    ['a negative price', { ...goodTick, price: -5 }],
    ['a string price', { ...goodTick, price: '100' }],
    ['a negative seq', { ...goodTick, seq: -1 }],
    ['a fractional seq', { ...goodTick, seq: 1.5 }],
    ['a NaN seq', { ...goodTick, seq: Number.NaN }],
    ['a NaN rt', { ...goodTick, rt: Number.NaN }],
  ])('rejects %s with a reason', (_name, input) => {
    const result = validateTick(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason.length).toBeGreaterThan(0);
  });
});

describe('validateBar', () => {
  it('accepts a consistent bar, with or without volume', () => {
    expect(validateBar(goodBar)).toEqual({ ok: true });
    expect(validateBar({ ...goodBar, volume: 0 })).toEqual({ ok: true });
    expect(validateBar({ ...goodBar, open: 10, high: 10, low: 10, close: 10 })).toEqual({ ok: true });
  });

  it.each([
    ['null', null],
    ['a NaN field', { ...goodBar, close: Number.NaN }],
    ['an infinite field', { ...goodBar, high: Number.POSITIVE_INFINITY }],
    ['a zero price', { ...goodBar, low: 0 }],
    ['a negative price', { ...goodBar, open: -1 }],
    ['high below low', { ...goodBar, high: 8, low: 9, open: 8.5, close: 8.5 }],
    ['high below open', { ...goodBar, open: 13 }],
    ['high below close', { ...goodBar, close: 13 }],
    ['low above open', { ...goodBar, open: 8 }],
    ['low above close', { ...goodBar, close: 8 }],
    ['a negative volume', { ...goodBar, volume: -1 }],
    ['a NaN volume', { ...goodBar, volume: Number.NaN }],
    ['a negative time', { ...goodBar, time: -60 }],
    ['a string field', { ...goodBar, open: '10' }],
  ])('rejects %s with a reason', (_name, input) => {
    const result = validateBar(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason.length).toBeGreaterThan(0);
  });
});
