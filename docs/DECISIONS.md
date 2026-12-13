# Decisions

One entry per decision: what we chose, what we rejected, and why. IDs match the blueprint in `docs/spec/build_prompt_locked.md` (L = original lock, A = amendment made after evidence). The last section records assumptions that turned out wrong.

## D1. Own Canvas2D engine, vanilla TypeScript, esbuild (L1, L6)
- **Chose:** a from-scratch engine on Canvas2D with three stacked canvases (grid and axes / candles / crosshair), zero runtime dependencies in the core, esbuild to bundle.
- **Rejected:** WebGL (about 1 event per second and a few thousand visible bars run at 60 FPS in Canvas2D, and WebGL makes a Flutter port harder); SVG (one DOM node per candle); OffscreenCanvas in a worker (browser quirks, too much plumbing for one day); React and third-party charting libraries (ruled out by the brief).
- **Why:** the brief grades the core engine and its portability. Canvas2D is the smallest thing that is fast enough, and a `Renderer` interface keeps WebGL possible later.

## D2. Thin proxy; edge cases live in the chart (L2)
- **Chose:** the server holds the API key, keeps one upstream connection and forwards raw ticks. It does not build candles. Duplicates, out-of-order ticks, gaps and reconnects are handled by the chart core.
- **Rejected:** aggregating candles on the server.
- **Why:** the brief tests the chart's own handling of those cases through its public API, and server-side aggregation would hide the interesting logic from the demo and from a Flutter port.

## D3. Logical bar-index time scale (L7)
- **Chose:** bars are evenly spaced by index; gaps are flagged, not drawn as empty space.
- **Rejected:** a continuous time axis, where weekends and market closures leave holes.

## D4. Native-interval history per timeframe (L8)
- **Chose:** fetch Twelve Data's own 1m/5m/15m/1h/1d history for the active timeframe and bucket live ticks into it.
- **Rejected:** building every timeframe from 1-minute data on the client (shallow history, many more bars to transfer).

## D5. Tick identity and order come from a proxy `seq`, not from time and price (A1)
- **Chose:** the proxy stamps each tick with a strictly increasing `seq` and its receive time `rt`. The chart orders ticks by `(time, seq)` and deduplicates by `seq`. Latency is measured from `rt`.
- **Rejected:** deduplicating on `(time, price)` and taking open and close from tick time.
- **Why:** the probe (`scripts/probe-feed.mjs`) showed tick timestamps rounded to the minute: 47 ticks gave only 2 distinct timestamps per symbol, and repeated prices are normal. The docs show second-precision samples, so the granularity is not guaranteed and the rule has to work for both.
- **Known limit:** a tick pushed without `seq` can only be deduplicated against the immediately preceding tick. A replay with an identical `time` is undetectable without `seq`.

## D6. Volume only when history has it, never live (A2)
- **Chose:** show a volume pane only when the history includes volume (stocks). Live-formed bars have none.
- **Why:** crypto and forex ticks and history carry no volume. Equity ticks carry only a cumulative `day_volume`, which cannot give per-bar volume without extra bookkeeping.

## D7. Render's native Node runtime for M0, no Docker yet (A3)
- **Chose:** `render.yaml` with Render's Node runtime and a `/healthz` health check.
- **Rejected for now:** a Docker image. Docker is not installed on the build machine, so an image could not be tested before deploying. Render supports both, so this is cheap to change.
- **Trade-off:** the free plan sleeps after about 15 minutes idle, so the demo instance needs a paid plan or a warm-up.

## D8. Single instance, in-process caches (L9)
- **Chose:** one process with in-memory caches and ring buffers.
- **Scale-out path (documented, not built):** Redis pub/sub between ingest and fan-out, with ingest in its own worker.

## D9. What client-side code can and cannot protect
- **Protected:** the Twelve Data key never leaves the server (a build step scans the browser output for it), and our upstream credits sit behind validation, rate limits and a symbol cap.
- **Not protected:** anything the browser renders can be read or scraped by the user, and we do not pretend otherwise. Raw series stay inside the chart instance (no globals, no DOM attributes), and only the visible range is rendered.

## D10. Deliberately left out (L3, L5)
- **Indicators, drawing tools, multiple panes, log scale:** each is a large surface that would dilute the core. The brief asks for a focused set built reliably. Indicators are the first stretch item.
- **Agent API, MCP, SSE, annotations:** these came from the hackathon teaser, not from the real brief. They are specified in the blueprint (section 12) and cut first.

## D11. Original features (L4, claims reworded by A4)
- **Chose:** (1) a data-integrity layer: gaps, reconnect windows, repaired candles and stale data shown on the chart; (2) time-anchored timeframe switching.
- **What the research found** (`docs/RESEARCH.md`, section 4):
  - **Integrity layer: partly done elsewhere.** Highcharts (`gapSize`) and uPlot (`null` points) draw plain gaps, and TradingView repairs gaps silently (`has_empty_bars`, `resetData()`). No tool found marks observed stale windows, reconnect windows or backfilled candles, so we claim the combination, not "first to show gaps". The absence evidence is weak because closed-source terminals could not be inspected.
  - **Timeframe switching: not novel.** TradingView ships an opt-in "Save chart left edge position when changing interval" (announced 2024-11-27). We kept the feature because ours differs: on by default, anchored on the user's focus moment (crosshair or view centre) instead of the left edge, preserving the time span, and correct while live ticks arrive. Whether TradingView's setting preserves the time span or the bar count is unverified.
- **Weakest stretch item:** range statistics on drag. TradingView's date and price range tools already do it, so only an integrity-aware, gesture-first version would differ.
- **If a third original feature is needed:** higher-timeframe ghost candles come first, derived from the same series. TradingView offers them through community scripts, and native support is unverified.

## What didn't work
- **Assumption: ticks carry their own precise time.** False for this feed (D5). Found by probing before writing any aggregation code, so the order key and the dedup rule changed on paper, not in code.
- **Assumption: the live feed carries volume.** False for crypto and forex (D6).
