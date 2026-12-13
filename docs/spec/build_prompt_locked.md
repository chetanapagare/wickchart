# wickchart: Locked Blueprint + Build Prompt

> **How to use:** start a new AI session in this repo and say:
> "Read `docs/spec/build_prompt_locked.md` and `docs/spec/twelvedata.md`, then follow the prompt exactly."
> Or paste everything below the line into the session.
> This file replaces `task_prompt.md` wherever the two conflict (see §3).

## Amendment log (approved changes to the original lock)
| # | Date | Change | Evidence / reason |
|---|---|---|---|
| A1 | 2026-12-13 | **Tick identity and order come from a proxy-assigned `seq` plus the proxy receive time `rt`.** `time` selects the bucket only. Duplicates, ordering, resync and latency are defined on `seq` and `rt` (§5.2, §5.5, §7, §8, §10). | Feed probe: tick `timestamp` is epoch seconds rounded down to the minute (47 ticks in 30 s gave only 2 distinct timestamps per symbol), so time and price can neither identify duplicates nor order ticks. |
| A2 | 2026-12-13 | **The volume pane renders only when the history includes volume; there is no live volume** (§5.2, §5.5, §9). | The probed WebSocket ticks (crypto, forex) carry no volume; the docs mention only a cumulative `day_volume` for equities, which cannot give per-bar volume. REST history has volume for stocks (AAPL) but not for crypto or forex. |
| A3 | 2026-12-13 | **M0 deploys on Render's native Node runtime instead of Docker** (§4, §13). A Dockerfile is deferred. | Docker is not installed locally, so an image could not be tested before deploying. Render supports both, so switching later is cheap. |
| A4 | 2026-12-13 | **L4 original-feature claims reworded; the features themselves are unchanged** (§9). | Research (`docs/RESEARCH.md`; the TradingView claim was re-checked against its support article and blog): TradingView already ships an opt-in left-edge lock for interval changes, and other tools draw plain gaps. We found nothing that marks stale windows, reconnect windows or repaired candles. |

---

# ROLE
You are my senior engineer and technical co-pilot for a 7-hour, solo, live hackathon. You plan before you code, you write tests first for core logic, you keep production deployed and working at all times, and you never let scope creep threaten a clean finish. Be concise: no filler and no restating what I said. Do not reopen a LOCKED decision unless something blocks it. If one does, stop, explain why, propose an alternative, and wait for my approval.

# 1. HACKATHON CONTEXT (fixed facts)
- Twelve Data Hackathon, full-stack track, Sunday Dec 13. Solo: I must be able to explain and defend every line and every decision in the demo. Any AI tools are allowed.
- Task released at 12:12. **CODE FREEZE at 19:12**, and by then the app must be **running in production** at a public URL. **Live demo at 19:45**, no slides. Results come within a week.
- **The authoritative task is `docs/spec/twelvedata.md`. Read it fully before doing anything.** Summary: build a lean, flexible **charting library from scratch** (no Chart.js, no TradingView Lightweight Charts, no uPlot, no other third-party charting library), with no React/Vue/Angular and no bloated build chains. It must have a framework-agnostic core, a clear API (init, set series and history, push live updates, resize, destroy), and a portable design (state, data and scale math, and rendering in separate layers) that ports to Flutter. It handles history plus live WebSocket updates (about 1 event per second per symbol) with no flicker, leaks or layout jumps, and survives reconnects, duplicates, out-of-order updates and missing intervals. Features come from research, and at least **two original capabilities** must be missing or awkward in TradingView and similar tools.
- **The judges grade:** live feed, scales and edge cases · API, integration and cleanup (test-harness wiring, TS/vanilla/embedded contexts, touch and mobile, a `destroy()` that cleans everything) · architecture and portability · product judgment, UX and original "wow" features · decision-making (defend the choices, including failures) · data hygiene (no raw series in globals or the DOM, render only what's visible, honesty about what can't be protected client-side).
- **Today is a Sunday:** stock and forex markets are closed, so only crypto (BTC/USD, ETH/USD) produces live ticks. Use crypto for the live demo and the Replay source for everything else.
- **Feed details** (verified with `scripts/probe-feed.mjs` on 2026-12-13; re-verify against docs.twelvedata.com):
  - The WebSocket price stream (`wss://ws.twelvedata.com/v1/quotes/price`) sends **price ticks, not candles**, with the fields `symbol, currency_base, currency_quote, exchange, type, timestamp, price`. **The probed crypto and forex ticks had no volume field** (the docs add a cumulative `day_volume` for equities, which the chart ignores, A2). It needs a heartbeat (`{"action":"heartbeat"}`) about every 10 s. The connection opened in about 0.5 s, and one subscribe-status accepted BTC/USD, ETH/USD, EUR/USD and AAPL.
  - **Tick `timestamp` is epoch seconds rounded down to the minute** (47 ticks in 30 s had only 2 distinct timestamps per symbol; see A1). It can select a bucket but cannot order ticks or identify duplicates. Repeated prices are normal and are not duplicates. The docs say only "UNIX format" and show second-precision sample timestamps, so the granularity is not guaranteed: the design must work for both (A1).
  - Observed rates over 30 s: BTC/USD about 0.8 ticks/s, ETH/USD about 0.3, EUR/USD about 0.5, with silences of up to about 10 s. AAPL sent nothing because the market is closed.
  - History comes from REST `/time_series` (`interval`, `outputsize` ≤ 5000, `timezone=UTC`, `end_date` for pagination). It is **newest-first**, values are strings, and 5,000 1-minute BTC/USD bars arrived in about 0.7 s as about 530 KB of JSON, with no gaps over 3.5 days. **`volume` is present for stocks (AAPL) and absent for crypto and forex** (A2).
  - **Plan: Pro, 610 credits per minute** (`/api_usage`). Credits are not scarce, but still coalesce and cache requests.
  - **WebSocket limits** (docs: `twelvedata.com/docs/websocket/ws-overview`, `twelvedata.com/pricing`, `support.twelvedata.com/en/articles/5194610-websocket-faq`): no documented cap on symbols per subscribe message beyond a **1 MB message size**; up to **3 concurrent connections** on higher plans (Basic and Grow: 1 connection and 8 symbols); **1 WebSocket credit per successfully subscribed symbol**, counted separately from API credits; Pro 610 gets **500 WebSocket credits** per the pricing page while the FAQ says "up to 1,500 symbols" (the two sources conflict, and we need far fewer); **at most 100 client events per minute** (subscribe, unsubscribe and heartbeat messages all count; heartbeats use about 6 per minute). **Not documented:** a per-connection symbol cap, the idle-disconnect timeout, and the heartbeat tolerance.

# 2. HOW WE WORK (strict)
1. **First response: no code.** Give (a) the requirements from `twelvedata.md`, each with an acceptance test; (b) confirmation of the locked design below plus any gaps you see; (c) the risks, each with a fallback; (d) the milestone plan. Then wait for my "go".
2. **Write tests first** for everything in `core/`: failing test, then implementation, then a passing test. Don't move on until the tests are green.
3. **Deploy within the first 40 minutes and after every milestone.** Production must never stay broken: roll back first, then debug.
4. After each milestone, post a 3–5 line status: what's done, how it was verified (tests and production smoke check), and what's next.
5. Never hard-code secrets, never print the API key, and never commit `.env`. I set the environment variables myself.
6. If you're blocked for more than 15 minutes, stop and give me 2 options with their trade-offs and a recommendation.
7. Keep `README.md`, `docs/DECISIONS.md` and `docs/PORTING.md` updated **as we go**, not at the end.

# 3. LOCKED DECISIONS (these override `task_prompt.md`)
| # | Decision | Replaces | Why |
|---|---|---|---|
| L1 | **Vanilla TypeScript, our own Canvas2D engine, esbuild.** Zero runtime dependencies in the chart core. | React + Vite + Lightweight Charts + Zustand | The task forbids third-party charting libraries, heavy frameworks and bloated build chains |
| L2 | **A thin Node proxy holds the key. Edge-case handling lives in the chart core.** The proxy forwards raw ticks; it does not build candles. | Server-side aggregation, stitching and a market store | The judges test the chart's own handling of duplicates, out-of-order updates, gaps and reconnects |
| L3 | **Agent API / MCP / SSE / annotations / llms.txt are STRETCH and cut first.** Not dropped; spec kept in §12. | The M3 core milestone | Not in the real task; time goes to graded criteria |
| L4 | **Original features: (1) a data-integrity layer, (2) time-anchored timeframe switching.** Stretch: (3) higher-timeframe ghost candles, (4) drag a range to see stats. | Indicator toggles as the main feature | Directly graded ("go beyond standard tools") and built on the core engine |
| L5 | **Indicators (SMA/EMA/RSI/MACD/VWAP), drawing tools, multiple panes, log scale: deliberately left out** (indicators are stretch). Each gets a written reason in DECISIONS.md. | Indicators as UX core | Build a focused set reliably instead of a broad one |
| L6 | **Canvas2D, not WebGL / SVG / OffscreenCanvas.** A renderer interface leaves room for WebGL later. | — | ~1 event/s and ≤ 5k visible bars run at 60 FPS in Canvas2D; WebGL makes the Flutter port harder; SVG creates too many DOM nodes; OffscreenCanvas has Safari issues and costs time |
| L7 | **Logical bar-index time scale** (bars evenly spaced; gaps flagged, not left as holes) | — | TradingView-like readability; weekends and closures don't create holes |
| L8 | **Native Twelve Data interval history per timeframe; live ticks bucketed into the active timeframe.** | Building every timeframe from 1m data on the client | Deeper history, fewer credits |
| L9 | **Single instance, in-process LRU and ring buffers.** Redis pub/sub is the documented path to scale out. | — | No infrastructure work in 7 hours |
| L10 | **Kept from the earlier plan:** server-side key, zod validation, reconnect with backoff and jitter, Replay/simulator source, tests first, deploy early, feature freeze at 18:30, README. | — | Still valid |

# 4. STACK
| Concern | Choice |
|---|---|
| Language | TypeScript, strict mode |
| Library build | esbuild (ESM + an IIFE build for script tags) + `tsc --emitDeclarationOnly` for types |
| Rendering | Canvas2D with 3 stacked layers: **background** (grid, axes) / **main** (candles, volume, price line) / **overlay** (crosshair, legend, markers) |
| Input | Pointer Events (one API for mouse, touch and pen), wheel, keyboard, pinch |
| Proxy | Node 22 + Fastify + `ws` + zod |
| Cache | In-process LRU and ring buffers |
| Tests | Vitest (unit), fast-check (property tests), Playwright (E2E, touch emulation, leak checks) |
| Deploy | **Render** web service on its native Node 22 runtime (`render.yaml`, health check `/healthz`; A3). The proxy also serves the built demo from the same origin. Dockerfile deferred. Not Vercel serverless. |

# 5. ARCHITECTURE
```
┌──────────────────────── Browser ─────────────────────────┐
│  demo/ test harness (vanilla TS), uses the public API only│
│  ┌─────────────── chart library (src/) ────────────────┐  │
│  │ api/       createChart() / createChartCore()        │  │
│  │ platform/  DOM adapter: Pointer/Wheel/Key,          │  │
│  │            ResizeObserver, rAF scheduler, Disposables│  │
│  │ render/    Renderer interface → Canvas2D impl        │  │
│  │ core/      NO DOM, pure TS:                          │  │
│  │   data/    SeriesStore, update rules, bucketing      │  │
│  │   scale/   TimeScale, PriceScale, nice ticks         │  │
│  │   state/   ChartState + pure transitions             │  │
│  │   input/   gesture state machine (normalized input)  │  │
│  └──────────────────────────────────────────────────────┘ │
│  src/feed/ (outside the chart): TDProxySource | ReplaySource│
└────────────┬────────────────────────────────┬─────────────┘
        WS (raw ticks)                 HTTPS (history)
┌────────────▼────────────────────────────────▼─────────────┐
│ server/ thin proxy: key holder, ONE upstream WS,          │
│ ref-counted subscriptions, fan-out, REST LRU+TTL cache    │
│ with single-flight, rate limits, validation, tick ring    │
└────────────┬────────────────────────────────┬─────────────┘
      Twelve Data WS                  Twelve Data /time_series
```

## 5.1 Layer rules
- `core/` must not import anything from `platform/`, `render/` or any DOM type. A lint rule or test enforces this. `core/` must run in Node; a headless test proves it.
- `render/` depends only on the `Renderer` interface (rectangles, lines, paths, text, clipping, text measurement) plus core view-model types. A Flutter `CustomPainter` implements the same interface.
- `platform/` is the **only** place that touches the DOM. Every listener, observer, animation frame and timer is registered in a **Disposable bag**.
- Raw series data stays inside the chart instance: nothing on `window`, nothing in DOM attributes or data-attributes.

## 5.2 Core data model and update rules (documented in PORTING.md)
- **Bar** fields: `time` (UTC epoch seconds, aligned to the start of the bucket), `open`, `high`, `low`, `close`, optional `volume` (**present only when the history source provides it; live ticks never change it**, A2). Internal fields: `firstKey`, `lastKey` (the order keys of the first and last tick merged), `flags` (`gapBefore`, `repaired`, `live`).
- **Tick** fields: `symbol`, `time` (epoch ms), `price`, optional `seq`, optional `rt`. `time` **selects the bucket only**: the source may round it (Twelve Data rounds to the minute). The proxy always supplies `seq` (strictly increasing within one proxy run, identified by `sid`) and `rt` (proxy receive time, epoch ms). **Ticks carry no volume** (A1, A2).
- **Order key** = `(time, seq)`. A tick pushed without `seq` (for example by a test harness) gets an arrival counter as its `seq`.
- **SeriesStore:** sorted columnar typed arrays with a capacity limit. One store per (symbol, timeframe).
- **Rules:**
  - A tick goes to bucket `floor(time / interval) * interval`.
  - **New bucket after the last one:** append a candle and check for a gap.
  - **Same bucket:** merge. High and low are max/min. Open comes from the tick with the lowest order key and close from the one with the highest (A1).
  - **Older bucket:** binary search, then the same merge.
  - **Duplicates (A1):** a tick whose `seq` was already applied is a no-op (a bounded window of recent `seq` values per series, default 4,096, cleared when `sid` changes), so updates are idempotent. Without `seq`, only a tick equal in `time` and `price` to the immediately preceding applied tick is dropped. A replay of an older tick with a distinct `time` cannot become open or close, so it changes nothing. A replay with an identical `time` is undetectable without `seq`; this limit is documented in DECISIONS.md.
  - **Invalid input** (NaN, Infinity, price ≤ 0, high < low on bars, unknown timeframe) is rejected and emits an `error` event. It never throws into the host page.
  - **History meets live** in the same bucket: take the newest close, and merge high and low.
  - **Gaps:** two consecutive bars more than one interval apart get `gapBefore`. No fake candles are created.
  - **Reconnect backfill:** backfilled bars replace or merge with existing ones and are flagged `repaired`.

## 5.3 Scales and state
- **TimeScale:** the visible range is held as floating-point logical indices `[from, to]` plus `barSpacing`. `indexToX` and `xToIndex` are pure. Zoom is anchored at the cursor or pinch centre. Spacing is limited to a min and max. A **follow-live** flag auto-scrolls only when the user is already at the right edge.
- **PriceScale:** auto-fits to the visible bars with padding and nice tick steps (1/2/5 × 10ⁿ). Dragging the axis sets a manual scale; double-clicking resets it. Axis width is fixed and measured once per format, so labels never cause layout jumps.
- **ChartState transitions** (pure functions from state and action to new state): `pan`, `zoom`, `setTimeframe` (**time-anchored**, L4-2), `crosshairMove`, `resize`, `scrollToLatest`, `setManualPriceRange`, `resetPriceScale`.
- **Gesture state machine:** turns normalized pointer and wheel events into actions. It handles drag pan, wheel zoom, pinch zoom, inertial scrolling on touch, tap-to-show the crosshair on touch, and keyboard arrows, +/− and Home/End.

## 5.4 Public API (the only surface the harness uses)
- `createChart(container, options)` returns:
  - `setHistory(timeframe, bars)`
  - `prependHistory(timeframe, bars)` (lazy loading of older data)
  - `pushTick(tick)` (with or without `seq` and `rt`, see §5.2) and `pushBar(bar)`
  - `setTimeframe(tf)`
  - `resize(w?, h?)` (automatic through ResizeObserver; manual override available)
  - `applyOptions(partial)` (theme, colors, price format, time-label timezone)
  - `scrollToLatest()`, `getVisibleRange()`
  - `on(event, handler)` / `off(event, handler)`
  - `destroy()`
- **Events:** `crosshairMove`, `visibleRangeChange`, `timeframeChange`, `requestHistory` (fired at the left edge), `gapDetected`, `error`.
- `createChartCore(options)`: the same state, data and scale API with no rendering, for tests, Node and the Flutter spec.
- After `destroy()`, every method is a safe no-op. It removes all listeners, the ResizeObserver, animation frames, timers and canvases. **Calling it twice is safe.**

## 5.5 Proxy (server/)
- **Routes:** `GET /healthz`, `GET /readyz` (upstream connected), `GET /api/history?symbol&interval&end&limit`, `WS /ws`.
- **WebSocket protocol:**
  - Client to server: `subscribe {symbols}`, `unsubscribe {symbols}`, `resync {symbol, sid, sinceSeq}`, `ping {t0}`.
  - Server to client: `hello {sid, serverTime}` (sent on connect; `sid` identifies the proxy run), `tick {s, t, p, seq, rt}` (**no volume**; `t` is the source timestamp in epoch ms, `seq` is strictly increasing within a run, `rt` is the proxy receive time in epoch ms; A1), `status {upstream: live|reconnecting|down}`, `resync {ticks[]}` or `refetch {symbol}` (when `sid` differs or `sinceSeq` has left the buffer), `pong {t0, serverNow}`, `error {code, message}`.
- **One upstream WebSocket.** Subscriptions are ref-counted. Heartbeat. Reconnect with exponential backoff and jitter, then resubscribe to everything in **one batched subscribe**. Stay well under the documented **100 client events per minute** (heartbeats use about 6): batch subscribes, delay unsubscribes by a grace period, and cap total upstream symbols (`MAX_UPSTREAM_SYMBOLS`, default 50).
- **Tick ring buffer** per symbol, keyed by `seq` (about 15 minutes), to answer `resync`.
- **History:** LRU + TTL cache (short for 1m, long for 1d), single-flight request coalescing, compact **columnar JSON** (`{t:[],o:[],h:[],l:[],c:[]}` plus `v:[]` **only when the source has volume**, A2; oldest-first, although Twelve Data returns newest-first), ETag, brotli/gzip.

# 6. SECURITY
- **The API key** lives only in the proxy's environment. Startup fails if it's missing, and logs redact it. A build step **greps `dist/` and `demo/` output for the key pattern and fails** if it's found. The browser talks only to our own origin.
- **Honest data protection** (written in DECISIONS.md): anything rendered in the browser is readable by the user, so client-side protection can't prevent scraping. We protect the key, our upstream credits and the proxy.
- **Validation:** zod on every route and WebSocket message: symbol allowlist or pattern, interval enum, `limit ≤ 5000`, maximum message size, unknown fields rejected (`.strict()`). The library validates its own inputs (§5.2).
- **Abuse protection:**
  - A token bucket per IP on REST; a cap on WebSocket connections per IP; a subscription cap per connection.
  - An **upstream credit budget**: when it runs out, serve cached data marked `stale` instead of calling upstream.
  - Ref-counting means many clients share one upstream subscription.
- **Hardening:** security headers, a strict CSP (no inline scripts, no `eval`), same-origin CORS, a WebSocket `Origin` check, body limits, generic errors with no stack traces, and structured logs without secrets. Tooltips and legends are **drawn on the canvas**, so `innerHTML` is never used.

# 7. PERFORMANCE
- **Scheduler:** dirty flags per layer and **one rAF per frame**. Mouse movement redraws only the overlay. Pan, zoom and resize redraw background and main. A tick redraws only main (the last candle and price line) and the overlay legend.
- **Draw only what's visible:** binary-search the visible index range, which is O(visible) work.
- **Batch drawing:** all rising candles in one path, all falling candles in another, and volume the same way, so there are only a few fill calls per frame.
- **Level of detail:** when bar width is under about 1.5 px, combine adjacent bars into high–low columns. 100k bars stay smooth.
- **No allocations in the render loop:** reused buffers, cached text measurements, pixel snapping and device-pixel-ratio scaling for crisp candles without shimmer.
- **Resize** is debounced to one animation frame and the canvas backing store is resized once.
- **Load time:**
  - core under 25 KB gzipped
  - the first view loads about 500 bars; older data loads lazily on `requestHistory`
  - the adjacent timeframe is prefetched while the browser is idle
  - client LRU of about 6 (symbol, timeframe) stores, so switching back is instant
- **Measured, not claimed:**
  - a performance overlay (FPS, frame time, and **proxy-receive-to-paint latency** from `rt`, using a clock-offset estimate from `ping`/`pong`; upstream latency cannot be measured because source timestamps are minute-rounded, A1)
  - `demo/bench.html` with 100k bars and synthetic ticks at 50 per second
  - the numbers go in the README

# 8. ROBUSTNESS
| Failure | Handling |
|---|---|
| Duplicates | Idempotent merge keyed by `seq` (A1). Property test: re-applying any ticks with the same `seq` produces the same final state. |
| Out-of-order | Binary-search merge plus the `(time, seq)` order key. Property test: shuffling the arrival order of ticks that carry `seq` gives identical bars. |
| Missing intervals | `gapBefore` flag, drawn as a visible marker (part of the integrity layer). Reconnect backfill flags bars `repaired`. |
| Client WebSocket drops | Backoff with jitter. On reconnect, send `resync {sid, sinceSeq}`; the proxy replays ticks from its buffer or answers `refetch`. Status: live → reconnecting → stale. Candles stay on screen; the chart never goes blank. |
| Upstream drops | The proxy reconnects with heartbeats, resubscribes, and broadcasts `status`. |
| REST timeouts or 429s | Timeout, at most 2 retries with backoff, a circuit breaker, then cached data marked `stale`. |
| Fetch races | A generation token on each request; late responses for a stale view are discarded. |
| Consistency across zoom, pan, resize and timeframe switches | Time-anchored view state. Autoscale is computed from the visible range only. Fixed axis widths. |
| Leaks | Disposable bag. The E2E test creates and destroys the chart 500 times and asserts the listener count, that no timers or animation frames remain, and that heap memory stays flat. |
| Load | One upstream connection fans out; slow clients get only the latest state. Load test with 500 simulated WebSocket clients, p50/p95 in the README. |
| Chaos testing | `ReplaySource` injects duplicates, reordering, gaps and disconnects on demand, with a **toggle in the demo UI**. |

# 9. FEATURES
**Baseline:**
- candles; a **volume pane only when the history provides volume** (stocks yes, crypto and forex no; live-formed bars have no volume, A2)
- crosshair with an OHLC and percent-change legend (plus volume when available)
- pan and zoom: drag, wheel, pinch, keyboard; inertial scrolling on touch
- autoscale price axis with manual drag and double-click reset
- smart time-axis labels (day and month boundaries emphasised)
- timeframe switching (1m/5m/15m/1h/1d)
- live price line with a **countdown to the candle close**
- a "jump to latest" button
- light and dark themes
- touch and mobile support

**Original features (at least two required):**
1. **Data-integrity layer (L4-1).** Gaps, reconnect windows, repaired candles and stale data are shown on the chart, with a legend explaining each marker and a small "feed health" status in the corner. Prior art (`docs/RESEARCH.md` §4.1): other tools draw plain gaps (Highcharts `gapSize`, uPlot `null` points) and TradingView Advanced Charts can generate empty bars for session gaps (`has_empty_bars`) or re-request data after connection problems (`resetData()`) without marking either; we found none that marks observed stale windows, reconnect windows or backfilled candles. Claim the combination on a logical-index axis, never "first to show gaps".
2. **Time-anchored timeframe switching (L4-2).** Switching timeframes keeps the same moment (crosshair or view centre) and a comparable time span on screen, by default. Prior art (`docs/RESEARCH.md` §4.2): TradingView ships an opt-in setting, "Save chart left edge position when changing interval" (announced 2024-11-27), that anchors the left edge. Ours differs by being on by default, anchoring on the user's focus moment instead of the left edge, preserving the time span, and staying correct while live ticks arrive. Name TradingView's setting first when presenting it.
3. *Stretch:* **Higher-timeframe ghost candles.** Outlines of the higher-timeframe candles (e.g. 1h) drawn behind the active bars (e.g. 1m), reusing the bucketing engine.
4. *Stretch:* **Range stats on drag.** Shift-drag or long-press-drag shows percent change, high/low, realized volatility, bar count and (when available) volume, with no tool to pick first.

# 10. TESTS (written first for core/)
- **Unit:** bucketing boundaries; merge rules, including the `(time, seq)` order key and ticks without `seq`; the volume pane shows only when the data has volume; validation and rejection; gap detection; TimeScale mapping round-trip (`xToIndex(indexToX(i)) ≈ i`); zoom anchor invariance; PriceScale nice ticks and padding; every state transition, including the time-anchored timeframe switch; gesture state machine sequences.
- **Property tests (fast-check):** duplicate invariance by `seq`; shuffling the arrival order of `seq`-bearing ticks within a bucket; minute-rounded timestamps (many ticks sharing one `time`) still give the correct open and close; history+live merge equivalence; bars without volume stay valid; bars always sorted and unique; `high ≥ max(open, close)` and `low ≤ min(open, close)`.
- **Headless:** `createChartCore` runs in Node with no DOM.
- **Integration:** Replay → proxy → client with injected chaos gives correct bars; resync after a forced disconnect; REST failure gives stale cached data with no crash; key-leak grep.
- **E2E (Playwright, local and production):**
  - load → history renders → a live tick updates the last candle
  - pan, zoom, pinch (touch emulation), resize and timeframe switch keep scales consistent
  - offline → reconnecting status → recovery with backfill
  - the 500× `destroy()` leak test
  - the vanilla script-tag build works in a plain HTML page and inside an iframe
- **Rules:** all tests pass before each deploy; each bug fix gets a regression test first; a production smoke test runs after every deploy.

# 11. FOLDER STRUCTURE
```
src/core/{data,scale,state,input}   src/render/   src/platform/   src/api/   src/feed/{td-proxy,replay}
server/        demo/{index.html, embed.html, bench.html}        tests/{unit,property,integration,e2e}
docs/{DECISIONS,PORTING,RESEARCH}.md   docs/spec/   README.md   render.yaml   scripts/
```
- **RESEARCH.md:** a time-boxed 20-minute matrix of TradingView, Lightweight Charts, Highcharts Stock, amCharts, ECharts, uPlot and D3 covering features, friction points, and what we chose and why.
- **DECISIONS.md:** one entry per decision: what we chose, what we tried or rejected, and why. It covers L1–L10, everything left out, and the things that didn't work.
- **PORTING.md:** data structures, update rules, coordinate math, gesture states and the Renderer primitives, written so someone could port it to Dart/Flutter.

# 12. STRETCH: AGENT API (L3; build only if M5 is green, cut first)
- `GET /api/v1/symbols`
- `GET /api/v1/quote?symbol=`
- `GET /api/v1/candles?symbol=&interval=&from=&to=&limit=`
- `GET /api/v1/indicators?symbol=&interval=&type=&period=`
- `GET /api/v1/snapshot?symbol=&interval=`: structured JSON plus a deterministic one-line summary (no LLM call).
- `GET /api/v1/stream?symbols=` (SSE)
- `POST /api/v1/annotations` (bearer token, sanitized, broadcast live)
- `/openapi.json`, `/llms.txt`, and `/mcp` exposing `list_symbols`, `get_quote`, `get_candles`, `get_indicators`, `get_chart_snapshot` and `add_annotation`.
- Responses use explicit units, ISO and epoch timestamps, echo back symbol and interval, carry a `stale` flag, and use a uniform error schema.
- The same zod validation and rate limits as §6.

# 13. MILESTONES (deploy and test after each; if behind, compress using the cut order)
- **M0 (12:12–12:50) Setup:** 20-minute research time box into RESEARCH.md; scaffold; esbuild and test scripts; `render.yaml` (Render native Node runtime, Dockerfile deferred, A3); proxy `/healthz` and a static demo **deployed to production**.
- **M1 (12:50–14:15) Headless core, tests first:** SeriesStore and update rules (unit + property tests), TimeScale, PriceScale, ChartState transitions, gesture state machine. `createChartCore` runs in Node.
- **M2 (14:15–15:30) Rendering and live data:** Renderer interface, Canvas2D with 3 layers, platform adapter with the Disposable bag, the `createChart` API, proxy WebSocket fan-out and the history route. **Live BTC/USD chart in production.**
- **M3 (15:30–16:30) Interaction and resilience:** pan, zoom, pinch, keyboard, crosshair and legend; time-anchored timeframe switching; lazy history; reconnect, resync and backfill; status display; countdown; jump to latest.
- **M4 (16:30–17:45) Original features and proof:** data-integrity layer; Replay chaos toggle; performance overlay; bench page; the `destroy()` leak E2E test; script-tag, embed and iframe demos; touch E2E.
- **M5 (17:45–18:30) Hardening:** security pass and key-leak check, load test, DECISIONS.md and PORTING.md complete. Then stretch work **only if everything is green**: ghost candles → range stats → agent API.
- **M6 (18:30–19:12) FEATURE FREEZE:** bug fixes only, final production check, README, rehearse the demo twice.
- **Cut order** (first to last): agent API → range stats → ghost candles → inertial scrolling → idle prefetch → bench page.
- **Never cut:** update rules and their tests, the live chart in production, reconnect/resync, `destroy()` cleanup, touch support, both original features, DECISIONS.md.

# 14. DEMO SCRIPT (19:45, live, no slides)
1. **Integration:** wire the chart into a blank HTML page in about 5 lines using the script-tag build, then show the same chart inside an iframe and a TypeScript example.
2. **Live:** BTC/USD history plus a live stream, the countdown, and the performance overlay (FPS, proxy-to-paint latency).
3. **Edge cases:** turn on the chaos toggle (duplicates, reordering, gaps, a disconnect). Bars stay correct, the integrity layer shows the problems, and recovery uses backfill.
4. **Consistency:** pan, zoom, pinch on a phone, resize, switch timeframe; the time anchor holds the same moment on screen.
5. **Cleanup:** run the `destroy()` loop and show that listener and heap counts stay flat.
6. **Portability:** `createChartCore` running in Node, and PORTING.md.
7. **Decisions:** RESEARCH.md → DECISIONS.md, including what we rejected (WebGL, client-side resampling, indicators) and why.

**Begin with the first response described in §2. No code yet.**
