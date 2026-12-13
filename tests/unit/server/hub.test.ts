import { describe, expect, it } from 'vitest';
import { Hub, TickRing, type HubOptions } from '../../../server/hub';
import { FakeClock } from './fake-clock';
import { FakeFeed, TestClient } from './fakes';

function setup(options: Partial<HubOptions> = {}) {
  const clock = new FakeClock();
  const feed = new FakeFeed();
  const hub = new Hub(feed, { clock, sid: 'testsid', ...options });
  hub.start();
  const connect = () => {
    const client = new TestClient();
    hub.addClient(client);
    return client;
  };
  return { clock, feed, hub, connect };
}

describe('Hub: ref-counted subscriptions', () => {
  it('subscribes upstream once for many clients, and unsubscribes only after the grace period', () => {
    const { clock, feed, hub, connect } = setup();
    const a = connect();
    const b = connect();
    expect(hub.subscribe(a, ['BTC/USD'])).toEqual([]);
    expect(hub.subscribe(b, ['btc/usd'])).toEqual([]); // normalised to the same symbol
    expect(feed.subscribeCalls).toEqual([['BTC/USD']]);

    hub.unsubscribe(a, ['BTC/USD']);
    clock.advance(60_000);
    expect(feed.unsubscribeCalls).toEqual([]); // b still holds it

    hub.unsubscribe(b, ['BTC/USD']);
    clock.advance(29_999);
    expect(feed.unsubscribeCalls).toEqual([]);
    clock.advance(1);
    expect(feed.unsubscribeCalls).toEqual([['BTC/USD']]);
  });

  it('a resubscribe inside the grace period cancels the upstream unsubscribe', () => {
    const { clock, feed, hub, connect } = setup();
    const a = connect();
    hub.subscribe(a, ['ETH/USD']);
    hub.unsubscribe(a, ['ETH/USD']);
    clock.advance(10_000);
    hub.subscribe(a, ['ETH/USD']);
    clock.advance(120_000);
    expect(feed.unsubscribeCalls).toEqual([]);
    expect(feed.subscribeCalls).toEqual([['ETH/USD']]);
  });

  it('a disconnect releases that client subscriptions', () => {
    const { clock, feed, hub, connect } = setup({ graceMs: 1000 });
    const a = connect();
    hub.subscribe(a, ['AAPL', 'EUR/USD']);
    hub.removeClient(a);
    clock.advance(1000);
    expect(feed.unsubscribeCalls.flat().sort()).toEqual(['AAPL', 'EUR/USD']);
  });

  it('batches new symbols from one message into one upstream call', () => {
    const { feed, hub, connect } = setup();
    hub.subscribe(connect(), ['A', 'B', 'C']);
    expect(feed.subscribeCalls).toEqual([['A', 'B', 'C']]);
  });
});

describe('Hub: limits and validation', () => {
  it('caps subscriptions per connection', () => {
    const { feed, hub, connect } = setup({ maxSubscriptionsPerClient: 2 });
    const a = connect();
    expect(hub.subscribe(a, ['A', 'B', 'C'])).toEqual([{ symbol: 'C', reason: 'client_limit' }]);
    expect(feed.subscribeCalls.flat()).toEqual(['A', 'B']);
  });

  it('caps distinct upstream symbols, counting symbols in their grace period, but still shares existing ones', () => {
    const { clock, hub, connect } = setup({ maxUpstreamSymbols: 2 });
    const a = connect();
    const b = connect();
    hub.subscribe(a, ['A', 'B']);
    expect(hub.subscribe(b, ['C'])).toEqual([{ symbol: 'C', reason: 'upstream_limit' }]);
    expect(hub.subscribe(b, ['A'])).toEqual([]); // sharing is free
    hub.unsubscribe(a, ['B']);
    expect(hub.subscribe(b, ['C'])).toEqual([{ symbol: 'C', reason: 'upstream_limit' }]); // B is still in its grace period
    clock.advance(30_000);
    expect(hub.subscribe(b, ['C'])).toEqual([]);
  });

  it('rejects invalid symbols and symbols outside the allowlist', () => {
    const { feed, hub, connect } = setup({ allowlist: new Set(['BTC/USD']) });
    const a = connect();
    const rejected = hub.subscribe(a, ['BTC/USD', 'ETH/USD', '../etc', '']);
    expect(rejected.map((r) => r.reason)).toEqual(['symbol_not_allowed', 'invalid_symbol', 'invalid_symbol']);
    expect(feed.subscribeCalls.flat()).toEqual(['BTC/USD']);
  });

  it('defaults to 50 upstream symbols and 20 per connection', () => {
    const { hub, connect } = setup();
    const clients = [connect(), connect(), connect()];
    const names = Array.from({ length: 60 }, (_, i) => `S${i}`);
    expect(hub.subscribe(clients[0]!, names.slice(0, 25)).map((r) => r.reason)).toEqual(Array(5).fill('client_limit'));
    expect(hub.subscribe(clients[1]!, names.slice(25, 45))).toEqual([]);
    expect(hub.subscribe(clients[2]!, names.slice(45, 60)).map((r) => r.reason)).toEqual(Array(5).fill('upstream_limit')); // 40 + 15 > 50
  });
});

describe('Hub: ticks', () => {
  it('numbers every tick with one strictly increasing seq starting at 1, and stamps rt', () => {
    const { clock, feed, hub, connect } = setup();
    const a = connect();
    hub.subscribe(a, ['BTC/USD', 'ETH/USD']);
    clock.advance(5000);
    feed.tick('BTC/USD', 100, 111_000);
    clock.advance(1);
    feed.tick('ETH/USD', 200, 222_000);
    feed.tick('BTC/USD', 101, 111_000);
    expect(a.ticks).toEqual([
      { type: 'tick', s: 'BTC/USD', t: 111_000, p: 100, seq: 1, rt: 5000 },
      { type: 'tick', s: 'ETH/USD', t: 222_000, p: 200, seq: 2, rt: 5001 },
      { type: 'tick', s: 'BTC/USD', t: 111_000, p: 101, seq: 3, rt: 5001 },
    ]);
  });

  it('delivers a tick only to clients subscribed to its symbol, and ignores unsubscribed symbols', () => {
    const { feed, hub, connect } = setup();
    const a = connect();
    const b = connect();
    hub.subscribe(a, ['BTC/USD']);
    hub.subscribe(b, ['ETH/USD']);
    feed.tick('BTC/USD', 1);
    feed.tick('XRP/USD', 1);
    expect(a.ticks).toHaveLength(1);
    expect(b.ticks).toHaveLength(0);
  });

  it('keeps buffering during the grace period (so a quick return can resync)', () => {
    const { clock, feed, hub, connect } = setup();
    const a = connect();
    hub.subscribe(a, ['BTC/USD']);
    hub.unsubscribe(a, ['BTC/USD']);
    clock.advance(5000);
    feed.tick('BTC/USD', 5);
    expect(hub.resync('BTC/USD', 'testsid', 0)).toMatchObject({ type: 'resync', ticks: [{ seq: 1 }] });
  });

  it('broadcasts upstream status changes with the source, and exposes the current one', () => {
    const { feed, hub, connect } = setup();
    const a = connect();
    const b = connect();
    expect(hub.upstream).toBe('down');
    feed.setStatus('reconnecting');
    feed.setStatus('live');
    expect(a.messages).toEqual([
      { type: 'status', upstream: 'reconnecting', source: 'live' },
      { type: 'status', upstream: 'live', source: 'live' },
    ]);
    expect(b.messages).toHaveLength(2);
    expect(hub.upstream).toBe('live');
  });

  it('reports the replay source in hello and status', () => {
    const feed = new FakeFeed();
    feed.source = 'replay';
    const hub = new Hub(feed, { clock: new FakeClock(), sid: 'r1' });
    hub.start();
    expect(hub.hello()).toMatchObject({ type: 'hello', sid: 'r1', source: 'replay' });
    expect(hub.statusMessage()).toEqual({ type: 'status', upstream: 'down', source: 'replay' });
  });

  it('generates a random sid per hub when none is given', () => {
    const clock = new FakeClock();
    const a = new Hub(new FakeFeed(), { clock });
    const b = new Hub(new FakeFeed(), { clock });
    expect(a.sid).toMatch(/^[0-9a-f]{16}$/);
    expect(a.sid).not.toBe(b.sid);
  });

  it('start() starts the feed and stop() stops it and cancels grace timers', () => {
    const { clock, feed, hub, connect } = setup();
    expect(feed.started).toBe(true);
    const a = connect();
    hub.subscribe(a, ['A']);
    hub.unsubscribe(a, ['A']);
    hub.stop();
    expect(feed.stopped).toBe(true);
    expect(clock.pending).toBe(0);
  });
});

describe('Hub: resync', () => {
  function withTicks() {
    const ctx = setup({ ringMaxTicks: 4 });
    const a = ctx.connect();
    ctx.hub.subscribe(a, ['BTC/USD', 'ETH/USD']);
    return { ...ctx, a };
  }

  it('answers from the ring buffer when sinceSeq is still covered', () => {
    const { feed, hub } = withTicks();
    feed.tick('BTC/USD', 10); // seq 1
    feed.tick('ETH/USD', 20); // seq 2
    feed.tick('BTC/USD', 11); // seq 3
    feed.tick('BTC/USD', 12); // seq 4
    expect(hub.resync('BTC/USD', 'testsid', 1)).toEqual({
      type: 'resync',
      symbol: 'BTC/USD',
      ticks: [
        { t: 1_700_000_000_000, p: 11, seq: 3, rt: 0 },
        { t: 1_700_000_000_000, p: 12, seq: 4, rt: 0 },
      ],
    });
    expect(hub.resync('BTC/USD', 'testsid', 4)).toEqual({ type: 'resync', symbol: 'BTC/USD', ticks: [] });
  });

  it('answers refetch when sinceSeq has left the buffer', () => {
    const { feed, hub } = withTicks();
    for (let i = 0; i < 6; i++) feed.tick('BTC/USD', 10 + i); // seq 1..6, the ring keeps 3..6
    expect(hub.resync('BTC/USD', 'testsid', 1)).toEqual({ type: 'refetch', symbol: 'BTC/USD' });
    expect(hub.resync('BTC/USD', 'testsid', 2)).toMatchObject({ type: 'resync' }); // seq 2 was evicted, 3..6 are all newer
    expect(hub.resync('BTC/USD', 'testsid', 3)).toMatchObject({ type: 'resync' });
  });

  it('answers refetch for a different sid (proxy restarted), a future sinceSeq, an unknown or invalid symbol', () => {
    const { feed, hub } = withTicks();
    feed.tick('BTC/USD', 10);
    expect(hub.resync('BTC/USD', 'othersid', 0)).toEqual({ type: 'refetch', symbol: 'BTC/USD' });
    expect(hub.resync('BTC/USD', 'testsid', 99)).toEqual({ type: 'refetch', symbol: 'BTC/USD' });
    expect(hub.resync('DOGE/USD', 'testsid', 0)).toEqual({ type: 'refetch', symbol: 'DOGE/USD' });
    expect(hub.resync('../x', 'testsid', 0)).toMatchObject({ type: 'refetch' });
  });

  it('a symbol created later only covers ticks since it was created', () => {
    const { feed, hub, connect } = setup();
    const a = connect();
    hub.subscribe(a, ['A']);
    feed.tick('A', 1); // seq 1
    feed.tick('A', 2); // seq 2
    hub.subscribe(a, ['B']); // B's buffer starts after seq 2
    feed.tick('B', 5); // seq 3
    expect(hub.resync('B', 'testsid', 0)).toEqual({ type: 'refetch', symbol: 'B' });
    expect(hub.resync('B', 'testsid', 2)).toMatchObject({ type: 'resync', ticks: [{ seq: 3 }] });
  });
});

describe('TickRing', () => {
  it('evicts the oldest tick when the count bound is hit', () => {
    const ring = new TickRing(3, 1e9);
    for (let seq = 1; seq <= 5; seq++) ring.push({ t: 0, p: seq, seq, rt: seq });
    expect(ring.since(0)).toBeUndefined(); // seq 1 and 2 are gone
    expect(ring.since(2)?.map((t) => t.seq)).toEqual([3, 4, 5]);
  });

  it('evicts ticks older than the maximum age', () => {
    const ring = new TickRing(100, 15 * 60_000);
    ring.push({ t: 0, p: 1, seq: 1, rt: 0 });
    ring.push({ t: 0, p: 1, seq: 2, rt: 10 * 60_000 });
    ring.push({ t: 0, p: 1, seq: 3, rt: 16 * 60_000 }); // seq 1 is now 16 minutes old
    expect(ring.since(1)?.map((t) => t.seq)).toEqual([2, 3]);
    expect(ring.since(0)).toBeUndefined();
  });

  it('wraps around without losing order', () => {
    const ring = new TickRing(3, 1e9);
    for (let seq = 1; seq <= 10; seq++) ring.push({ t: 0, p: seq, seq, rt: seq });
    expect(ring.since(7)?.map((t) => t.seq)).toEqual([8, 9, 10]);
  });
});

describe('Hub: slow clients', () => {
  it('holds back a congested client, keeps only the latest tick per symbol, never blocks others', () => {
    const { clock, feed, hub, connect } = setup({ slowClientBytes: 1000 });
    const slow = connect();
    const fast = connect();
    hub.subscribe(slow, ['BTC/USD', 'ETH/USD']);
    hub.subscribe(fast, ['BTC/USD']);
    feed.tick('BTC/USD', 1); // seq 1, delivered to both
    slow.buffered = 5000; // the socket backs up
    feed.tick('BTC/USD', 2); // seq 2
    feed.tick('BTC/USD', 3); // seq 3
    feed.tick('ETH/USD', 9); // seq 4
    feed.tick('BTC/USD', 4); // seq 5
    expect(slow.ticks.map((t) => t.seq)).toEqual([1]);
    expect(fast.ticks.map((t) => t.seq)).toEqual([1, 2, 3, 5]); // everyone else is unaffected

    slow.buffered = 0; // the socket drains
    clock.advance(250);
    expect(slow.ticks.map((t) => t.seq)).toEqual([1, 4, 5]); // only the latest BTC (5) and ETH (4), in seq order
  });

  it('keeps retrying while the client stays congested, and sends the held ticks before newer ones when it recovers', () => {
    const { clock, feed, hub, connect } = setup({ slowClientBytes: 1000 });
    const slow = connect();
    hub.subscribe(slow, ['BTC/USD']);
    slow.buffered = 5000;
    feed.tick('BTC/USD', 1); // seq 1, held
    clock.advance(1000);
    expect(slow.ticks).toHaveLength(0);
    slow.buffered = 0;
    feed.tick('BTC/USD', 2); // seq 2: drained, so seq 1 is flushed first
    expect(slow.ticks.map((t) => t.seq)).toEqual([1, 2]);
  });

  it('does not grow memory for a client that never drains', () => {
    const { feed, hub, connect } = setup({ slowClientBytes: 1000 });
    const slow = connect();
    hub.subscribe(slow, ['BTC/USD']);
    slow.buffered = 1e9;
    for (let i = 0; i < 10_000; i++) feed.tick('BTC/USD', i + 1);
    expect(slow.ticks).toHaveLength(0);
    expect(hub.pendingFor(slow)).toBe(1); // one slot per subscribed symbol, no more
  });
});
