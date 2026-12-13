import { describe, expect, it, vi } from 'vitest';
import { HistoryError, decodeHistory, fetchHistory } from '../../../src/feed/history-client';

const payload = (extra: Record<string, unknown> = {}) => ({
  symbol: 'BTC/USD',
  interval: '1m',
  source: 'live',
  stale: false,
  more: true,
  t: [60, 120, 180],
  o: [10, 11, 12],
  h: [12, 13, 14],
  l: [9, 10, 11],
  c: [11, 12, 13],
  ...extra,
});

const catchError = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('decodeHistory', () => {
  it('turns columnar JSON into oldest-first bars', () => {
    const result = decodeHistory(payload());
    expect(result.bars).toEqual([
      { time: 60, open: 10, high: 12, low: 9, close: 11 },
      { time: 120, open: 11, high: 13, low: 10, close: 12 },
      { time: 180, open: 12, high: 14, low: 11, close: 13 },
    ]);
    expect(result).toMatchObject({ symbol: 'BTC/USD', interval: '1m', source: 'live', stale: false, more: true, hasVolume: false });
  });

  it('adds volume only when the v column is present', () => {
    const result = decodeHistory(payload({ v: [5, 6, 7] }));
    expect(result.hasVolume).toBe(true);
    expect(result.bars.map((b) => b.volume)).toEqual([5, 6, 7]);
    expect('volume' in decodeHistory(payload()).bars[0]!).toBe(false);
  });

  it('defaults the optional flags', () => {
    const { stale: _s, more: _m, source: _o, ...rest } = payload();
    expect(decodeHistory(rest)).toMatchObject({ stale: false, more: false, source: 'live' });
  });

  it.each(['live', 'replay', 'cache'] as const)('accepts source %s', (source) => {
    expect(decodeHistory(payload({ source })).source).toBe(source);
  });

  it('accepts an empty history', () => {
    const result = decodeHistory(payload({ t: [], o: [], h: [], l: [], c: [] }));
    expect(result.bars).toEqual([]);
  });

  it.each([
    ['not an object', 42],
    ['null', null],
    ['an array', []],
    ['missing symbol', payload({ symbol: undefined })],
    ['unknown interval', payload({ interval: '3m' })],
    ['unknown source', payload({ source: 'mars' })],
    ['missing column', payload({ h: undefined })],
    ['column that is not an array', payload({ l: 'x' })],
    ['length mismatch', payload({ c: [1, 2] })],
    ['volume length mismatch', payload({ v: [1] })],
    ['null in a column (NaN on the wire)', payload({ o: [10, null, 12] })],
    ['string number', payload({ t: [60, '120', 180] })],
    ['Infinity-like value', payload({ h: [12, 1e999, 14] })],
    ['too many bars', payload({ t: new Array(10_001).fill(1), o: new Array(10_001).fill(1), h: new Array(10_001).fill(1), l: new Array(10_001).fill(1), c: new Array(10_001).fill(1) })],
  ])('rejects %s', (_name, raw) => {
    const error = catchError(() => decodeHistory(raw));
    expect(error).toBeInstanceOf(HistoryError);
    expect((error as HistoryError).code).toBe('invalid');
  });
});

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(responses: Array<Response | Error | ((init: RequestInit) => Promise<Response>)>) {
  const calls: Call[] = [];
  const impl = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (next === undefined) return Promise.reject(new Error('no more responses'));
    if (next instanceof Error) return Promise.reject(next);
    if (typeof next === 'function') return next(init ?? {});
    return Promise.resolve(next);
  };
  return { calls, fetch: impl as typeof fetch };
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const noSleep = { sleep: () => Promise.resolve() };

describe('fetchHistory', () => {
  it('requests the right URL and decodes the answer', async () => {
    const { calls, fetch } = fakeFetch([json(payload())]);
    const result = await fetchHistory('BTC/USD', '1m', { fetch, limit: 500, ...noSleep });
    expect(result.bars).toHaveLength(3);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url, 'http://x');
    expect(url.pathname).toBe('/api/history');
    expect(url.searchParams.get('symbol')).toBe('BTC/USD');
    expect(url.searchParams.get('interval')).toBe('1m');
    expect(url.searchParams.get('limit')).toBe('500');
    expect(url.searchParams.has('end')).toBe(false);
    expect(calls[0]!.init.credentials).toBe('same-origin');
  });

  it('sends end only when paging backwards, and honours a base URL', async () => {
    const { calls, fetch } = fakeFetch([json(payload())]);
    await fetchHistory('ETH/USD', '5m', { fetch, end: 1_700_000_000, baseUrl: 'https://example.test', ...noSleep });
    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe('https://example.test');
    expect(url.searchParams.get('end')).toBe('1700000000');
  });

  it('maps an HTTP error to HistoryError(http) with the status, without echoing the body', async () => {
    const { fetch } = fakeFetch([json({ error: { message: 'secret internals' } }, 400)]);
    const error = await fetchHistory('BTC/USD', '1m', { fetch, ...noSleep }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HistoryError);
    expect(error).toMatchObject({ code: 'http', status: 400 });
    expect((error as Error).message).not.toContain('secret');
  });

  it('maps invalid JSON to invalid', async () => {
    const { fetch } = fakeFetch([new Response('<html>', { status: 200 })]);
    const error = await fetchHistory('BTC/USD', '1m', { fetch, ...noSleep }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'invalid' });
  });

  it('maps a rejected fetch to network after the retries are used up', async () => {
    const { calls, fetch } = fakeFetch([new TypeError('down'), new TypeError('down'), new TypeError('down')]);
    const error = await fetchHistory('BTC/USD', '1m', { fetch, retries: 2, ...noSleep }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'network' });
    expect(calls).toHaveLength(3);
  });

  it('retries 5xx and 429, then succeeds', async () => {
    const { calls, fetch } = fakeFetch([json({}, 503), json({}, 429), json(payload())]);
    const result = await fetchHistory('BTC/USD', '1m', { fetch, retries: 2, ...noSleep });
    expect(result.bars).toHaveLength(3);
    expect(calls).toHaveLength(3);
  });

  it('does not retry other 4xx or invalid payloads', async () => {
    const a = fakeFetch([json({}, 404), json(payload())]);
    await expect(fetchHistory('BTC/USD', '1m', { fetch: a.fetch, retries: 2, ...noSleep })).rejects.toMatchObject({ code: 'http', status: 404 });
    expect(a.calls).toHaveLength(1);
    const b = fakeFetch([json({ nope: true }), json(payload())]);
    await expect(fetchHistory('BTC/USD', '1m', { fetch: b.fetch, retries: 2, ...noSleep })).rejects.toMatchObject({ code: 'invalid' });
    expect(b.calls).toHaveLength(1);
  });

  it('backs off between retries', async () => {
    const waits: number[] = [];
    const { fetch } = fakeFetch([json({}, 500), json({}, 500), json(payload())]);
    await fetchHistory('BTC/USD', '1m', {
      fetch,
      retries: 2,
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    expect(waits).toHaveLength(2);
    expect(waits[1]!).toBeGreaterThan(waits[0]!);
  });

  it('does not start when the signal is already aborted', async () => {
    const { calls, fetch } = fakeFetch([json(payload())]);
    const controller = new AbortController();
    controller.abort();
    await expect(fetchHistory('BTC/USD', '1m', { fetch, signal: controller.signal, ...noSleep })).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toHaveLength(0);
  });

  it('aborts an in-flight request and never retries it', async () => {
    const controller = new AbortController();
    const { calls, fetch } = fakeFetch([
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      json(payload()),
    ]);
    const pending = fetchHistory('BTC/USD', '1m', { fetch, signal: controller.signal, retries: 2, ...noSleep });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toHaveLength(1);
  });

  it('times out a request that never answers', async () => {
    const { fetch } = fakeFetch([
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    ]);
    const error = await fetchHistory('BTC/USD', '1m', { fetch, timeoutMs: 20, retries: 0, ...noSleep }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'timeout' });
  });

  it('removes its listener from the caller signal when it finishes', async () => {
    const controller = new AbortController();
    const added: string[] = [];
    const removed: string[] = [];
    const signal = controller.signal;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((type: string, ...rest: [EventListenerOrEventListenerObject, ...unknown[]]) => {
      added.push(type);
      add(type, ...(rest as [EventListenerOrEventListenerObject]));
    }) as typeof signal.addEventListener;
    signal.removeEventListener = ((type: string, ...rest: [EventListenerOrEventListenerObject, ...unknown[]]) => {
      removed.push(type);
      remove(type, ...(rest as [EventListenerOrEventListenerObject]));
    }) as typeof signal.removeEventListener;
    const { fetch } = fakeFetch([json(payload())]);
    await fetchHistory('BTC/USD', '1m', { fetch, signal, ...noSleep });
    expect(added.length).toBeGreaterThan(0);
    expect(removed.length).toBe(added.length);
  });

  it('leaves no timer behind after success or failure', async () => {
    vi.useFakeTimers();
    try {
      const ok = fakeFetch([json(payload())]);
      await fetchHistory('BTC/USD', '1m', { fetch: ok.fetch, ...noSleep });
      expect(vi.getTimerCount()).toBe(0);
      const bad = fakeFetch([json({}, 404)]);
      await fetchHistory('BTC/USD', '1m', { fetch: bad.fetch, ...noSleep }).catch(() => undefined);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

