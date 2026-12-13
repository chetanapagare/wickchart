import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { TwelveDataSource, type SocketLike } from '../../../server/feed/twelvedata';
import type { FeedTick, UpstreamStatus } from '../../../server/feed/types';
import type { Logger } from '../../../server/util/logger';
import { FakeClock } from './fake-clock';

const KEY = 'ef'.repeat(16); // fake key, built at runtime

class FakeSocket extends EventEmitter implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  terminated = false;
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.drop();
  }
  terminate(): void {
    this.terminated = true;
    this.drop();
  }
  open(): void {
    this.readyState = 1;
    this.emit('open');
  }
  drop(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close', 1006, Buffer.alloc(0));
  }
  receive(payload: unknown): void {
    this.emit('message', Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)), false);
  }
  actions(action: string): string[] {
    return this.sent.filter((s) => (JSON.parse(s) as { action: string }).action === action);
  }
}

function setup(options: { random?: () => number; eventBudget?: { capacity: number; refillPerSec: number } } = {}) {
  const clock = new FakeClock();
  const sockets: FakeSocket[] = [];
  const logs: string[] = [];
  const log: Logger = {
    debug: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
    info: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
    warn: (m, meta) => logs.push(`WARN ${m} ${JSON.stringify(meta ?? {})}`),
    error: (m, meta) => logs.push(`ERROR ${m} ${JSON.stringify(meta ?? {})}`),
  };
  const source = new TwelveDataSource({
    url: `wss://example.invalid/v1/quotes/price?apikey=${KEY}`,
    key: KEY,
    clock,
    log,
    random: options.random ?? (() => 1),
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    eventBudget: options.eventBudget,
  });
  const ticks: FeedTick[] = [];
  const statuses: UpstreamStatus[] = [];
  source.on('tick', (t) => ticks.push(t));
  source.on('status', (s) => statuses.push(s));
  return { clock, sockets, logs, source, ticks, statuses };
}

describe('TwelveDataSource: subscriptions', () => {
  it('batches everything requested within 250 ms into ONE subscribe message', () => {
    const { clock, sockets, source } = setup();
    source.start();
    sockets[0]!.open();
    source.subscribe(['BTC/USD', 'ETH/USD']);
    clock.advance(100);
    source.subscribe(['EUR/USD']);
    clock.advance(149);
    expect(sockets[0]!.actions('subscribe')).toHaveLength(0);
    clock.advance(1);
    expect(sockets[0]!.actions('subscribe')).toEqual(['{"action":"subscribe","params":{"symbols":"BTC/USD,ETH/USD,EUR/USD"}}']);
  });

  it('batches unsubscribes the same way, and a never-sent subscribe is simply cancelled', () => {
    const { clock, sockets, source } = setup();
    source.start();
    sockets[0]!.open();
    source.subscribe(['A', 'B']);
    clock.advance(250);
    source.subscribe(['C']);
    source.unsubscribe(['C', 'A']); // C was still pending: cancel. A was sent: unsubscribe.
    clock.advance(250);
    expect(sockets[0]!.actions('subscribe')).toHaveLength(1);
    expect(sockets[0]!.actions('unsubscribe')).toEqual(['{"action":"unsubscribe","params":{"symbols":"A"}}']);
  });

  it('sends a heartbeat every 10 seconds', () => {
    const { clock, sockets, source } = setup();
    source.start();
    sockets[0]!.open();
    clock.advance(30_000);
    expect(sockets[0]!.actions('heartbeat')).toHaveLength(3);
  });
});

describe('TwelveDataSource: parsing', () => {
  it('turns price events into ticks (timestamp seconds to ms) and accepts numeric strings', () => {
    const { sockets, source, ticks } = setup();
    source.start();
    sockets[0]!.open();
    sockets[0]!.receive({ event: 'price', symbol: 'BTC/USD', timestamp: 1797152820, price: 48276.95, exchange: 'Binance' });
    sockets[0]!.receive({ event: 'price', symbol: 'eur/usd', timestamp: '1797152820', price: '1.0851' });
    expect(ticks).toEqual([
      { symbol: 'BTC/USD', timeMs: 1797152820_000, price: 48276.95 },
      { symbol: 'EUR/USD', timeMs: 1797152820_000, price: 1.0851 },
    ]);
  });

  it('ignores unknown events and never crashes on malformed input', () => {
    const { sockets, source, ticks } = setup();
    source.start();
    sockets[0]!.open();
    const bad: unknown[] = [
      { event: 'subscribe-status', status: 'ok', success: [], fails: null },
      { event: 'heartbeat', status: 'ok' },
      '{not json',
      'null',
      '[]',
      '42',
      { event: 'price' },
      { event: 'price', symbol: 'BTC/USD', timestamp: 1, price: 'abc' },
      { event: 'price', symbol: 'BTC/USD', timestamp: 1, price: -5 },
      { event: 'price', symbol: 'BTC/USD', timestamp: 'x', price: 5 },
      { event: 'price', symbol: 'BTC/USD', timestamp: 0, price: 5 },
      { event: 'price', symbol: '<script>', timestamp: 1, price: 5 },
      { event: 'price', symbol: 5, timestamp: 1, price: 5 },
      { event: 'price', symbol: 'BTC/USD', timestamp: 1, price: null },
    ];
    for (const message of bad) sockets[0]!.receive(message);
    expect(ticks).toEqual([]);
  });

  it('treats a timestamp that is already in milliseconds as milliseconds', () => {
    const { sockets, source, ticks } = setup();
    source.start();
    sockets[0]!.open();
    sockets[0]!.receive({ event: 'price', symbol: 'AAPL', timestamp: 1797152820123, price: 190 });
    expect(ticks[0]?.timeMs).toBe(1797152820123);
  });
});

describe('TwelveDataSource: reconnect', () => {
  it('goes live on open, reconnecting on drop, then resubscribes EVERYTHING in one message', () => {
    const { clock, sockets, source, statuses } = setup();
    source.start();
    sockets[0]!.open();
    source.subscribe(['A', 'B', 'C']);
    clock.advance(250);
    source.unsubscribe(['B']);
    clock.advance(250);
    sockets[0]!.drop();
    expect(statuses).toEqual(['live', 'reconnecting']);
    clock.advance(1000); // random()=1 -> the full first delay
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    clock.advance(250);
    expect(statuses).toEqual(['live', 'reconnecting', 'live']);
    expect(sockets[1]!.actions('subscribe')).toEqual(['{"action":"subscribe","params":{"symbols":"A,C"}}']);
  });

  it('backs off exponentially with jitter, capped at 30 s', () => {
    const delays: number[] = [];
    const { clock, sockets, source } = setup({ random: () => 1 });
    source.start();
    for (let i = 0; i < 8; i++) {
      const count = sockets.length;
      sockets[count - 1]!.drop();
      let waited = 0;
      while (sockets.length === count) {
        clock.advance(100);
        waited += 100;
        if (waited > 40_000) throw new Error('never reconnected');
      }
      delays.push(waited);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it('jitter keeps the delay within [half, full] of the step', () => {
    for (const [random, expected] of [[0, 500], [0.5, 750]] as const) {
      const { clock, sockets, source } = setup({ random: () => random });
      source.start();
      sockets[0]!.drop();
      clock.advance(expected - 1);
      expect(sockets).toHaveLength(1);
      clock.advance(1);
      expect(sockets).toHaveLength(2);
    }
  });

  it('reconnects when nothing at all (not even heartbeat acks) arrives for 35 s', () => {
    const { clock, sockets, source } = setup();
    source.start();
    sockets[0]!.open();
    clock.advance(30_000);
    sockets[0]!.receive({ event: 'heartbeat', status: 'ok' });
    clock.advance(34_000);
    expect(sockets[0]!.terminated).toBe(false);
    clock.advance(6_000); // the next heartbeat tick (every 10 s) notices the silence
    expect(sockets[0]!.terminated).toBe(true);
  });

  it('stop() reports down, does not reconnect and leaves no timers behind', () => {
    const { clock, sockets, source, statuses } = setup();
    source.start();
    sockets[0]!.open();
    source.subscribe(['A']);
    source.stop();
    expect(statuses.at(-1)).toBe('down');
    clock.advance(120_000);
    expect(sockets).toHaveLength(1);
    expect(clock.pending).toBe(0);
  });
});

describe('TwelveDataSource: protecting the 100 events/min limit', () => {
  it('defers (never drops) subscribe messages when the budget is empty, and warns', () => {
    const { clock, sockets, source, logs } = setup({ eventBudget: { capacity: 3, refillPerSec: 0.1 } });
    source.start();
    sockets[0]!.open();
    for (let i = 0; i < 6; i++) {
      source.subscribe([`S${i}`]);
      clock.advance(250);
    }
    expect(sockets[0]!.actions('subscribe').length).toBeLessThanOrEqual(3);
    expect(logs.some((l) => l.startsWith('WARN'))).toBe(true);
    clock.advance(30_000);
    const all = sockets[0]!.actions('subscribe').flatMap((m) => (JSON.parse(m) as { params: { symbols: string } }).params.symbols.split(','));
    expect(new Set(all)).toEqual(new Set(['S0', 'S1', 'S2', 'S3', 'S4', 'S5']));
  });
});

describe('TwelveDataSource: secrets', () => {
  it('never writes the key to the log, even when the socket errors with the URL in the message', () => {
    const { sockets, source, logs } = setup();
    source.start();
    sockets[0]!.emit('error', new Error(`connect failed wss://example.invalid/v1/quotes/price?apikey=${KEY}`));
    sockets[0]!.drop();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain(KEY);
  });
});
