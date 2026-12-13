# Proxy (server/)

A thin Node proxy. It holds the Twelve Data key, keeps ONE upstream WebSocket, fans ticks out to many browser clients,
and serves cached history. It never builds candles (the chart core does that).

```
browser ── WS /ws ───────────► gateway ─► hub ─► FeedSource ─► Twelve Data WS   (or the built-in simulator)
        └─ GET /api/history ─► route ─► HistoryService ─► cache ─► Twelve Data /time_series (or generated history)
```

| File | Job |
|---|---|
| `server/feed/types.ts` | `FeedSource` interface: `start/stop`, `subscribe/unsubscribe(symbols)`, events `tick {symbol,timeMs,price}` and `status` |
| `server/feed/twelvedata.ts` | the real upstream socket: batched subscribes, heartbeat, backoff + jitter, resubscribe-all, event budget |
| `server/feed/replay.ts` | seeded random-walk simulator (one tick per second per symbol) |
| `server/hub.ts` | ref-counted subscriptions, grace period, caps, `seq`/`rt`/`sid`, tick ring buffer, resync, slow-client handling |
| `server/gateway.ts`, `server/protocol.ts` | `WS /ws`: upgrade checks, zod-validated messages, liveness pings |
| `server/chaos.ts` | per-client fault injection (demo only, `ENABLE_CHAOS=1`) |
| `server/history.ts` | cache + single-flight + credit budget + circuit breaker + retries around `/time_series` |
| `server/history-normalize.ts`, `server/history-replay.ts` | Twelve Data body to oldest-first columns; deterministic synthetic history |
| `server/routes.ts` | `GET /api/history`, `GET /readyz` |
| `server/settings.ts` | the tunables below (`server/config.ts` keeps port, log level, key) |

## Feed mode

* `FEED_MODE=replay`, or no `TWELVE_DATA_API_KEY`: simulated ticks and history; the server still boots and demos.
  `hello` and `status` carry `source: "replay"` so the UI can say SIMULATED.
* Otherwise `source: "live"`.
* Simulated ticks continue from the last close the history route served for that symbol, else from a table
  (BTC/USD 48000, ETH/USD 1500, EUR/USD 1.08, AAPL 190), else 100. Same `REPLAY_SEED`, same ticks. Like the real feed,
  the tick time is rounded down to the minute.

## WebSocket protocol (`/ws`, JSON text frames)

Client to server (every message is validated with zod `.strict()`; unknown fields or types are rejected):

| Message | Notes |
|---|---|
| `{type:"subscribe", symbols:[...]}` | 1..50 symbols per message. Symbols are upper-cased. |
| `{type:"unsubscribe", symbols:[...]}` | |
| `{type:"resync", symbol, sid, sinceSeq}` | `sid` from `hello`, `sinceSeq` = last seq the client applied |
| `{type:"ping", t0}` | for clock offset and latency |
| `{type:"chaos", mode}` | `off\|duplicates\|reorder\|gaps\|disconnect\|slow`; refused unless `ENABLE_CHAOS=1` |

Server to client:

| Message | Notes |
|---|---|
| `{type:"hello", sid, serverTime, source}` | on connect. `sid` is random per proxy start. |
| `{type:"status", upstream, source}` | `upstream` is `live\|reconnecting\|down`. Sent after `hello` and on every change. |
| `{type:"tick", s, t, p, seq, rt}` | `t` source time (epoch ms, minute-rounded by Twelve Data), `p` price, **no volume**. `seq` is one global counter, strictly increasing, starting at 1 per proxy run. `rt` is the proxy receive time (epoch ms). |
| `{type:"resync", symbol, ticks:[{t,p,seq,rt}]}` | when `sid` matches and the buffer still covers everything after `sinceSeq` |
| `{type:"refetch", symbol}` | otherwise (other `sid`, `sinceSeq` evicted or in the future, unknown symbol): reload history |
| `{type:"pong", t0, serverNow}` | |
| `{type:"error", code, message}` | generic text only. Codes: `invalid_json`, `invalid_message`, `too_large`, `invalid_symbol`, `symbol_not_allowed`, `client_limit`, `upstream_limit`, `chaos_disabled` |

Ring buffer: per symbol, about 15 minutes and at most 2000 ticks. It remembers the newest evicted `seq`; a resync is
answered completely iff `sinceSeq` is at least that. Ticks the proxy never received (upstream outage) cannot be replayed.

Slow clients: if a socket has more than 64 KiB queued, that client's ticks are held (only the latest per symbol) and
flushed in `seq` order when it drains. Other clients are unaffected and memory stays bounded.

## REST

`GET /api/history?symbol=&interval=&end=&limit=`

* `symbol` matches `^[A-Za-z0-9]{1,15}([/.:_-][A-Za-z0-9]{1,15})?$`; `interval` is `1m|5m|15m|1h|1d`;
  `limit` 1..5000 (default 500); `end` (optional, epoch seconds) returns only bars that start **before** it, to page older data.
  Unknown parameters are rejected.
* Body, oldest first: `{symbol, interval, source:"live"|"replay"|"cache", stale, more, t:[], o:[], h:[], l:[], c:[], v?:[]}`.
  `v` exists only when the upstream bars had volume (stocks yes, crypto and forex no). `more` is true when exactly `limit` bars came back.
  `stale: true` means an expired cache entry was served because the upstream could not be used.
* `ETag` and `If-None-Match` (304). gzip or brotli. `Cache-Control`: `no-cache` (newest page), `public, max-age=60` (pages with `end`), `no-store` (stale).
* Errors: `{"error":{"code","message"}}`. 400 `invalid_query`, 403 `symbol_not_allowed`, 404 `not_found`, 429 `rate_limited`,
  503 `upstream_rate_limited | rate_limited | upstream_unavailable` (all with `Retry-After`), 502 `upstream_error`.
  Twelve Data reports errors as `{"code":429,...}` inside an HTTP 200 body; the code is mapped, the upstream text is never forwarded.

Upstream policy: 8 s timeout, at most 2 retries (exponential backoff + jitter) for timeouts, network errors and 5xx;
circuit breaker (5 consecutive failures opens it for 30 s, then one half-open probe); credit budget (burst 100, refill 8/s);
single-flight (concurrent identical requests share one upstream call). Cache: LRU (`HISTORY_CACHE_MAX`) with TTL per interval
(1m 10 s, 5m 30 s, 15m 60 s, 1h 120 s, 1d 600 s; pages with `end` get 10x).

`GET /readyz`: 200 when the feed is live (the simulator counts), 503 otherwise. `GET /healthz` is unchanged.

## Limits (all per proxy process)

| Limit | Default | Where |
|---|---|---|
| Upstream symbols | 50 (`MAX_UPSTREAM_SYMBOLS`) | hub |
| Subscriptions per connection | 20 (`MAX_SUBS_PER_CONNECTION`) | hub |
| WebSocket connections per IP | 20 (`MAX_WS_PER_IP`) | gateway |
| Inbound WebSocket message | 8 KB (oversize closes with 1009), binary frames ignored | gateway |
| Client messages per connection | burst 40, 10 per second | gateway |
| Unsubscribe grace period | 30 s (`UNSUBSCRIBE_GRACE_MS`) | hub |
| REST requests per IP | 120 per minute (`RATE_LIMIT_PER_MIN`), `/api/*` only | @fastify/rate-limit |
| Twelve Data client events | at most 90 in any 60 s (their limit is 100/min incl. heartbeats): burst 30, refill 1 per second; excess subscribes are deferred, never dropped | feed |
| Liveness | ping every 15 s; terminated after 2 missed | gateway |

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `TWELVE_DATA_API_KEY` | none | 32 hex characters. Only in the environment, never logged, never sent to a client. Missing: replay mode. |
| `FEED_MODE` | auto | `live` or `replay`. `replay` forces the simulation. |
| `MAX_UPSTREAM_SYMBOLS` | 50 | |
| `MAX_SUBS_PER_CONNECTION` | 20 | |
| `MAX_WS_PER_IP` | 20 | |
| `UNSUBSCRIBE_GRACE_MS` | 30000 | |
| `RATE_LIMIT_PER_MIN` | 120 | |
| `HISTORY_CACHE_MAX` | 200 | LRU entries |
| `SYMBOL_ALLOWLIST` | none | comma separated, case-insensitive; applies to WS and REST |
| `ALLOWED_ORIGINS` | none | comma separated, e.g. `https://app.example`. Same host and no-Origin clients are always allowed. |
| `ENABLE_CHAOS` | `0` | `1` enables the per-client `chaos` message |
| `TRUST_PROXY_HOPS` | 1 in production, else 0 | reverse proxies in front (Render: 1); client IP is taken from the last `X-Forwarded-For` entry |
| `REPLAY_SEED` | 42 | seed of the simulator |

Existing: `PORT`, `HOST`, `NODE_ENV`, `LOG_LEVEL`.

## Security notes

* The key is only in `process.env` and in the upstream URL/requests. Every log line goes through `redactingLogger`
  (replaces `apikey=...` by `apikey=***` and the exact key by `***`); error messages sent to clients are ours, never upstream text.
* Errors to clients are generic; the Fastify error handler returns `{"error":{"code","message"}}` without stack traces.
* WebSocket `Origin` check against the page host plus `ALLOWED_ORIGINS` (protects browsers against cross-site WebSocket hijacking).
  Clients that send no Origin (curl, scripts) are allowed: the Origin header is not authentication.
* Single instance, in-process cache and buffers (L9). Scaling out needs a shared cache and pub/sub (Redis).

## Testing

```
npx vitest run tests/unit/server tests/integration     # about 220 tests, a few seconds
npm run typecheck
```

* Unit tests use an injected `FakeClock` (time moves only when a test says so): hub, ring buffer, feed (fake socket), cache,
  token bucket, circuit breaker, history normaliser, history service, replay determinism, protocol validation, chaos, redaction.
* `tests/integration/proxy.test.ts` starts a fake Twelve Data on localhost (`tests/integration/fake-twelvedata.ts`: an http
  server for REST and a `ws` server for the stream, ephemeral ports) and drives the real proxy over real sockets. The real
  service is never contacted by tests.
* Manual run without a key (simulated): `npm run dev`, then open the demo or `curl "localhost:8080/api/history?symbol=BTC/USD&interval=1m&limit=5"`.
  With a key: put it in `.env` (`TWELVE_DATA_API_KEY=...`); `.env` is git-ignored.
