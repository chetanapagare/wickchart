import { describe, expect, it } from 'vitest';
import type { FeedTick, UpstreamStatus } from '../../../server/feed/types';
import { ReplaySource } from '../../../server/feed/replay';
import { FakeClock } from './fake-clock';

function run(seed: number, symbols: string[], seconds: number, priceHint?: (s: string) => number | undefined) {
  const clock = new FakeClock();
  const source = new ReplaySource({ clock, seed, priceHint });
  const ticks: FeedTick[] = [];
  const statuses: UpstreamStatus[] = [];
  source.on('tick', (t) => ticks.push(t));
  source.on('status', (s) => statuses.push(s));
  source.start();
  source.subscribe(symbols);
  clock.advance(seconds * 1000);
  return { clock, source, ticks, statuses };
}

describe('ReplaySource', () => {
  it('is deterministic for a given seed, and different for another seed', () => {
    const a = run(7, ['BTC/USD', 'AAPL'], 20).ticks;
    const b = run(7, ['BTC/USD', 'AAPL'], 20).ticks;
    const c = run(8, ['BTC/USD', 'AAPL'], 20).ticks;
    expect(a.length).toBe(40);
    expect(a).toEqual(b);
    expect(a.map((t) => t.price)).not.toEqual(c.map((t) => t.price));
  });

  it('gives each symbol the same walk regardless of what else is subscribed', () => {
    const solo = run(7, ['ETH/USD'], 10).ticks.map((t) => t.price);
    const both = run(7, ['BTC/USD', 'ETH/USD'], 10).ticks.filter((t) => t.symbol === 'ETH/USD').map((t) => t.price);
    expect(both).toEqual(solo);
  });

  it('emits about one tick per second per subscribed symbol', () => {
    const { ticks } = run(1, ['BTC/USD', 'EUR/USD'], 5);
    expect(ticks.filter((t) => t.symbol === 'BTC/USD')).toHaveLength(5);
    expect(ticks.filter((t) => t.symbol === 'EUR/USD')).toHaveLength(5);
  });

  it('starts from the history price hint, else the default table, else 100', () => {
    const hinted = run(1, ['BTC/USD'], 1, (s) => (s === 'BTC/USD' ? 60_000 : undefined)).ticks[0]!;
    expect(Math.abs(hinted.price / 60_000 - 1)).toBeLessThan(0.01);
    const table = run(1, ['BTC/USD', 'ETH/USD', 'EUR/USD', 'AAPL'], 1).ticks;
    const near = (symbol: string, expected: number) =>
      Math.abs(table.find((t) => t.symbol === symbol)!.price / expected - 1) < 0.01;
    expect([near('BTC/USD', 48_000), near('ETH/USD', 1_500), near('EUR/USD', 1.08), near('AAPL', 190)]).toEqual([true, true, true, true]);
    const unknown = run(1, ['ZZZZ'], 1).ticks[0]!;
    expect(Math.abs(unknown.price / 100 - 1)).toBeLessThan(0.01);
  });

  it('emits positive prices and minute-rounded timestamps, like the real feed', () => {
    const { ticks } = run(3, ['BTC/USD'], 120);
    expect(ticks.every((t) => t.price > 0 && Number.isFinite(t.price))).toBe(true);
    expect(ticks.every((t) => t.timeMs % 60_000 === 0)).toBe(true);
  });

  it('reports live on start and down on stop, and stops emitting', () => {
    const { clock, source, ticks, statuses } = run(1, ['BTC/USD'], 2);
    expect(statuses).toEqual(['live']);
    source.stop();
    expect(statuses).toEqual(['live', 'down']);
    const count = ticks.length;
    clock.advance(5000);
    expect(ticks.length).toBe(count);
    expect(clock.pending).toBe(0);
  });

  it('stops emitting for an unsubscribed symbol', () => {
    const { clock, source, ticks } = run(1, ['BTC/USD', 'ETH/USD'], 2);
    source.unsubscribe(['ETH/USD']);
    ticks.length = 0;
    clock.advance(3000);
    expect(new Set(ticks.map((t) => t.symbol))).toEqual(new Set(['BTC/USD']));
  });
});
