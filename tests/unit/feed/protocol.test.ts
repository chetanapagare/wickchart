import { describe, expect, it } from 'vitest';
import { ClockSync, backoffDelayMs } from '../../../src/feed/backoff';
import { parseServerMessage, subscribeMessage, unsubscribeMessage, resyncMessage, pingMessage } from '../../../src/feed/protocol';

describe('parseServerMessage', () => {
  it('parses every message type from a JSON string or an object', () => {
    expect(parseServerMessage('{"type":"hello","sid":"ab12","serverTime":1700000000000,"source":"live"}')).toEqual({
      type: 'hello',
      sid: 'ab12',
      serverTime: 1_700_000_000_000,
      source: 'live',
    });
    expect(parseServerMessage({ type: 'tick', s: 'BTC/USD', t: 1_700_000_000_000, p: 42_000.5, seq: 7, rt: 1_700_000_000_050 })).toEqual({
      type: 'tick',
      s: 'BTC/USD',
      t: 1_700_000_000_000,
      p: 42_000.5,
      seq: 7,
      rt: 1_700_000_000_050,
    });
    expect(parseServerMessage({ type: 'status', upstream: 'reconnecting', source: 'live' })).toEqual({
      type: 'status',
      upstream: 'reconnecting',
      source: 'live',
    });
    expect(parseServerMessage({ type: 'resync', symbol: 'ETH/USD', ticks: [{ t: 1, p: 2, seq: 3, rt: 4 }] })).toEqual({
      type: 'resync',
      symbol: 'ETH/USD',
      ticks: [{ t: 1, p: 2, seq: 3, rt: 4 }],
    });
    expect(parseServerMessage({ type: 'refetch', symbol: 'ETH/USD' })).toEqual({ type: 'refetch', symbol: 'ETH/USD' });
    expect(parseServerMessage({ type: 'pong', t0: 10, serverNow: 20 })).toEqual({ type: 'pong', t0: 10, serverNow: 20 });
    expect(parseServerMessage({ type: 'error', code: 'bad', message: 'nope' })).toEqual({ type: 'error', code: 'bad', message: 'nope' });
  });

  it.each([
    ['not JSON', '{oops'],
    ['an array', '[]'],
    ['null', 'null'],
    ['a number', 5],
    ['an unknown type', { type: 'launch' }],
    ['a tick without seq', { type: 'tick', s: 'X', t: 1, p: 1, rt: 1 }],
    ['a tick with a NaN price', { type: 'tick', s: 'X', t: 1, p: Number.NaN, seq: 1, rt: 1 }],
    ['a tick with a non-positive price', { type: 'tick', s: 'X', t: 1, p: 0, seq: 1, rt: 1 }],
    ['a tick with a fractional seq', { type: 'tick', s: 'X', t: 1, p: 1, seq: 1.5, rt: 1 }],
    ['a hello without sid', { type: 'hello', serverTime: 1, source: 'live' }],
    ['a status with an unknown upstream', { type: 'status', upstream: 'sideways', source: 'live' }],
    ['a resync with a bad tick', { type: 'resync', symbol: 'X', ticks: [{ t: 1, p: 'x', seq: 1, rt: 1 }] }],
    ['a pong without numbers', { type: 'pong', t0: 'a', serverNow: 1 }],
  ])('rejects %s', (_name, raw) => {
    expect(parseServerMessage(raw)).toBeNull();
  });
});

describe('client messages', () => {
  it('builds the JSON the proxy expects', () => {
    expect(JSON.parse(subscribeMessage(['A', 'B']))).toEqual({ type: 'subscribe', symbols: ['A', 'B'] });
    expect(JSON.parse(unsubscribeMessage(['A']))).toEqual({ type: 'unsubscribe', symbols: ['A'] });
    expect(JSON.parse(resyncMessage('A', 'sid1', 9))).toEqual({ type: 'resync', symbol: 'A', sid: 'sid1', sinceSeq: 9 });
    expect(JSON.parse(pingMessage(123))).toEqual({ type: 'ping', t0: 123 });
  });
});

describe('backoffDelayMs', () => {
  it('grows exponentially with full jitter and stops at the cap', () => {
    expect(backoffDelayMs(0, 1000, 15_000, () => 1)).toBe(1000);
    expect(backoffDelayMs(1, 1000, 15_000, () => 1)).toBe(2000);
    expect(backoffDelayMs(3, 1000, 15_000, () => 1)).toBe(8000);
    expect(backoffDelayMs(10, 1000, 15_000, () => 1)).toBe(15_000);
    expect(backoffDelayMs(3, 1000, 15_000, () => 0.5)).toBe(4000);
    expect(backoffDelayMs(3, 1000, 15_000, () => 0)).toBe(0);
  });

  it('never returns a negative, non-finite or over-cap delay', () => {
    for (const attempt of [-5, 0, 1, 50, 1000, Number.NaN]) {
      const delay = backoffDelayMs(attempt, 1000, 15_000, () => 0.99);
      expect(Number.isFinite(delay)).toBe(true);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(15_000);
    }
  });
});

describe('ClockSync', () => {
  it('estimates the server clock offset from the sample with the lowest round trip', () => {
    const sync = new ClockSync();
    expect(sync.offsetMs).toBe(0);
    // client sent at 1000, got the reply at 1400, server clock read 5700 => rtt 400, offset 5700 - 1200 = 4500
    sync.addSample(1000, 1400, 5700);
    expect(sync.offsetMs).toBe(4500);
    expect(sync.rttMs).toBe(400);
    // a better sample (rtt 40): sent 2000, back 2040, server 6520 => offset 6520 - 2020 = 4500
    sync.addSample(2000, 2040, 6500 + 20);
    expect(sync.rttMs).toBe(40);
    // a worse sample does not displace it
    sync.addSample(3000, 3900, 9999);
    expect(sync.rttMs).toBe(40);
    expect(sync.offsetMs).toBe(4500);
  });

  it('ignores impossible samples', () => {
    const sync = new ClockSync();
    sync.addSample(2000, 1000, 5000);
    sync.addSample(Number.NaN, 1, 1);
    expect(sync.offsetMs).toBe(0);
    expect(sync.rttMs).toBeNull();
  });

  it('forgets old samples so a drifting clock is followed', () => {
    const sync = new ClockSync(3);
    sync.addSample(0, 10, 1005); // rtt 10, offset 1000
    for (let i = 1; i <= 3; i++) sync.addSample(i * 100, i * 100 + 50, i * 100 + 25 + 2000); // rtt 50, offset 2000
    expect(sync.offsetMs).toBe(2000);
  });
});
