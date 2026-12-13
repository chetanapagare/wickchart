// Probes the Twelve Data feed with the key from the environment. Never prints the key.
// Usage (from the repo root):
//   node --env-file=.env scripts/probe-feed.mjs [--seconds=30] [--symbols=BTC/USD,ETH/USD]
// Needs Node >= 22 (global fetch and WebSocket). No dependencies.
// Writes fixtures to tests/fixtures/ for the Replay source and unit tests.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = process.env.TWELVE_DATA_API_KEY;
if (!KEY) {
  console.error('TWELVE_DATA_API_KEY is not set. Run: node --env-file=.env scripts/probe-feed.mjs');
  process.exit(1);
}

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...rest] = a.replace(/^--/, '').split('=');
    return [k, rest.length ? rest.join('=') : 'true'];
  }),
);
const SECONDS = Number(args.seconds ?? 30);
const SYMBOLS = String(args.symbols ?? 'BTC/USD,ETH/USD,EUR/USD,AAPL');
const WS_ONLY = args['ws-only'] === 'true'; // skip the REST calls (saves credits when re-running)
const FIXTURES = args.out ? String(args.out) : join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures');
mkdirSync(FIXTURES, { recursive: true });

// Every string that leaves this script goes through redact().
const redact = (s) => String(s).split(KEY).join('<KEY>');
const show = (label, value) =>
  console.log(`\n== ${label} ==\n${redact(typeof value === 'string' ? value : JSON.stringify(value, null, 2))}`);
const save = (name, text) => writeFileSync(join(FIXTURES, name), redact(text));

// Make any crash visible (the first run once exited with code 1 and no message).
process.on('unhandledRejection', (e) => { console.error('unhandled rejection:', redact(e?.stack ?? e)); process.exit(1); });
process.on('uncaughtException', (e) => { console.error('uncaught exception:', redact(e?.stack ?? e)); process.exit(1); });

const quantile = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
};

async function rest(path, params) {
  const url = new URL(`https://api.twelvedata.com${path}`);
  for (const [k, v] of Object.entries({ ...params, apikey: KEY })) url.searchParams.set(k, String(v));
  const t0 = performance.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* non-JSON */ }
    return {
      status: res.status,
      ms: Math.round(performance.now() - t0),
      bytes: text.length,
      creditsUsed: res.headers.get('api-credits-used'),
      creditsLeft: res.headers.get('api-credits-left'),
      body,
    };
  } catch (err) {
    return { status: 0, ms: Math.round(performance.now() - t0), error: redact(err?.message ?? err) };
  }
}

console.log(`node ${process.version} | symbols: ${SYMBOLS} | ws window: ${SECONDS}s`);

// ---- 1. Plan and credits ---------------------------------------------------
if (!WS_ONLY) {
const usage = await rest('/api_usage', {});
show('api_usage', usage);

// ---- 2. History shape (costs 1 credit) -------------------------------------
const ts = await rest('/time_series', { symbol: 'BTC/USD', interval: '1min', outputsize: 5000, timezone: 'UTC' });
const values = ts.body?.values;
if (Array.isArray(values) && values.length) {
  show('time_series BTC/USD 1min', {
    status: ts.status, ms: ts.ms, bytes: ts.bytes, creditsUsed: ts.creditsUsed, creditsLeft: ts.creditsLeft,
    meta: ts.body.meta,
    rows: values.length,
    firstRow: values[0],
    lastRow: values[values.length - 1],
    order: values[0].datetime > values[values.length - 1].datetime ? 'newest-first' : 'oldest-first',
    rowKeys: Object.keys(values[0]),
    hasVolume: 'volume' in values[0],
    // crypto is 24/7, so any bar-to-bar spacing other than 60s is a data gap
    gaps: values.slice(1).filter((v, i) => Math.abs(Date.parse(`${values[i].datetime}Z`) - Date.parse(`${v.datetime}Z`)) !== 60_000).length,
  });
  save('time_series_btcusd_1min.json', JSON.stringify({ meta: ts.body.meta, values: values.slice(0, 200), status: ts.body.status }, null, 2));
} else {
  show('time_series FAILED', { status: ts.status, error: ts.error, body: ts.body });
}
} // end if (!WS_ONLY)

// ---- 3. WebSocket tick stream ----------------------------------------------
const ticks = [];
const events = [];
const wsInfo = { openMs: null, closed: null };

await new Promise((resolve) => {
  const t0 = Date.now();
  let hb;
  let done = false;
  const finish = (reason) => {
    if (done) return;
    done = true;
    clearInterval(hb);
    clearTimeout(runTimer);
    clearTimeout(openTimer);
    try { ws.close(); } catch { /* already closed */ }
    wsInfo.closed = reason;
    resolve();
  };
  const ws = new WebSocket(`wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(KEY)}`);
  const openTimer = setTimeout(() => finish('no open within 10s'), 10_000);
  const runTimer = setTimeout(() => finish(`ran ${SECONDS}s as planned`), SECONDS * 1000);

  ws.addEventListener('open', () => {
    clearTimeout(openTimer);
    wsInfo.openMs = Date.now() - t0;
    ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: SYMBOLS } }));
    hb = setInterval(() => ws.send(JSON.stringify({ action: 'heartbeat' })), 10_000);
  });
  ws.addEventListener('message', (ev) => {
    const recvMs = Date.now();
    let msg;
    try { msg = JSON.parse(ev.data); } catch { events.push({ recvMs, raw: redact(String(ev.data).slice(0, 200)) }); return; }
    if (msg.event === 'price') ticks.push({ recvMs, msg });
    else events.push({ recvMs, msg });
  });
  ws.addEventListener('error', () => events.push({ recvMs: Date.now(), error: 'websocket error event' }));
  ws.addEventListener('close', (ev) => finish(`closed by peer code=${ev.code} reason=${ev.reason || '-'}`));
});

const per = {};
for (const { recvMs, msg } of ticks) {
  const s = (per[msg.symbol] ??= {
    n: 0, gapsMs: [], latencyMs: [], keys: new Set(), exchange: msg.exchange, type: msg.type,
    outOfOrder: 0, sameTimestamp: 0, exactDuplicates: 0, prev: null, first: msg, last: msg,
  });
  s.n += 1;
  s.last = msg;
  Object.keys(msg).forEach((k) => s.keys.add(k));
  const tsMs = msg.timestamp > 1e12 ? msg.timestamp : msg.timestamp * 1000;
  s.latencyMs.push(recvMs - tsMs);
  if (s.prev) {
    if (msg.timestamp < s.prev.timestamp) s.outOfOrder += 1;
    if (msg.timestamp === s.prev.timestamp) s.sameTimestamp += 1;
    if (msg.timestamp === s.prev.timestamp && msg.price === s.prev.price) s.exactDuplicates += 1;
    s.gapsMs.push(recvMs - s.prevRecv);
  }
  s.prev = msg;
  s.prevRecv = recvMs;
}

const perSummary = Object.fromEntries(
  Object.entries(per).map(([sym, s]) => [sym, {
    ticks: s.n,
    ratePerSec: +(s.n / SECONDS).toFixed(2),
    exchange: s.exchange,
    type: s.type,
    fields: [...s.keys],
    timestampUnit: s.first.timestamp > 1e12 ? 'epoch ms' : 'epoch seconds',
    firstTick: { timestamp: s.first.timestamp, price: s.first.price },
    lastTick: { timestamp: s.last.timestamp, price: s.last.price },
    arrivalGapMs: { p50: quantile(s.gapsMs, 0.5), p95: quantile(s.gapsMs, 0.95), max: quantile(s.gapsMs, 1) },
    latencyMsVsLocalClock: { p50: quantile(s.latencyMs, 0.5), p95: quantile(s.latencyMs, 0.95), note: 'includes local clock skew' },
    outOfOrder: s.outOfOrder,
    sameTimestampAsPrevious: s.sameTimestamp,
    exactDuplicates: s.exactDuplicates,
  }]),
);

show('websocket', {
  openMs: wsInfo.openMs,
  ended: wsInfo.closed,
  priceTicksTotal: ticks.length,
  otherEvents: events.length,
  perSymbol: perSummary,
});
show('websocket non-price events (first 10)', events.slice(0, 10));

if (ticks.length) {
  save('ticks.ndjson', ticks.map(({ recvMs, msg }) => JSON.stringify({ recvMs, ...msg })).join('\n') + '\n');
}
save('ws_events.json', JSON.stringify(events, null, 2));
console.log(`\nfixtures written to ${FIXTURES}`);
