import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, type ClientOptions } from 'ws';
import { buildApp, type AppOptions } from '../../server/app';
import { loadConfig } from '../../server/config';
import { loadProxySettings } from '../../server/settings';
import type { Logger } from '../../server/util/logger';
import { FakeTwelveData } from './fake-twelvedata';

// A fake key, built at runtime. It only ever exists in this process and in the fake upstream.
const KEY = '7b3e'.repeat(8);

// Everything the proxy logged and everything a client saw: the last test proves the key is in neither.
const logs: string[] = [];
const seen: string[] = [];
const logger: Logger = {
  debug: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
  info: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
  warn: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
  error: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`),
};

type Msg = { type: string; [key: string]: any };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A WebSocket client that records every message it receives. */
class Client {
  readonly messages: Msg[] = [];
  closeCode: number | undefined;
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const text = data.toString();
      seen.push(text);
      this.messages.push(JSON.parse(text) as Msg);
    });
    ws.on('close', (code) => (this.closeCode = code));
  }
  static open(url: string, options?: ClientOptions): Promise<Client> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, options);
      const client = new Client(ws);
      ws.once('open', () => resolve(client));
      ws.once('error', reject);
      ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    });
  }
  send(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }
  ticks(symbol?: string): Msg[] {
    return this.messages.filter((m) => m.type === 'tick' && (symbol === undefined || m.s === symbol));
  }
  async waitFor(predicate: (m: Msg) => boolean, from = 0, timeoutMs = 3000): Promise<Msg> {
    const start = Date.now();
    for (;;) {
      const found = this.messages.slice(from).find(predicate);
      if (found) return found;
      if (Date.now() - start > timeoutMs) throw new Error(`timed out; last messages: ${JSON.stringify(this.messages.slice(-4))}`);
      await sleep(5);
    }
  }
  async waitForClose(timeoutMs = 3000): Promise<number> {
    const start = Date.now();
    while (this.closeCode === undefined) {
      if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for close');
      await sleep(5);
    }
    return this.closeCode;
  }
  close(): void {
    this.ws.terminate();
  }
}

/** Status code of a refused WebSocket upgrade. */
const upgradeStatus = (url: string, options?: ClientOptions): Promise<number> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options);
    ws.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    ws.once('open', () => {
      ws.terminate();
      reject(new Error('the upgrade was accepted'));
    });
    ws.once('error', () => undefined);
  });

let fake: FakeTwelveData;
const apps: FastifyInstance[] = [];

async function startApp(env: Record<string, string>, options: Partial<AppOptions> = {}, key: string | null = KEY) {
  const app = await buildApp(loadConfig({ NODE_ENV: 'test', ...(key ? { TWELVE_DATA_API_KEY: key } : {}) }), {
    settings: loadProxySettings({ UNSUBSCRIBE_GRACE_MS: '150', RATE_LIMIT_PER_MIN: '1000', ...env }),
    logger,
    // Tiny delays so reconnects and batching happen in milliseconds, not seconds.
    upstream: { wsUrl: fake.wsUrl, restBase: fake.restBase, feed: { debounceMs: 20, backoffBaseMs: 20, backoffCapMs: 60, heartbeatMs: 1000 } },
    ...options,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  apps.push(app);
  const port = (app.server.address() as AddressInfo).port;
  return { app, port, wsUrl: `ws://127.0.0.1:${port}/ws` };
}

async function get(app: FastifyInstance, url: string, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: 'GET', url, headers });
  seen.push(`${res.statusCode} ${JSON.stringify(res.headers)} ${res.body}`);
  return res;
}

beforeAll(async () => {
  fake = await FakeTwelveData.start(KEY);
});

afterAll(async () => {
  for (const app of apps) await app.close().catch(() => undefined);
  await fake.stop();
});

let main: Awaited<ReturnType<typeof startApp>>;

describe('proxy: live ticks (against a local fake Twelve Data)', () => {
  beforeAll(async () => {
    main = await startApp({});
    await fake.waitFor(() => fake.sockets.length === 1); // the proxy connected upstream with the key
  });

  it('greets with hello and status, then fans out ticks with increasing seq and rt', async () => {
    const client = await Client.open(main.wsUrl);
    const hello = await client.waitFor((m) => m.type === 'hello');
    expect(hello).toMatchObject({ source: 'live' });
    expect(hello.sid).toMatch(/^[0-9a-f]{16}$/);
    expect(Math.abs(hello.serverTime - Date.now())).toBeLessThan(5000);
    await client.waitFor((m) => m.type === 'status' && m.upstream === 'live');

    client.send({ type: 'subscribe', symbols: ['BTC/USD'] });
    await fake.waitFor(() => fake.subscribes().some((s) => s.symbols.includes('BTC/USD')));
    const before = Date.now();
    for (let i = 0; i < 5; i++) fake.tick('BTC/USD', 48_000 + i);
    await client.waitFor(() => client.ticks('BTC/USD').length >= 5);

    const ticks = client.ticks('BTC/USD');
    expect(ticks.map((t) => t.p)).toEqual([48_000, 48_001, 48_002, 48_003, 48_004]);
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i]!.seq).toBeGreaterThan(ticks[i - 1]!.seq);
      expect(ticks[i]!.rt).toBeGreaterThanOrEqual(ticks[i - 1]!.rt);
    }
    expect(ticks[0]!.rt).toBeGreaterThanOrEqual(before);
    expect(ticks[0]!.t % 60_000).toBe(0); // the source time is minute-rounded, in epoch ms
    expect(Object.keys(ticks[0]!).sort()).toEqual(['p', 'rt', 's', 'seq', 't', 'type']); // no volume
    client.close();
  });

  it('two clients on the same symbol cause exactly ONE upstream subscribe', async () => {
    const a = await Client.open(main.wsUrl);
    const b = await Client.open(main.wsUrl);
    a.send({ type: 'subscribe', symbols: ['ETH/USD'] });
    b.send({ type: 'subscribe', symbols: ['eth/usd'] });
    await fake.waitFor(() => fake.subscribes().some((s) => s.symbols.includes('ETH/USD')));
    await sleep(100); // long past the debounce: a second subscribe would have shown up
    expect(fake.subscribes().filter((s) => s.symbols.includes('ETH/USD'))).toHaveLength(1);
    fake.tick('ETH/USD', 1500);
    await a.waitFor((m) => m.type === 'tick');
    await b.waitFor((m) => m.type === 'tick');
    a.close();
    b.close();
  });

  it('releases the upstream subscription after the grace period once nobody listens', async () => {
    const client = await Client.open(main.wsUrl);
    client.send({ type: 'subscribe', symbols: ['SOL/USD'] });
    await fake.waitFor(() => fake.subscribes().some((s) => s.symbols.includes('SOL/USD')));
    client.close();
    await fake.waitFor(() => fake.inbox.some((e) => e.msg.action === 'unsubscribe' && String((e.msg.params as { symbols: string }).symbols).includes('SOL/USD')));
  });

  it('survives an upstream drop: reconnects, resubscribes in ONE message, reports status, and resync returns buffered ticks', async () => {
    const client = await Client.open(main.wsUrl);
    const hello = await client.waitFor((m) => m.type === 'hello');
    client.send({ type: 'subscribe', symbols: ['EUR/USD'] });
    await fake.waitFor(() => fake.subscribes().some((s) => s.symbols.includes('EUR/USD')));
    for (let i = 0; i < 3; i++) fake.tick('EUR/USD', 1.08 + i / 1000);
    await client.waitFor(() => client.ticks('EUR/USD').length >= 3);
    const firstSeq = client.ticks('EUR/USD')[0]!.seq;

    const mark = client.messages.length;
    const connectionsBefore = fake.sockets.length;
    fake.dropAll();
    const reconnecting = await client.waitFor((m) => m.type === 'status' && m.upstream === 'reconnecting', mark);
    expect(reconnecting.source).toBe('live');
    await client.waitFor((m) => m.type === 'status' && m.upstream === 'live', mark);

    await fake.waitFor(() => fake.sockets.length === connectionsBefore + 1);
    await fake.waitFor(() => fake.subscribes(connectionsBefore).length > 0);
    await sleep(60); // anything beyond a single batched message would arrive by now
    const resubscribes = fake.subscribes(connectionsBefore);
    expect(resubscribes).toHaveLength(1);
    expect(resubscribes[0]!.symbols).toContain('EUR/USD');

    fake.tick('EUR/USD', 1.09);
    await client.waitFor(() => client.ticks('EUR/USD').length >= 4);

    client.send({ type: 'resync', symbol: 'EUR/USD', sid: hello.sid, sinceSeq: firstSeq });
    const resync = await client.waitFor((m) => m.type === 'resync');
    expect(resync.symbol).toBe('EUR/USD');
    expect(resync.ticks.map((t: Msg) => t.seq)).toEqual(client.ticks('EUR/USD').slice(1).map((t) => t.seq)); // everything after firstSeq

    client.send({ type: 'resync', symbol: 'EUR/USD', sid: 'some-other-run', sinceSeq: firstSeq });
    const refetch = await client.waitFor((m) => m.type === 'refetch');
    expect(refetch).toEqual({ type: 'refetch', symbol: 'EUR/USD' });
    client.close();
  });

  it('answers ping with pong, and rejects bad messages with generic errors while keeping the socket open', async () => {
    const client = await Client.open(main.wsUrl);
    client.ws.send('{not json');
    client.send({ type: 'explode' });
    client.send({ type: 'subscribe', symbols: 'BTC/USD' });
    client.send({ type: 'ping', t0: 1, extra: true });
    client.ws.send(Buffer.from([1, 2, 3]), { binary: true }); // binary frames are ignored
    client.send({ type: 'ping', t0: 41.5 });
    const pong = await client.waitFor((m) => m.type === 'pong');
    expect(pong.t0).toBe(41.5);
    expect(Math.abs(pong.serverNow - Date.now())).toBeLessThan(5000);

    const errors = client.messages.filter((m) => m.type === 'error');
    expect(errors.map((e) => e.code)).toEqual(['invalid_json', 'invalid_message', 'invalid_message', 'invalid_message']);
    expect(JSON.stringify(errors)).not.toMatch(/\.ts|node_modules|\bat\s|stack|zod|expected/i);
    client.close();
  });

  it('closes a connection that sends an oversize frame (1009)', async () => {
    const client = await Client.open(main.wsUrl);
    client.ws.send('x'.repeat(9000));
    expect(await client.waitForClose()).toBe(1009);
  });

  it('refuses chaos messages unless ENABLE_CHAOS=1', async () => {
    const client = await Client.open(main.wsUrl);
    client.send({ type: 'chaos', mode: 'duplicates' });
    expect((await client.waitFor((m) => m.type === 'error')).code).toBe('chaos_disabled');
    client.close();
  });

  it('checks the WebSocket path and the Origin header', async () => {
    expect(await upgradeStatus(`ws://127.0.0.1:${main.port}/nope`)).toBe(404);
    expect(await upgradeStatus(main.wsUrl, { headers: { Origin: 'https://evil.example' } })).toBe(403);
    const sameHost = await Client.open(main.wsUrl, { headers: { Origin: `http://127.0.0.1:${main.port}` } });
    sameHost.close();
    const noOrigin = await Client.open(main.wsUrl); // curl, scripts, tests
    noOrigin.close();
  });

  it('GET /readyz is 200 while the upstream is live', async () => {
    const res = await get(main.app, '/readyz');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ready', upstream: 'live', source: 'live' });
  });
});

describe('proxy: GET /api/history (against a local fake Twelve Data)', () => {
  const url = (q: string) => `/api/history?${q}`;

  it('returns oldest-first columnar JSON, with no volume column for crypto', async () => {
    const res = await get(main.app, url('symbol=BTC/USD&interval=1m&limit=50'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    const body = res.json();
    expect(body).toMatchObject({ symbol: 'BTC/USD', interval: '1m', source: 'live', stale: false, more: true });
    expect(body.t).toHaveLength(50);
    expect(body.t.every((t: number, i: number) => i === 0 || t - body.t[i - 1] === 60)).toBe(true);
    expect([body.o, body.h, body.l, body.c].every((a: number[]) => a.length === 50)).toBe(true);
    expect('v' in body).toBe(false);
    const call = fake.restCalls.at(-1)!;
    expect(Object.fromEntries(call.searchParams)).toMatchObject({ symbol: 'BTC/USD', interval: '1min', outputsize: '50', timezone: 'UTC', apikey: KEY });
  });

  it('serves a repeat request from the cache (no second upstream call)', async () => {
    const query = url('symbol=ETH/USD&interval=5m&limit=20');
    const before = fake.restCalls.length;
    const first = await get(main.app, query);
    const second = await get(main.app, query);
    expect(fake.restCalls.length).toBe(before + 1);
    expect([first.json().source, second.json().source]).toEqual(['live', 'cache']);
    expect(second.json().t).toEqual(first.json().t);
  });

  it('supports ETag: If-None-Match gets an empty 304', async () => {
    const query = url('symbol=EUR/USD&interval=15m&limit=10');
    const first = await get(main.app, query);
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    const again = await get(main.app, query, { 'if-none-match': etag });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    expect(again.headers.etag).toBe(etag);
    const weak = await get(main.app, query, { 'if-none-match': `W/${etag}, "other"` });
    expect(weak.statusCode).toBe(304);
    const different = await get(main.app, query, { 'if-none-match': '"something-else"' });
    expect(different.statusCode).toBe(200);
  });

  it('compresses with gzip when the client accepts it', async () => {
    const res = await main.app.inject({ method: 'GET', url: url('symbol=BTC/USD&interval=1m&limit=50'), headers: { 'accept-encoding': 'gzip' } });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(res.rawPayload).toString()).t).toHaveLength(50);
  });

  it('SINGLE-FLIGHT: 20 concurrent identical requests make exactly one upstream call', async () => {
    fake.restDelayMs = 40; // keep the first call in flight while the others arrive
    const before = fake.restCalls.length;
    const results = await Promise.all(Array.from({ length: 20 }, () => get(main.app, url('symbol=BTC/USD&interval=1h&limit=30'))));
    fake.restDelayMs = 0;
    expect(fake.restCalls.length).toBe(before + 1);
    expect(results.map((r) => r.statusCode)).toEqual(Array(20).fill(200));
    expect(new Set(results.map((r) => r.headers.etag)).size).toBe(1);
  });

  it('pages older data with `end`, strictly before it', async () => {
    const end = Date.UTC(2026, 11, 13, 8, 0, 0) / 1000;
    const res = await get(main.app, url(`symbol=BTC/USD&interval=1m&limit=100&end=${end}`));
    const body = res.json();
    expect(body.t.every((t: number) => t < end)).toBe(true);
    expect(body.t.at(-1)).toBe(end - 60);
    expect(String(fake.restCalls.at(-1)!.searchParams.get('end_date'))).toBe('2026-12-13 07:59:59');
    expect(res.headers['cache-control']).toContain('max-age');
  });

  it('maps an upstream 429-in-200 to 503 + Retry-After with the uniform error body', async () => {
    fake.restMode = 'rate-limited';
    const res = await get(main.app, url('symbol=AAPL&interval=1d&limit=10'));
    fake.restMode = 'ok';
    expect(res.statusCode).toBe(503);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.json()).toEqual({ error: { code: 'upstream_rate_limited', message: 'Upstream rate limit reached, try again shortly' } });
  });

  it('keeps serving a cached answer while the upstream is rate limited', async () => {
    const query = url('symbol=BTC/USD&interval=1m&limit=50');
    fake.restMode = 'rate-limited';
    const res = await get(main.app, query);
    fake.restMode = 'ok';
    expect(res.statusCode).toBe(200);
    expect(res.json().source).toBe('cache');
  });

  it('maps an upstream 400-in-200 to 400 without echoing the upstream text', async () => {
    fake.restMode = 'bad-request';
    const res = await get(main.app, url('symbol=MSFT&interval=1d&limit=10'));
    fake.restMode = 'ok';
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('upstream_rejected');
    expect(res.body).not.toContain('upstream said');
  });

  it.each([
    ['missing symbol', 'interval=1m'],
    ['missing interval', 'symbol=BTC/USD'],
    ['unknown interval', 'symbol=BTC/USD&interval=2m'],
    ['limit too small', 'symbol=BTC/USD&interval=1m&limit=0'],
    ['limit too large', 'symbol=BTC/USD&interval=1m&limit=5001'],
    ['limit not a number', 'symbol=BTC/USD&interval=1m&limit=abc'],
    ['limit fractional', 'symbol=BTC/USD&interval=1m&limit=1.5'],
    ['end not a number', 'symbol=BTC/USD&interval=1m&end=yesterday'],
    ['negative end', 'symbol=BTC/USD&interval=1m&end=-5'],
    ['bad symbol', 'symbol=../../etc/passwd&interval=1m'],
    ['symbol too long', `symbol=${'A'.repeat(40)}&interval=1m`],
    ['unknown parameter', 'symbol=BTC/USD&interval=1m&apikey=hacker'],
    ['repeated parameter', 'symbol=BTC/USD&symbol=ETH/USD&interval=1m'],
  ])('rejects invalid params with the uniform 400 body: %s', async (_name, query) => {
    const before = fake.restCalls.length;
    const res = await get(main.app, url(query));
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error.code).toBe('invalid_query');
    expect(typeof body.error.message).toBe('string');
    expect(res.body).not.toContain('hacker');
    expect(fake.restCalls.length).toBe(before); // validation happens before any upstream call
  });
});

describe('proxy: limits, allowlist and chaos (strict instance)', () => {
  let strict: Awaited<ReturnType<typeof startApp>>;
  beforeAll(async () => {
    strict = await startApp({ ENABLE_CHAOS: '1', MAX_WS_PER_IP: '3', MAX_SUBS_PER_CONNECTION: '2', RATE_LIMIT_PER_MIN: '3', SYMBOL_ALLOWLIST: 'XRP/USD,ADA/USD,DOT/USD,BTC/USD' });
    await fake.waitFor(() => fake.sockets.length >= 2);
  });

  it('caps subscriptions per connection and enforces the symbol allowlist', async () => {
    const client = await Client.open(strict.wsUrl);
    client.send({ type: 'subscribe', symbols: ['XRP/USD', 'ADA/USD', 'DOT/USD'] });
    expect((await client.waitFor((m) => m.type === 'error')).code).toBe('client_limit');
    client.send({ type: 'subscribe', symbols: ['AAPL'] });
    expect((await client.waitFor((m) => m.code === 'symbol_not_allowed')).message).toContain('AAPL');
    client.send({ type: 'subscribe', symbols: ['no way!'] });
    const invalid = await client.waitFor((m) => m.code === 'invalid_symbol');
    expect(invalid.message).toBe('Invalid symbol'); // the bad input is not echoed back
    client.close();
  });

  it('caps WebSocket connections per IP', async () => {
    const open = [await Client.open(strict.wsUrl), await Client.open(strict.wsUrl), await Client.open(strict.wsUrl)];
    expect(await upgradeStatus(strict.wsUrl)).toBe(429);
    open[0]!.close();
    await sleep(100);
    const again = await Client.open(strict.wsUrl); // a slot was freed
    again.close();
    open.slice(1).forEach((c) => c.close());
    await sleep(50);
  });

  it('rate-limits REST per IP with the uniform error body and Retry-After', async () => {
    const statuses: number[] = [];
    let limited: Awaited<ReturnType<typeof get>> | undefined;
    for (let i = 0; i < 5; i++) {
      const res = await get(strict.app, '/api/history?symbol=BTC/USD&interval=1m&limit=5');
      statuses.push(res.statusCode);
      if (res.statusCode === 429) limited = res;
    }
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(limited!.json()).toMatchObject({ error: { code: 'rate_limited' } });
    expect(Number(limited!.headers['retry-after'])).toBeGreaterThan(0);
    expect((await get(strict.app, '/healthz')).statusCode).toBe(200); // only the API routes are limited
  });

  it('answers 403 for a history request outside the allowlist', async () => {
    const instance = await startApp({ SYMBOL_ALLOWLIST: 'BTC/USD' });
    const res = await get(instance.app, '/api/history?symbol=AAPL&interval=1d');
    expect([res.statusCode, res.json().error.code]).toEqual([403, 'symbol_not_allowed']);
  });

  it('chaos: duplicates resend each tick with the same seq, only to the client that asked', async () => {
    const chaotic = await Client.open(strict.wsUrl);
    const calm = await Client.open(strict.wsUrl);
    for (const c of [chaotic, calm]) c.send({ type: 'subscribe', symbols: ['XRP/USD'] });
    await fake.waitFor(() => fake.subscribes().some((s) => s.symbols.includes('XRP/USD')));
    chaotic.send({ type: 'chaos', mode: 'duplicates' });
    await sleep(30);
    fake.tick('XRP/USD', 0.5);
    await calm.waitFor((m) => m.type === 'tick');
    await chaotic.waitFor(() => chaotic.ticks().length >= 2);
    expect(chaotic.ticks().map((t) => t.seq)).toEqual(Array(2).fill(calm.ticks()[0]!.seq));
    expect(calm.ticks()).toHaveLength(1);
    chaotic.close();
    calm.close();
  });

  it('chaos: disconnect closes that client socket once (the client should reconnect and resync)', async () => {
    const client = await Client.open(strict.wsUrl);
    client.send({ type: 'chaos', mode: 'disconnect' });
    expect(await client.waitForClose()).toBe(1012);
  });

  it('closes every socket gracefully (1001) on shutdown, quickly', async () => {
    const instance = await startApp({});
    const client = await Client.open(instance.wsUrl);
    await client.waitFor((m) => m.type === 'hello');
    const started = Date.now();
    await instance.app.close();
    expect(await client.waitForClose()).toBe(1001);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('proxy: replay mode and readiness', () => {
  it('boots without an API key in replay mode and says so', async () => {
    const instance = await startApp({}, {}, null); // no key at all
    const client = await Client.open(instance.wsUrl);
    expect(await client.waitFor((m) => m.type === 'hello')).toMatchObject({ source: 'replay' });
    expect(await client.waitFor((m) => m.type === 'status')).toMatchObject({ upstream: 'live', source: 'replay' });
    expect((await get(instance.app, '/readyz')).statusCode).toBe(200);
    const history = (await get(instance.app, '/api/history?symbol=AAPL&interval=1m&limit=20')).json();
    expect(history).toMatchObject({ symbol: 'AAPL', source: 'replay', stale: false, more: true });
    expect(history.v).toHaveLength(20); // stocks have volume
    const crypto = (await get(instance.app, '/api/history?symbol=BTC/USD&interval=1m&limit=20')).json();
    expect('v' in crypto).toBe(false);
    client.close();
  });

  it('FEED_MODE=replay forces the simulation even when a key is configured', async () => {
    const instance = await startApp({ FEED_MODE: 'replay' });
    const client = await Client.open(instance.wsUrl);
    expect((await client.waitFor((m) => m.type === 'hello')).source).toBe('replay');
    client.close();
  });

  it('GET /readyz is 503 while the upstream cannot be reached', async () => {
    const instance = await startApp({}, { upstream: { wsUrl: 'ws://127.0.0.1:1/v1/quotes/price', restBase: fake.restBase, feed: { backoffBaseMs: 20, backoffCapMs: 60 } } });
    await sleep(150);
    const res = await get(instance.app, '/readyz');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: 'not_ready', source: 'live' });
    expect(res.json().upstream).not.toBe('live');
  });
});

describe('proxy: the API key never leaks', () => {
  it('is sent upstream (so this test is not vacuous) but appears in no log line, response, header or error', () => {
    expect(fake.restCalls.length).toBeGreaterThan(5);
    expect(fake.restCalls.every((call) => call.searchParams.get('apikey') === KEY)).toBe(true);
    expect(fake.rejectedKeys).toBe(0);
    expect(logs.length).toBeGreaterThan(0);
    expect(seen.length).toBeGreaterThan(50);
    expect(logs.join('\n')).not.toContain(KEY);
    expect(seen.join('\n')).not.toContain(KEY);
    expect(logs.join('\n')).not.toMatch(/apikey=(?!\*\*\*)/i);
  });
});
