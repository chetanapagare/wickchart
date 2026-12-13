import { describe, expect, it } from 'vitest';
import { ProxyClient } from '../../../src/feed/proxy-client';
import type { ConnectionStatus, ProxyClientHandlers, SocketFactory } from '../../../src/feed/proxy-client';
import type { Tick } from '../../../src/core/types';

class FakeTimers {
  now = 1_700_000_000_000;
  private next = 1;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();
  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };
  clearTimeout = (id: unknown): void => {
    this.timers.delete(id as number);
  };
  get pending(): number {
    return this.timers.size;
  }
  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let due: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) if (entry[1].at <= target && (due === undefined || entry[1].at < due[1].at)) due = entry;
      if (due === undefined) break;
      this.timers.delete(due[0]);
      this.now = Math.max(this.now, due[1].at);
      due[1].fn();
    }
    this.now = target;
  }
}

interface FakeSocket {
  url: string;
  sent: Array<Record<string, unknown>>;
  closed: boolean;
  open(): void;
  receive(message: unknown): void;
  drop(): void;
}

function harness(overrides: Partial<ConstructorParameters<typeof ProxyClient>[0]> = {}) {
  const timers = new FakeTimers();
  const sockets: FakeSocket[] = [];
  const events = {
    statuses: [] as ConnectionStatus[],
    ticks: [] as Tick[],
    resyncs: [] as Array<{ symbol: string; ticks: Tick[] }>,
    refetches: [] as string[],
    runs: [] as Array<{ sid: string; changed: boolean }>,
    upstream: [] as string[],
    errors: [] as string[],
  };
  const factory: SocketFactory = (url, h) => {
    const socket: FakeSocket = {
      url,
      sent: [],
      closed: false,
      open: () => h.onOpen(),
      receive: (message) => h.onMessage(typeof message === 'string' ? message : JSON.stringify(message)),
      drop: () => h.onClose(),
    };
    sockets.push(socket);
    return {
      send: (data) => socket.sent.push(JSON.parse(data) as Record<string, unknown>),
      close: () => {
        socket.closed = true;
      },
    };
  };
  const handlers: ProxyClientHandlers = {
    onStatus: (s) => events.statuses.push(s),
    onTick: (t) => events.ticks.push(t),
    onResync: (symbol, ticks) => events.resyncs.push({ symbol, ticks }),
    onRefetch: (symbol) => events.refetches.push(symbol),
    onRun: (sid, changed) => events.runs.push({ sid, changed }),
    onUpstream: (s) => events.upstream.push(s),
    onError: (m) => events.errors.push(m),
  };
  const client = new ProxyClient({
    url: 'wss://example.test/ws',
    socketFactory: factory,
    timers: { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout },
    now: () => timers.now,
    random: () => 0.5,
    handlers,
    ...overrides,
  });
  return { client, timers, sockets, events };
}

const hello = (sid = 'run1') => ({ type: 'hello', sid, serverTime: 1_700_000_000_000, source: 'live' });
const tickMsg = (s: string, seq: number, p = 100) => ({ type: 'tick', s, t: 1_700_000_000_000, p, seq, rt: 1_700_000_000_010 });

describe('ProxyClient: connecting', () => {
  it('connects, goes live on hello, and subscribes once with every wanted symbol', () => {
    const { client, sockets, events } = harness();
    client.subscribe(['BTC/USD', 'ETH/USD']);
    client.start();
    expect(sockets).toHaveLength(1);
    expect(events.statuses).toEqual(['connecting']);
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    expect(events.statuses).toEqual(['connecting', 'live']);
    expect(sockets[0]!.sent).toEqual([{ type: 'subscribe', symbols: ['BTC/USD', 'ETH/USD'] }]);
    expect(events.runs).toEqual([{ sid: 'run1', changed: false }]);
  });

  it('sends subscribe and unsubscribe at once when already live, and ignores repeats', () => {
    const { client, sockets } = harness();
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    client.subscribe(['BTC/USD']);
    client.subscribe(['BTC/USD']);
    client.unsubscribe(['BTC/USD']);
    client.unsubscribe(['BTC/USD']);
    expect(sockets[0]!.sent).toEqual([
      { type: 'subscribe', symbols: ['BTC/USD'] },
      { type: 'unsubscribe', symbols: ['BTC/USD'] },
    ]);
  });

  it('delivers valid ticks as core ticks and ignores garbage', () => {
    const { client, sockets, events } = harness();
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    sockets[0]!.receive(tickMsg('BTC/USD', 5, 42_000));
    sockets[0]!.receive('{not json');
    sockets[0]!.receive({ type: 'tick', s: 'BTC/USD', t: 1, p: -1, seq: 6, rt: 1 });
    expect(events.ticks).toEqual([{ symbol: 'BTC/USD', time: 1_700_000_000_000, price: 42_000, seq: 5, rt: 1_700_000_000_010 }]);
  });

  it('passes the upstream status, refetch requests and server errors through', () => {
    const { client, sockets, events } = harness();
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    sockets[0]!.receive({ type: 'status', upstream: 'reconnecting', source: 'live' });
    sockets[0]!.receive({ type: 'refetch', symbol: 'BTC/USD' });
    sockets[0]!.receive({ type: 'error', code: 'bad', message: 'nope' });
    expect(events.upstream).toEqual(['reconnecting']);
    expect(events.refetches).toEqual(['BTC/USD']);
    expect(events.errors).toEqual(['nope']);
  });
});

describe('ProxyClient: reconnecting and resync', () => {
  it('reconnects with backoff, resubscribes, and asks for the ticks it missed in the same run', () => {
    const { client, sockets, timers, events } = harness();
    client.subscribe(['BTC/USD']);
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello('run1'));
    sockets[0]!.receive(tickMsg('BTC/USD', 41));
    sockets[0]!.receive(tickMsg('BTC/USD', 42));
    sockets[0]!.drop();
    expect(events.statuses.at(-1)).toBe('reconnecting');
    expect(sockets).toHaveLength(1);
    timers.advance(499); // random 0.5 * base 1000 = 500 ms
    expect(sockets).toHaveLength(1);
    timers.advance(1);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    sockets[1]!.receive(hello('run1'));
    expect(events.statuses.at(-1)).toBe('live');
    expect(sockets[1]!.sent).toEqual([
      { type: 'subscribe', symbols: ['BTC/USD'] },
      { type: 'resync', symbol: 'BTC/USD', sid: 'run1', sinceSeq: 42 },
    ]);
    sockets[1]!.receive({ type: 'resync', symbol: 'BTC/USD', ticks: [{ t: 1_700_000_001_000, p: 101, seq: 43, rt: 1_700_000_001_005 }] });
    expect(events.resyncs).toEqual([
      { symbol: 'BTC/USD', ticks: [{ symbol: 'BTC/USD', time: 1_700_000_001_000, price: 101, seq: 43, rt: 1_700_000_001_005 }] },
    ]);
  });

  it('backs off further on repeated failures and resets after a successful hello', () => {
    const { client, sockets, timers } = harness({ random: () => 1 });
    client.start();
    sockets[0]!.drop(); // attempt 0 -> 1000 ms
    timers.advance(999);
    expect(sockets).toHaveLength(1);
    timers.advance(1);
    expect(sockets).toHaveLength(2);
    sockets[1]!.drop(); // attempt 1 -> 2000 ms
    timers.advance(1999);
    expect(sockets).toHaveLength(2);
    timers.advance(1);
    expect(sockets).toHaveLength(3);
    sockets[2]!.open();
    sockets[2]!.receive(hello());
    sockets[2]!.drop(); // reset -> 1000 ms again
    timers.advance(1000);
    expect(sockets).toHaveLength(4);
  });

  it('reports a new proxy run, asks about the old run, and forgets old sequence numbers', () => {
    const { client, sockets, timers, events } = harness();
    client.subscribe(['BTC/USD']);
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello('run1'));
    sockets[0]!.receive(tickMsg('BTC/USD', 900));
    sockets[0]!.drop();
    timers.advance(500);
    sockets[1]!.open();
    sockets[1]!.receive(hello('run2'));
    expect(events.runs).toEqual([
      { sid: 'run1', changed: false },
      { sid: 'run2', changed: true },
    ]);
    expect(sockets[1]!.sent).toContainEqual({ type: 'resync', symbol: 'BTC/USD', sid: 'run1', sinceSeq: 900 });
    sockets[1]!.receive(tickMsg('BTC/USD', 3));
    sockets[1]!.drop();
    timers.advance(500);
    sockets[2]!.open();
    sockets[2]!.receive(hello('run2'));
    expect(sockets[2]!.sent).toContainEqual({ type: 'resync', symbol: 'BTC/USD', sid: 'run2', sinceSeq: 3 });
  });

  it('does not ask to resync a symbol it never received a tick for', () => {
    const { client, sockets, timers } = harness();
    client.subscribe(['BTC/USD']);
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    sockets[0]!.drop();
    timers.advance(500);
    sockets[1]!.open();
    sockets[1]!.receive(hello());
    expect(sockets[1]!.sent.some((m) => m.type === 'resync')).toBe(false);
  });

  it('treats a silent connection as dropped and reconnects', () => {
    const { client, sockets, timers, events } = harness({ pingIntervalMs: 10_000, deadAfterMs: 25_000 });
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    timers.advance(10_000);
    expect(sockets[0]!.sent.some((m) => m.type === 'ping')).toBe(true);
    timers.advance(20_000);
    expect(sockets[0]!.closed).toBe(true);
    expect(events.statuses.at(-1)).toBe('reconnecting');
    timers.advance(1_000);
    expect(sockets).toHaveLength(2);
  });

  it('estimates the clock offset from a pong', () => {
    const { client, sockets, timers } = harness({ pingIntervalMs: 10_000 });
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    timers.advance(10_000);
    const ping = sockets[0]!.sent.find((m) => m.type === 'ping')!;
    timers.advance(40);
    sockets[0]!.receive({ type: 'pong', t0: ping.t0, serverNow: (ping.t0 as number) + 20 + 4500 });
    expect(client.clockOffsetMs).toBe(4500);
    expect(client.rttMs).toBe(40);
  });
});

describe('ProxyClient: early first ping', () => {
  it('sends the first ping after firstPingDelayMs, then every pingIntervalMs', () => {
    const { client, sockets, timers } = harness({ pingIntervalMs: 10_000, firstPingDelayMs: 1000 });
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    const pings = () => sockets[0]!.sent.filter((m) => m.type === 'ping').length;
    timers.advance(999);
    expect(pings()).toBe(0);
    timers.advance(1);
    expect(pings()).toBe(1);
    timers.advance(9_999);
    expect(pings()).toBe(1);
    timers.advance(1);
    expect(pings()).toBe(2);
  });

  it('gives a clock offset a second after connecting', () => {
    const { client, sockets, timers } = harness({ firstPingDelayMs: 1000 });
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    timers.advance(1000);
    const ping = sockets[0]!.sent.find((m) => m.type === 'ping')!;
    timers.advance(30);
    sockets[0]!.receive({ type: 'pong', t0: ping.t0, serverNow: (ping.t0 as number) + 15 + 250 });
    expect(client.clockOffsetMs).toBe(250);
  });
});

describe('ProxyClient: closing', () => {
  it('close() stops reconnecting, clears every timer and closes the socket; twice is safe', () => {
    const { client, sockets, timers, events } = harness();
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    client.close();
    client.close();
    expect(sockets[0]!.closed).toBe(true);
    expect(events.statuses.at(-1)).toBe('closed');
    sockets[0]!.drop();
    timers.advance(60_000);
    expect(sockets).toHaveLength(1);
    expect(timers.pending).toBe(0);
  });

  it('ignores messages that arrive after close()', () => {
    const { client, sockets, events } = harness();
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    client.close();
    sockets[0]!.receive(tickMsg('BTC/USD', 1));
    expect(events.ticks).toHaveLength(0);
  });

  it('does not connect twice when started twice', () => {
    const { client, sockets } = harness();
    client.start();
    client.start();
    expect(sockets).toHaveLength(1);
  });
});

describe('ProxyClient: simulateDrop', () => {
  it('drops the live socket, reconnects after the backoff and resyncs from the last seq', () => {
    const { client, timers, sockets, events } = harness();
    client.subscribe(['BTC/USD']);
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    sockets[0]!.receive(tickMsg('BTC/USD', 7));
    client.simulateDrop();
    expect(sockets[0]!.closed).toBe(true);
    expect(client.getStatus()).toBe('reconnecting');
    expect(sockets).toHaveLength(1);
    timers.advance(15_000);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    sockets[1]!.receive(hello());
    expect(sockets[1]!.sent).toEqual([
      { type: 'subscribe', symbols: ['BTC/USD'] },
      { type: 'resync', symbol: 'BTC/USD', sid: 'run1', sinceSeq: 7 },
    ]);
    expect(events.statuses).toEqual(['connecting', 'live', 'reconnecting', 'live']);
  });

  it('is a no-op before start, while reconnecting and after close', () => {
    const { client, sockets } = harness();
    client.simulateDrop();
    expect(sockets).toHaveLength(0);
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    client.simulateDrop();
    client.simulateDrop();
    client.close();
    client.simulateDrop();
    expect(client.getStatus()).toBe('closed');
  });

  it('leaves no timer behind once closed after a simulated drop', () => {
    const { client, timers, sockets } = harness();
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    client.simulateDrop();
    client.close();
    expect(timers.pending).toBe(0);
  });

  it('a second drop while already reconnecting does not delay the reconnect', () => {
    const { client, timers, sockets } = harness();
    client.start();
    sockets[0]!.open();
    sockets[0]!.receive(hello());
    client.simulateDrop();
    client.simulateDrop();
    timers.advance(500);
    expect(sockets).toHaveLength(2);
  });
});
