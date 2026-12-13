import { describe, expect, it, vi } from 'vitest';
import { HistoryError } from '../../../server/history-normalize';
import { HistoryService, type HistoryServiceOptions } from '../../../server/history';
import type { Logger } from '../../../server/util/logger';
import { FakeClock } from './fake-clock';

const KEY = '12'.repeat(16); // fake key, built at runtime
const START_MS = Date.UTC(2026, 11, 13, 9, 5, 30);
const query = { symbol: 'BTC/USD', interval: '1m', limit: 3 } as const;

const tdBody = (n = 3) => ({
  status: 'ok',
  values: Array.from({ length: n }, (_, i) => ({ datetime: `2026-12-13 09:0${5 - i}:00`, open: '10', high: '12', low: '9', close: String(11 + i) })),
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(options: Partial<HistoryServiceOptions> = {}, handler: (url: URL) => Response | Promise<Response> = () => json(tdBody())) {
  const clock = new FakeClock(START_MS);
  const urls: URL[] = [];
  const logs: string[] = [];
  const log: Logger = {
    debug: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
    info: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
    warn: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
    error: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
  };
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    urls.push(url);
    return handler(url);
  });
  const service = new HistoryService({
    mode: 'live',
    apiKey: KEY,
    baseUrl: 'https://td.example.invalid',
    fetch: fetchMock as unknown as typeof fetch,
    clock,
    random: () => 1,
    sleep: async () => {},
    log,
    ...options,
  });
  return { clock, service, fetchMock, urls, logs };
}

const failWith = (err: unknown) => async (): Promise<Response> => {
  throw err;
};
async function expectError(promise: Promise<unknown>): Promise<HistoryError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(HistoryError);
    return err as HistoryError;
  }
  throw new Error('expected a HistoryError');
}

describe('HistoryService: upstream call and normalisation', () => {
  it('calls /time_series with the mapped interval, outputsize, UTC, and returns oldest-first columns', async () => {
    const { service, urls, fetchMock } = setup();
    const { body } = await service.get(query);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = urls[0]!;
    expect(url.origin + url.pathname).toBe('https://td.example.invalid/time_series');
    expect(Object.fromEntries(url.searchParams)).toEqual({ symbol: 'BTC/USD', interval: '1min', outputsize: '3', timezone: 'UTC', apikey: KEY });
    expect(body).toMatchObject({ symbol: 'BTC/USD', interval: '1m', source: 'live', stale: false, more: true });
    expect(body.t).toEqual([3, 4, 5].map((m) => Date.UTC(2026, 11, 13, 9, m) / 1000));
    expect(body.c).toEqual([13, 12, 11]);
    expect('v' in body).toBe(false);
  });

  it('maps every interval to the Twelve Data name', async () => {
    const seen: string[] = [];
    const { service } = setup({}, (url) => {
      seen.push(url.searchParams.get('interval')!);
      return json(tdBody(1));
    });
    for (const interval of ['1m', '5m', '15m', '1h', '1d'] as const) await service.get({ ...query, interval, limit: 1 });
    expect(seen).toEqual(['1min', '5min', '15min', '1h', '1day']);
  });

  it('pages older data: end_date is one second before `end`, and bars at or after `end` are dropped', async () => {
    const end = Date.UTC(2026, 11, 13, 9, 4, 0) / 1000;
    const { service, urls } = setup();
    const { body } = await service.get({ ...query, end });
    expect(urls[0]!.searchParams.get('end_date')).toBe('2026-12-13 09:03:59');
    expect(body.t.every((t) => t < end)).toBe(true);
    expect(body.t).toHaveLength(1); // the stub ignored end_date and sent 09:03..09:05; only 09:03 is before 09:04
    expect(body.more).toBe(false); // 1 bar < limit 3
  });
});

describe('HistoryService: cache and single-flight', () => {
  it('serves repeat requests from the cache until the TTL (1m = 10 s) runs out', async () => {
    const { service, fetchMock, clock } = setup();
    const first = await service.get(query);
    const second = await service.get(query);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect([first.body.source, second.body.source]).toEqual(['live', 'cache']);
    expect(second.body.t).toEqual(first.body.t);
    clock.advance(10_001);
    await service.get(query);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps pages with `end` ten times longer, because older data does not change', async () => {
    const { service, fetchMock, clock } = setup();
    const paged = { ...query, end: Date.UTC(2026, 11, 13, 9, 4, 0) / 1000 };
    await service.get(paged);
    clock.advance(99_000);
    await service.get(paged);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    clock.advance(2_000);
    await service.get(paged);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('evicts the least recently used entries beyond cacheMax', async () => {
    const { service, fetchMock } = setup({ cacheMax: 2 });
    for (const symbol of ['AAA', 'BBB', 'CCC']) await service.get({ ...query, symbol });
    await service.get({ ...query, symbol: 'AAA' }); // was evicted
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('SINGLE-FLIGHT: 20 concurrent identical requests make exactly one upstream call', async () => {
    const { service, fetchMock } = setup({}, async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return json(tdBody());
    });
    const results = await Promise.all(Array.from({ length: 20 }, () => service.get(query)));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new Set(results.map((r) => r.etag)).size).toBe(1);
    expect(results.every((r) => r.body.t.length === 3)).toBe(true);
  });

  it('different queries are not coalesced', async () => {
    const { service, fetchMock } = setup();
    await Promise.all([service.get(query), service.get({ ...query, limit: 2 }), service.get({ ...query, symbol: 'ETH/USD' })]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives the same ETag for the same data (fresh or cached) and a different one for stale data', async () => {
    const { service } = setup();
    const first = await service.get(query);
    const second = await service.get(query);
    expect(second.etag).toBe(first.etag);
    expect(first.etag).toMatch(/^"[0-9a-f]{16,}"$/);
  });
});

describe('HistoryService: failures', () => {
  it('maps a 429 inside an HTTP 200 to a 503 with Retry-After when there is nothing cached', async () => {
    const { service } = setup({}, () => json({ code: 429, message: `out of credits apikey=${KEY}`, status: 'error' }));
    const err = await expectError(service.get(query));
    expect([err.status, err.code]).toEqual([503, 'upstream_rate_limited']);
    expect(err.retryAfterSec).toBeGreaterThan(0);
    expect(err.message).not.toContain(KEY);
  });

  it('serves the expired cache entry as stale:true when the upstream says 429', async () => {
    let calls = 0;
    const { service, clock } = setup({}, () => (++calls === 1 ? json(tdBody()) : json({ code: 429, message: 'limit', status: 'error' })));
    const fresh = await service.get(query);
    clock.advance(11_000);
    const stale = await service.get(query);
    expect(stale.body).toMatchObject({ stale: true, source: 'cache', t: fresh.body.t });
    expect(stale.etag).not.toBe(fresh.etag);
  });

  it('maps upstream 400 and 404 bodies to 400 and 404', async () => {
    const bad = setup({}, () => json({ code: 400, message: 'symbol missing', status: 'error' }));
    expect((await expectError(bad.service.get(query))).status).toBe(400);
    const missing = setup({}, () => json({ code: 404, message: 'no data', status: 'error' }));
    expect((await expectError(missing.service.get(query))).status).toBe(404);
    expect(bad.fetchMock).toHaveBeenCalledTimes(1); // not retried
  });

  it('retries timeouts and 5xx at most twice, with a delay between attempts', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    const flaky = setup({ sleep: async (ms) => void sleeps.push(ms) }, () => {
      calls += 1;
      if (calls === 1) throw timeout;
      if (calls === 2) return new Response('bad gateway', { status: 502 });
      return json(tdBody());
    });
    expect((await flaky.service.get(query)).body.t).toHaveLength(3);
    expect(flaky.fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[1]!).toBeGreaterThan(sleeps[0]!); // exponential

    const dead = setup({}, failWith(timeout));
    const err = await expectError(dead.service.get(query));
    expect(dead.fetchMock).toHaveBeenCalledTimes(3); // 1 try + 2 retries
    expect(err.status).toBe(503);
  });

  it('opens the circuit breaker after 5 consecutive failures, then recovers via a half-open probe', async () => {
    let healthy = false;
    const { service, fetchMock, clock } = setup({}, () => (healthy ? json(tdBody()) : new Response('boom', { status: 500 })));
    for (let i = 0; i < 5; i++) await expectError(service.get({ ...query, symbol: `S${i}` }));
    expect(fetchMock).toHaveBeenCalledTimes(15);
    const err = await expectError(service.get({ ...query, symbol: 'AFTER' }));
    expect(fetchMock).toHaveBeenCalledTimes(15); // no upstream call while open
    expect([err.status, err.code]).toEqual([503, 'upstream_unavailable']);
    expect(err.retryAfterSec).toBe(30);
    healthy = true;
    clock.advance(30_000);
    expect((await service.get({ ...query, symbol: 'AFTER' })).body.t).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(16);
  });

  it('serves stale data while the breaker is open', async () => {
    let healthy = true;
    const { service, clock } = setup({}, () => (healthy ? json(tdBody()) : new Response('boom', { status: 500 })));
    await service.get(query);
    clock.advance(11_000);
    healthy = false;
    for (let i = 0; i < 5; i++) await expectError(service.get({ ...query, symbol: `S${i}` }));
    expect((await service.get(query)).body.stale).toBe(true);
  });

  it('CREDIT BUDGET: refuses upstream calls when the bucket is empty (503 + Retry-After), or serves stale', async () => {
    const { service, fetchMock, clock } = setup({ budget: { capacity: 2, refillPerSec: 0.1 } });
    await service.get(query); // 1 credit
    clock.advance(11_000); // the entry is now expired
    await service.get({ ...query, symbol: 'ETH/USD' }); // the bucket refilled to 2 while we waited, so 2 more calls fit
    await service.get({ ...query, symbol: 'SOL/USD' });
    const stale = await service.get(query); // empty now: the expired BTC entry is served instead of calling upstream
    expect(stale.body.stale).toBe(true);
    const err = await expectError(service.get({ ...query, symbol: 'NEW/USD' }));
    expect([err.status, err.code]).toEqual([503, 'rate_limited']);
    expect(err.retryAfterSec).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('refills the budget over time (8 credits per second, capacity 100, by default)', async () => {
    const { service, fetchMock, clock } = setup();
    for (let i = 0; i < 100; i++) await service.get({ ...query, symbol: `S${i}` });
    await expectError(service.get({ ...query, symbol: 'ONE_TOO_MANY' }));
    expect(fetchMock).toHaveBeenCalledTimes(100);
    clock.advance(1000); // +8
    for (let i = 0; i < 8; i++) await service.get({ ...query, symbol: `T${i}` });
    expect(fetchMock).toHaveBeenCalledTimes(108);
  });

  it('never puts the key into an error message or a log line, even if fetch fails with the URL in its message', async () => {
    const { service, logs } = setup({}, failWith(new Error(`connect ECONNREFUSED https://td.example.invalid/time_series?apikey=${KEY}`)));
    const err = await expectError(service.get(query));
    expect(err.message).not.toContain(KEY);
    expect(JSON.stringify(err)).not.toContain(KEY);
    expect(logs.join('\n')).not.toContain(KEY);
  });

  it('treats a non-JSON upstream body as an upstream error (502)', async () => {
    const { service } = setup({}, () => new Response('<html>oops</html>', { status: 200 }));
    expect((await expectError(service.get(query))).status).toBe(502);
  });
});

describe('HistoryService: replay mode', () => {
  const replay = () => setup({ mode: 'replay', apiKey: undefined });

  it('generates deterministic history without touching the network', async () => {
    const { service, fetchMock } = replay();
    const a = await service.get({ symbol: 'BTC/USD', interval: '1m', limit: 50 });
    const b = await replay().service.get({ symbol: 'BTC/USD', interval: '1m', limit: 50 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(a.body).toMatchObject({ source: 'replay', stale: false, more: true });
    expect(a.body.c).toEqual(b.body.c);
    expect(a.body.t).toHaveLength(50);
  });

  it('keeps source "replay" on cache hits, and has volume only for stocks', async () => {
    const { service } = replay();
    await service.get({ symbol: 'AAPL', interval: '1h', limit: 5 });
    const hit = await service.get({ symbol: 'AAPL', interval: '1h', limit: 5 });
    expect(hit.body.source).toBe('replay');
    expect(hit.body.v).toHaveLength(5);
    expect((await service.get({ symbol: 'ETH/USD', interval: '1h', limit: 5 })).body.v).toBeUndefined();
  });

  it('remembers the last close per symbol so the simulated ticks can continue from it', async () => {
    const { service } = replay();
    expect(service.lastKnownPrice('BTC/USD')).toBeUndefined();
    const { body } = await service.get({ symbol: 'BTC/USD', interval: '1m', limit: 10 });
    expect(service.lastKnownPrice('BTC/USD')).toBe(body.c.at(-1));
  });
});
