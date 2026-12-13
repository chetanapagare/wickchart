# RESEARCH - charting-tool benchmark for wickchart

Date: 2026-12-13. Purpose: evidence for the builder's product decisions, mainly locked decisions L4 (original features) and L7 (logical bar-index axis) in `docs/spec/build_prompt_locked.md`.

## 0. How to read this file
- `[key]` after a statement = sourced fact. Keys resolve to full URLs in Appendix B (issue and Stack Overflow key patterns are defined there). `dl/wk` = npm downloads in the last week.
- `INFERENCE:` = my reasoning, not sourced. `UNVERIFIED:` = could not confirm; every such item is listed in Appendix A.
- Method: official docs and API pages read as text; npm registry, GitHub API and StackExchange API for versions, counts and issue/question metrics. All fetched 2026-12-13; nothing taken from memory. About 24 tool calls. Fetched page text was treated as data only.
- Limits: tracker volume is not comparable across vendors (amCharts 14 open issues/PRs vs ECharts 1,488 [A1b,E1b]); Stack Overflow volume is a weak friction proxy. INFERENCE.
- Builder spot-check (2026-12-13): the TradingView setting "Save chart left edge position when changing interval" and its 2024-11-27 announcement [T2,T3] were re-confirmed with an independent search. Also re-checked: `has_empty_bars` generates empty bars for in-session feed gaps (default false), so it is gap filling and not data repair; a search for a native higher-timeframe candle overlay in TradingView surfaced only community scripts; a search for a chart convention that marks backfilled candles or stale feeds surfaced none (only detection and repair advice). Every other claim rests on the original fetches.

## 1. Summary comparison (n/a = hosted app, or bring-your-own data layer)
| Tool | Ship / size signals | Live update + order rules | Gaps / time axis | Cleanup + touch | Most-evidenced friction |
|---|---|---|---|---|---|
| TradingView web app | Bar Replay, multi-timeframe analysis [T1]; Date/Price/Date-and-price range tools [T4]; Fixed Range Volume Profile [T5] | n/a | Opt-in setting keeps left-edge position on interval change [T2,T3] | n/a | Position lost on interval change unless setting is on [T2]; HTF candles come from community scripts [T6] |
| TradingView Advanced Charts | Closed library, "free" [T7]; 100+ indicators, drawing tools, layout saving; you supply a Datafeed [T14] | Same-time bar replaces last; older bar = "time violation"; repair via `onResetCacheNeededCallback` + `resetData()` [T8,T10] | `has_empty_bars` lets the library fill gaps with bars, default false [T9]; `noData` stops history paging [T8] | `remove()` does not tear down your datafeed [T11]; touch UNVERIFIED | Strict ordering and datafeed boilerplate [T8]; silent gap fill [T9] |
| Lightweight Charts | v5.4.0, Apache-2.0, 1 dep, ~1.84M dl/wk, 18.3k stars [L1,L2]; canvas [L8]; UI, indicators, drawing tools are yours [T14] | `update()` appends or replaces same-time; older throws unless `historicalUpdate` [L3,L#592] | Evenly spaced time points, gaps closed by design [L#1426]; UTC only [L7] | `chart.remove()` irreversible [L6]; pinch on by default, long-press tracking mode [L10,L11] | Out-of-order throws [L#592]; no time zones [L7,L#1314]; touch/scroll [L#80]; attribution duty [L9] |
| Highcharts Stock | v13.1.1, custom (commercial) licence, 0 deps, ~3.83M dl/wk [H1,H10]; SVG-based; navigator, range selector, 40+ indicators, Stock Tools, multi-touch (vendor claims) [H2] | Unsorted data = error #15 [H3]; `addPoint` can insert at start or middle by X [H7] | Ordinal axis is default in stock charts and hides gaps; `gapSize` + `ordinal:false` shows them [H4,H5] | `chart.destroy()` purges memory [H8]; `zooming.pinchType` [H9] | ordinal vs gapSize confusion [H#13516]; ordinal bugs [H#16068,H#14055]; licence [H10] |
| amCharts 5 (Stock) | v5.25.1, ~551k dl/wk, 17 deps [A1]; panels, indicators, annotations, toolbar with Interval/Period controls [A2]; licence terms UNVERIFIED | DateAxis needs ascending data or "plotting anomalies" [A3]; `series.data.push/unshift` [A5] | `groupData` + `baseInterval` [A3]; a "Gapless date axis" page exists, not read [A3] | `root.dispose()` disposes children [A4]; pinch-zoom docs section [A6] | dispose/leak threads [A#756,A#125,A#705]; multi-Root errors [SO#70953537] |
| Apache ECharts | v6.1.0, Apache-2.0, 2 deps, ~11.87M dl/wk [E1]; canvas or SVG [E5]; candlestick `large`/progressive options [E3] | `appendData` supports only scatter/lines, not candlestick [E2]; updates via `setOption` [E6] | Candlestick on time axis has open bugs [E#18675,E#18370]; category axis spaces candles evenly [E#18675] | `dispose()` is final, `resize()` is manual [E2]; dataZoom inside: two-finger touch [E4] | Time-axis candlesticks [E#18675]; no incremental candle append [E2] |
| uPlot | v1.6.32, MIT, 0 deps, ~1.24M dl/wk [U1]; canvas [U3]; IANA time zones + DST [U2] | X must be unique ascending; call `setData()` after any change [U3] | `null` = explicit gap, `undefined` = missing sample [U3]; `distr:2` equalises spacing, owner: "it comes with a price" [U#261] | `destroy()` [U3]; touch zoom only via plugin demo [U2,U#13]; mobile canvas-context loss [U#1165] | No candlestick/financial axis built in [U#51,U#201]; tiny community (5 SO questions) [G6] |
| D3 (d3-scale + d3-zoom) | d3 v7.9.2, d3-zoom 3.0.1, ISC [D1]; renders to HTML, SVG or Canvas [D2] | n/a | d3fc adds a discontinuous scale that skips weekends [D4]; d3fc last pushed 2024-09-28 [D5] | n/a; pinch built into d3-zoom [D2] | Touch/trackpad issues [Z#141,Z#124,Z#204,Z#229]; band-scale docs show no `invert` [D3] |

## 2. Per-tool notes
### 2.1 TradingView web app
- (a) Features: Bar Replay (9 speeds, autoplay, step mode), multi-timeframe analysis, candlestick-pattern recognition, auto chart patterns [T1]. Measuring tools: Date range (label shows bars, time elapsed, optional volume), Price range (absolute, percent, pips), Date-and-price range (both) [T4]; Fixed Range Volume Profile drawing tool [T5]. A setting (Scales and lines tab) keeps the left-edge position on interval change [T2,T3].
- (b) Friction: the setting exists because after an interval change users otherwise "need to scroll the chart to the position in time that [they] were looking at" [T2]; TradingView announced the lock as a new feature on 2024-11-27 [T3]. Higher-timeframe candles over a lower-timeframe chart are supplied by many community scripts such as "HTF Candle Overlay [LTW]" [T6] (search results only, pages not opened).
- (c) Architecture: closed SaaS, not inspectable. UNVERIFIED: with the setting on, whether the visible time span or the visible bar count is preserved (test live before the demo).

### 2.2 TradingView Advanced Charts
- (a) Features: per TradingView's own comparison, a ready-made app with toolbars, symbol search, 100+ indicators, drawing tools, layout saving; you connect data through the Datafeed API [T14]. Legend can show a "Data is delayed" section with a D icon, plus a market-status icon [T12]; a Market Status pop-up shows the session timeline [T13]. Product page: "Free and feature-rich", calls to action "Contact us" / "Get the library" [T7]. Docs version selector lists v26-v32 [T15].
- (b) Friction: strict data contract (below); `has_empty_bars` is optional, default false [T9]; `remove()` does not tear down the datafeed you passed in, you must release your own subscriptions [T11]; access terms beyond "free" UNVERIFIED; `tradingview-api` SO tag has 1,398 questions (volume only; which products it covers is UNVERIFIED) [G6].
- (c) Architecture: data/render boundary = Datafeed API. Bars must be ascending [T8]. A bar with the same time as the latest replaces it; updating a historical bar through the subscription callback gives "putToCacheNewBar: time violation"; to change history call `onResetCacheNeededCallback` then `chart.resetData()` [T8]. `resetData()` "force[s] the chart to re-request data, for example if there are internet connection issues", after `resetCache` [T10] (the only reconnect primitive I found in any of the 8 tools). `noData: true` stops history requests [T8]. Gaps: see `has_empty_bars` [T9]. Destroy: `remove()` [T11]. Touch/mobile: UNVERIFIED (docs nav lists "Mobile app development", not read) [T15].

### 2.3 TradingView Lightweight Charts (LWC)
- (a) Features: "draws financial data on a canvas, fast and in a small bundle"; data fetching, indicators, drawing tools and UI are yours [T14]. Time scale exposes visible range in time terms and in logical (bar-index) terms [L8]. Series `update`/`setData` [L3]; plugin hooks `attachPrimitive`/`detachPrimitive` [L3]. Mobile: pinch scaling default on [L11]; tracking mode (long-press) deactivates scrolling so values/dates can be read [L10]. Top Stack Overflow questions by votes: responsive sizing (18.3k views, SO#57898720), hourly/minute timeframes (10.1k, SO#71319444), "Value is null" (7.2k, SO#65408588), custom time zone (7.5k, SO#65785045).
- (b) Friction, by evidence: (1) out-of-order update throws "Cannot update oldest data": L#592, 14 comments; a project contributor says to ignore such updates yourself, another commenter filters with a hook that checks new time >= previous. (2) Gaps closed by design: in L#1426 a project contributor explains each time value gets an evenly spaced slot ("bar spacing") and that, for financial data, closing gaps of inactivity is the preferred way; related: L#1111 (request to auto-fill gaps between candles), L#1664 (line-gap regression 3.8 to 4.2, 4 reactions). (3) UTC only [L7]; L#359, L#1314 (6 reactions), L#125, L#1910. (4) Touch: L#80 (15 comments, chart prevents vertical scroll), L#1198, L#511. (5) Range shifts on new data: L#1127, L#1405, L#2137 (opened 2026-09-10); in L#1127 a project contributor says `shiftVisibleRangeOnNewBar` applies to `update()`, not `setData()`. (6) Accessibility: L#1440, a project contributor suggests ARIA attributes on the container and DIY keyboard paging with `scrollToPosition`. (7) Licence duty: attribution notice and a link to tradingview.com [L9].
- (c) Architecture: live API `series.update(bar, historicalUpdate?)`: time must be >= latest; equal time replaces; `historicalUpdate:true` allows non-latest updates, slower [L3]. `setData` replaces all, ascending [L3]. Duplicate = replace; out-of-order = throw unless flag [L3,L#592]. Gaps: evenly spaced points [L#1426]. Reconnect: no concept on the API pages read (INFERENCE: host must filter and re-sync). Destroy: `chart.remove()` removes chart and DOM, irreversible; resize: `autoSize` uses ResizeObserver, else `resize(w,h)` [L6]. Viewport: `scrollToRealTime()` always animated; `setVisibleRange` cannot extrapolate beyond loaded data [L4]; `shiftVisibleRangeOnNewBar` (default true) only applies when the last bar is visible [L5].

### 2.4 Highcharts Stock
- (a) Features (vendor page): navigator, preset date ranges, scrolling/panning, data grouping, Stock Tools, 40+ technical indicators, annotations, multi-touch gestures; SVG-based; positions itself as leader in accessible charts [H2]. Data grouping applies when points get closer than `groupPixelWidth`; range-selector buttons can carry their own `dataGrouping` [H6]. Licence: Highsoft standard licence agreement, separate terms for non-commercial use [H10]. v13.1.1, ~3.83M dl/wk, 753 open issues/PRs [H1].
- (b) Friction: ordinal vs gapSize: H#13516 (reporter: with ordinal on, a 1-day and a 2-day gap look the same; project contributor: the options are unrelated, `gapSize` decides when a gap shows, `ordinal` how points are spaced). Ordinal panning bug H#16068; ordinal not working with boost H#14055. Docs: stock x-axis is ordinal by default unless boost is used with a series above `boostThreshold` [H4]. Commercial licence [H10]. Pricing UNVERIFIED.
- (c) Architecture: Chart > Series > Point; data lives in `series.options.data`, `series.dataTable`, `series.data` [H7]. Live API `addPoint(options, redraw, shift, animation, withEvent)` can add at the end, start or middle by X [H7]. Order: pre-sorted data required, error #15, "for performance reasons, Highcharts does not sort the data" [H3]. Duplicate X on `addPoint`: UNVERIFIED. Gaps: ordinal default [H4], `gapSize`/`gapUnit` [H5]. Reconnect: none found in pages read. Destroy: `chart.destroy()` "remove the chart and purge memory ... to prevent leaks" [H8]. Touch: `chart.zooming.pinchType` (`chart.pinchType` deprecated) [H9].

### 2.5 amCharts 5 (Stock)
- (a) Features: StockChart with panels, stock legend, indicators, percent scale, annotations; toolbar controls: comparison, indicator, drawing, date-range selector, period selector, series type, interval, settings, reset, data save [A2]. Stock wheel zoom is anchored to the panel's right edge by default [A2]. Pinch-zoom documented [A6]. DateAxis `groupData` and `baseInterval` [A3]. v5.25.1, ~551k dl/wk, 450 stars [A1,A1b].
- (b) Friction: memory after `dispose()`: A#756 (18 comments), A#125 (16), A#705 (8), A#706 (9); SO#70953537 "multiple Roots on the same DOM node - React 17" (14.9k views); SO#70256624 "error when calling function to draw chart second time" (5.2k views). Licence terms UNVERIFIED (npm: "SEE LICENSE IN LICENSE") [A1].
- (c) Architecture: Root owns charts; `root.dispose()` disposes children; a root can be reused by clearing `root.container.children` [A4]. Live API `series.data.push()` / `unshift()` [A5]. Order: DateAxis "expects series data to be sorted in ascending order. Otherwise, chart will be prone to all kinds of plotting anomalies" [A3]. Duplicates: UNVERIFIED. Gaps: `groupData` + `baseInterval` [A3]; a weekend-skip option was not found on the DateAxis page by keyword search (UNVERIFIED). Interval control exists [A7]; its effect on the zoomed range is UNVERIFIED. Reconnect: none found. Rendering: docs say "drawn on canvas or as SVG" [A8].

### 2.6 Apache ECharts (candlestick)
- (a) Features: candlestick series with documented `large` (template default true, threshold 600) and progressive options [E3]; dataZoom inside, mobile = two-finger scaling [E4]; Canvas or SVG renderer, SVG uses less memory on mobile [E5]. v6.1.0, ~11.87M dl/wk, 67.9k stars [E1,E1b].
- (b) Friction: `appendData` "only these types of series support it: scatter and lines" (plus GL types), so no incremental candlestick append [E2]; candlestick on a time axis: E#18675 (open since 2023-05-28, 10 comments, 4 reactions; commenters say candlesticks suit the category axis, the reporter wants a time axis's labels), E#18370 (open, ticks and split lines misaligned on time axis), SO#78844742 (unanswered). 1,488 open issues/PRs [E1b].
- (c) Architecture: option-driven; data is pushed again via `setOption` [E6]. Order/duplicates on candlestick: UNVERIFIED. Gaps: the category axis spaces candles evenly [E#18675]. Reconnect: none found. Destroy: `dispose()` ("can not be used again"); `resize()` "should be called manually when container size changes" [E2]. Touch: [E4].

### 2.7 uPlot
- (a) Features: canvas, 0 deps; IANA time zones and DST; support for missing data; zoom via plugins (wheel and touch demos linked from README) [U2,U3]. v1.6.32 (latest tag 2025-03-14, repo pushed 2026-12-13), ~1.24M dl/wk, 10.7k stars [U1,U1b].
- (b) Friction: no candlestick or financial (equally spaced) axis built in: U#51 (15 comments; the owner first proposes a cheap weekend-highlight approach and notes real missing data is the hard case), U#261 (`distr:2` equal spacing "comes with a price"), U#201 (request for a candlestick-from-websocket example). Touch: U#13; plugin issue U#478 (open). Mobile browsers can destroy the canvas context when the device sleeps: U#1165 (closed 2026-11-28, owner pushed a fix). Tiny SO footprint: 5 questions [G6].
- (c) Architecture: columnar `data`; X "unique numbers in ascending order"; `null` = explicit gap, `undefined` = missing; "after any data change ... call `setData()` rather than only `redraw()`" [U3]. Destroy: `destroy()`, plus `setSize()` / `setPxRatio()` [U3]. Reconnect: n/a (data-agnostic). Touch: plugin only [U2].

### 2.8 D3 (d3-scale + d3-zoom, with d3fc for finance)
- (a) Features: d3-zoom: drag to pan, wheel to zoom, pinch with touch; usable with HTML, SVG or Canvas; `scaleExtent` and `translateExtent` limit zoom and pan [D2]. d3fc: finance components and a discontinuous scale that can "skip" weekends [D4]. d3-scale ~111M dl/wk, d3-zoom ~60.8M [D1].
- (b) Friction: touch/trackpad: Z#141 (touch events), Z#124 (touch move not triggering filter, 7 reactions), Z#204 (Mac pinch ignored when ctrl active), Z#229 (Safari trackpad pinch). Band scale docs page has no `invert` method (keyword search of fetched text) [D3]. d3fc: last push 2024-09-28, 214 open issues/PRs [D5]. SO#23650262 "CandleStick chart with zoom in d3" unanswered since 2014 (2.8k views).
- (c) Architecture: a zoom transform exposes `invertX(x) = (x - tx) / k` and `rescaleX(x)` returns a copy of a continuous scale with transformed domain [D2]. INFERENCE: the cleanest published model of "viewport = three numbers + a scale", easy to port to Dart; event wiring is DOM-bound (`selection.call(zoom)`) [D2], so a port needs its own gesture layer. Updates, duplicates, gaps, reconnect, destroy: bring your own. UNVERIFIED: d3-scale has no DOM dependency (inferred from API shape; docs not read in detail).

## 3. Pain points ranked
Ranking rule (INFERENCE): breadth first (how many of the 8 tools show documented evidence), then evidence volume (comments, reactions, views), then severity against the rubric in `docs/spec/twelvedata.md`.

| # | Pain point | Breadth | Evidence | Severity (INFERENCE) |
|---|---|---|---|---|
| 1 | Out-of-order, unsorted or duplicate data throws or gives undefined behaviour | LWC, TV CL, Highcharts, amCharts, uPlot (5/8) | L#592 (14 comments); TV "time violation" [T8]; Highcharts error #15 [H3]; amCharts "plotting anomalies" [A3]; uPlot unique ascending X [U3] | Critical: breaks the live feed |
| 2 | Gaps/weekends/off-hours: axis either closes them (duration invisible) or spaces them proportionally | LWC, Highcharts, uPlot, ECharts, TV CL, D3 (6/8) | L#1426, L#1111, L#1664; H#13516 + [H4]; U#51 (15), U#261; E#18675; TV fills gaps [T9]; d3fc scale [D4] | High: visual honesty, core of L7 |
| 3 | Touch/mobile gestures, page-scroll conflicts | LWC, uPlot, d3-zoom with user reports (3/8); ECharts, Highcharts, amCharts claim support in docs | L#80 (15), L#1198, L#511; U#13 + plugin-only touch zoom [U2]; Z#141, Z#124 (7 reactions), Z#204, Z#229; claims: [E4], [H2], [A6] | High: graded explicitly |
| 4 | Lifecycle: leaks, re-init, duplicate charts, teardown scope | amCharts, LWC, uPlot with user reports (3/8); TV CL and Highcharts via docs | A#756 (18), A#125 (16), A#705; SO#70953537 (14.9k views), SO#70256624 (5.2k), SO#67293077 (LWC duplicates, 1.5k); U#836; TV `remove()` leaves datafeed [T11]; Highcharts `destroy()` "to prevent leaks" [H8] | High: graded (`destroy()`) |
| 5 | Time zones | LWC (1/8) | [L7]; L#359 (3 reactions), L#1314 (6), L#125, L#1910; SO#65785045 (7.5k views); uPlot supports IANA zones [U2] | Medium: table stakes |
| 6 | Range jumps on new data while inspecting history | LWC (1/8; others not checked) | L#1127, L#1405, L#2137; [L5] only when last bar visible; [L4] | Medium-high: "layout jumps" are graded |
| 7 | Interval switch loses position | TV web, LWC (2/8) | [T2],[T3]; [L4] `setVisibleRange` cannot extrapolate; SO#71319444 (10.1k views; hourly/minute timeframes) | Medium |
| 8 | No incremental candlestick append; candlestick + time-axis bugs | ECharts (1/8) | [E2]; E#18675, E#18370 (both open); SO#78844742 | Medium |
| 9 | Licence / branding duties | LWC, Highcharts, TV CL (3/8; amCharts UNVERIFIED) | [L9]; [H10]; [T7] | Low-medium (non-technical) |
| 10 | Accessibility of canvas output | LWC (1/8) | L#1440; Highcharts markets accessibility [H2] | Low |

Volume proxies (Stack Overflow tag question counts, 2026-12-13): d3.js 39,109; highcharts 26,158; echarts 1,465; tradingview-api 1,398; amcharts4 594; amcharts5 170; lightweight-charts 146; uplot 5 [G6].

## 4. Verdict on the two candidate "original features"
### 4.1 Data-integrity layer: PARTIALLY FALSIFIED (parts exist; the combined, annotated layer was not found)
Counter-evidence, stated plainly (tools that already do parts of it):
- Visible gaps exist. Highcharts Stock draws gaps proportional to duration with `ordinal:false` + `gapSize` (https://api.highcharts.com/highstock/xAxis.ordinal, https://api.highcharts.com/highstock/plotOptions.series.gapSize). uPlot treats `null` as an explicit gap (https://github.com/leeoniya/uPlot/blob/master/docs/README.md). Grafana offers "Connect null values" and a disconnect threshold (https://grafana.com/docs/grafana/latest/panels-visualizations/visualizations/time-series/).
- Feed-status markers exist but are declared, not observed. TradingView Advanced Charts shows a "Data is delayed" section with a D icon (`data_status: "delayed_streaming"`, `delay`) and a market-status icon (https://www.tradingview.com/charting-library-docs/latest/ui_elements/Legend, https://www.tradingview.com/charting-library-docs/latest/ui_elements/market-status). INFERENCE: both come from symbol metadata and sessions, not from detecting live silence.
- Gap handling exists but is silent. `has_empty_bars` makes the library generate empty bars where the feed returns nothing inside a session, default false (https://www.tradingview.com/charting-library-docs/latest/api/interfaces/Charting_Library.LibrarySymbolInfo); `resetData()` re-requests data after connection problems (https://www.tradingview.com/charting-library-docs/latest/api/interfaces/Charting_Library.IChartWidgetApi); ATAS says to reload the chart after reconnect to fill missing candles (https://help.atas.net/en/support/solutions/articles/72000660409-what-to-do-if-market-data-stops-updating-or-lags); NinjaTrader and Sierra Chart threads say similar (search snippets only, [G3,G4]).
Not found, after two web searches and four GitHub searches plus the doc sets above: any chart that marks (i) observed stale windows, (ii) reconnect windows, (iii) backfilled/repaired candles distinct from live-built ones, with gap duration annotated. GitHub issue searches on LWC (backfill/reconnect/stale/missing candles) and ECharts (candlestick gap/missing/backfill) and two repo searches returned only unrelated results [G7]. Absence evidence is weak: closed-source terminals cannot be inspected (UNVERIFIED for Bloomberg, Sierra Chart, NinjaTrader beyond snippets).
Evidence the need is real: index-based axes close gaps by design (a project contributor calls it the preferred approach: https://github.com/tradingview/lightweight-charts/issues/1426) and lose gap size (Highcharts reporter: https://github.com/highcharts/highcharts/issues/13516); gap repair after reconnect is a manual "reload" step in desktop platforms (ATAS link above).
Verdict: do not claim "first to show gaps". Defensible claim: "gaps, reconnect windows, repaired candles and stale feed are first-class, annotated chart state on a logical-index axis; nothing else I found does this". This directly extends L7 (gaps flagged, not left as holes).

### 4.2 Time-anchored timeframe switching: FALSIFIED as a novelty claim; SURVIVES as a better default
Counter-evidence:
- TradingView web app already ships it as an opt-in setting, "Save chart left edge position when changing interval" (Scales and lines tab): https://www.tradingview.com/support/solutions/43000740649/ ; announced 2024-11-27 as "the chart will stay anchored to the same position in the data history", aimed at analysing "the same period at different intervals": https://www.tradingview.com/blog/en/lock-chart-position-switch-intervals-48558 . Without it, users must scroll back after each switch (support article).
- Highcharts Stock has a time-valued axis and client-side data grouping, with per-range-button grouping (https://api.highcharts.com/highstock/rangeSelector.buttons.dataGrouping, https://api.highcharts.com/highstock/plotOptions.series.dataGrouping). INFERENCE: regrouping keeps the visible time extremes; not tested.
- amCharts 5 has Interval, Period and Date-range controls (https://www.amcharts.com/docs/v5/charts/stock/); behaviour on the zoomed range UNVERIFIED.
- LWC has no timeframe concept and `setVisibleRange` cannot extrapolate beyond loaded data (https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ITimeScaleApi), so a naive switch drops the range.
What remains open (INFERENCE): (1) default-on instead of opt-in; (2) anchor on the user's focus moment (crosshair or viewport centre) rather than the left edge; (3) preserve a comparable time span, not just a position (TradingView's text says position; its span behaviour is UNVERIFIED); (4) restore only after the target timeframe's history has loaded, clamping when history is shorter (matters with scarce Twelve Data credits, L8); (5) a visible continuity cue; (6) anchor stays correct while live ticks arrive.
Verdict: present it as "moment-anchored, span-preserving, default-on", and name TradingView's left-edge option first so the engineers cannot use it as a rebuttal.

## 5. Other candidate features (real, evidenced, Canvas2D-feasible; hour estimates are INFERENCE)
### 5.1 Live-follow lock with "N new candles / Jump to live" chip (~2 h)
- Pain: range jumps when data arrives while the user inspects history. Evidence: L#1127, L#1405, L#2137; `shiftVisibleRangeOnNewBar` only applies when the last bar is visible [L5]; the documented way back is `scrollToRealTime()`, always animated [L4].
- Counter: the mechanisms exist in LWC [L4,L5]; UNVERIFIED whether TradingView's web app has a jump-to-latest control (not checked).
- Fit: pure viewport state (`following` flag + anchor) plus one HUD chip; directly serves the graded "no layout jumps".
### 5.2 Touch-first interaction model (~3 h)
- Pain: scroll trapping, no crosshair on touch, library-specific gesture gaps. Evidence: L#80 (15 comments), L#1198, L#511; U#13 and plugin-only touch zoom [U2]; Z#141, Z#124, Z#204, Z#229.
- Counter: LWC already has tracking mode and pinch [L10,L11], ECharts two-finger scaling [E4]; this is table stakes, not novelty.
- Fit: Pointer Events state machine (long-press crosshair, one-finger pan, two-finger pinch about an anchor); graded explicitly.
### 5.3 Time-zone and day-boundary aware axis labels (~2 h)
- Pain: LWC is UTC only [L7]; L#359, L#1314 (6 reactions), L#125, L#1910; SO#65785045 (7.5k views).
- Counter: solved in uPlot [U2]; TradingView UNVERIFIED. Table stakes, not a wow feature.
- Fit: `Intl.DateTimeFormat` with `timeZone`, tick generation at local day boundaries.
### 5.4 Range statistics on drag (stretch item 4 in L4) (~2-3 h)
- Plainly: TradingView already does this. Date range / Price range / Date-and-price range tools show bars, time elapsed, optional volume, absolute and percent change, pips [T4]; Fixed Range Volume Profile exists [T5]. LWC/TV say drawing tools are yours to build [T14]; a GitHub title search for measure/ruler/drawing in LWC issues returned 0 results, so there is no demand evidence there [G7].
- Possible differentiator (INFERENCE): gesture-first (drag with no tool selection), live-updating, integrity-aware stats (candle count, coverage %, gaps/repaired candles inside the range). Do not claim it as missing in TradingView.
### 5.5 Higher-timeframe ghost candles (stretch item 3 in L4) (~3 h)
- Pain evidence: many community HTF-overlay scripts [T6]; one author warns HTF candles may misalign with chart candles when OHLC data differs (search snippet of https://in.tradingview.com/script/GYBHpcbu-HTF-Candles-Overlay-Trendoscope, page not opened).
- Counter: available on TradingView as add-ons; UNVERIFIED that no native equivalent exists.
- Possible differentiator (INFERENCE): derive the HTF candle from the same series (no second feed, no misalignment) and reuse it as the preview of the timeframe-switch target (links to 4.2).
- Considered and parked: keyboard/screen-reader support (L#1440): real but low rubric weight.

## 6. RECOMMENDATIONS (opinion, not findings)
1. Keep both L4 originals, but reword the claims as in 4.1 and 4.2. Open the demo section on each with the prior art (TradingView left-edge setting; `has_empty_bars`; Highcharts `gapSize`).
2. Model integrity as explicit state: per-candle origin {live, history, repaired}; gap records {from, to, duration, cause: unknown | reconnect | feed-silent}; feed state {live, stale, reconnecting, repairing}. Render gap markers with duration, a distinct style for repaired candles, and a stale banner. (The ~10 s heartbeat cadence in `build_prompt_locked.md`, visible in `tests/fixtures/ws_events.json`, gives a natural stale threshold.)
3. Write one update-rules table and test it first: equal time = replace; newer = append; older but inside the retained window = repair path and mark repaired; older than the window = drop and count; duplicates idempotent. Five libraries differ or throw here (section 3, row 1).
4. Keep L7, but add gap markers with duration to fix the "gap size vanishes" problem (H#13516); keep real timestamps for labels, UTC default, `Intl` for other zones.
5. `destroy()`: idempotent; tear down only what the chart created (TradingView leaves the datafeed to the host [T11]); test by counting listeners, timers, rAF and ResizeObserver handles; handle canvas context loss and `visibilitychange` (U#1165).
6. Timeframe switch (4.2): store the anchor as a timestamp plus a target time span; after switching, wait for history, then clamp; show the anchor tick.
7. Build order for stretch items: live-follow lock (5.1) > time-zone labels (5.3) > HTF ghost candles (5.5) > range stats (5.4, weakest: TradingView has it). Touch (5.2) is mandatory, not stretch.
8. Before the demo (5 minutes): in TradingView, enable the left-edge setting and see whether span or bar count is preserved (Appendix A, V1); check for a jump-to-latest button (V6).
9. Cross-check of locked decisions (INFERENCE on cited facts): L6 Canvas2D matches the fast libraries (LWC [L8], uPlot [U3]; ECharts offers canvas or SVG [E5]; Highcharts is SVG-based [H2]). L7 logical index matches LWC [L#1426] and Highcharts' ordinal default [H4]; uPlot offers `distr:2` [U#261]. L2 edge-case logic in the chart core matches the pattern where the host must filter bad updates (LWC [L#592]) and where TradingView leaves the datafeed to the host [T11].

## Appendix A: UNVERIFIED register
- V1 TradingView web app: with the left-edge setting on, whether the visible time span or bar count is preserved after an interval switch.
- V2 Whether Advanced Charts has the same left-edge setting (not found on its Time scale page [T15]).
- V3 Advanced Charts access/licence terms beyond "free" + "Contact us" [T7]; its touch/mobile behaviour (docs nav entry "Mobile app development" not read) [T15]; keyboard navigation "added in v26.002" (claim by the author of L#1440).
- V4 That no native HTF-candle feature exists in TradingView (only scripts seen) [T6].
- V5 Highcharts: duplicate-X behaviour on `addPoint`; pricing; reconnect support. amCharts: licence terms, duplicate handling, Interval control behaviour, weekend-skip option, content of the "Gapless date axis" page. ECharts: order/duplicate behaviour on candlestick.
- V6 Whether TradingView's web app has a jump-to-latest control; whether any closed-source terminal (Bloomberg, Sierra Chart, NinjaTrader) marks backfilled candles or stale feeds.
- V7 NinjaTrader, Sierra Chart and dev.to statements come from search-result snippets only; the NinjaTrader page returned 404 to my fetch [G3,G4,G5]. TradingView HTF script pages and the Trendoscope warning also come from search results only [T6].
- V8 d3-scale being DOM-free (inference); band-scale "no invert" is based on absence in the fetched docs text [D3]; Highcharts multi-touch and accessibility claims are vendor marketing [H2].
- V9 The tail of two quotes was cut in my read: the L#1426 contributor reply and the U#261 owner reply; paraphrases above stay within the visible text.

## Appendix B: Source index
Patterns: L#n = https://github.com/tradingview/lightweight-charts/issues/n ; U#n = https://github.com/leeoniya/uPlot/issues/n ; E#n = https://github.com/apache/echarts/issues/n ; H#n = https://github.com/highcharts/highcharts/issues/n ; A#n = https://github.com/amcharts/amcharts5/issues/n ; Z#n = https://github.com/d3/d3-zoom/issues/n ; SO#n = https://stackoverflow.com/questions/n
- T1 https://www.tradingview.com/features/
- T2 https://www.tradingview.com/support/solutions/43000740649/
- T3 https://www.tradingview.com/blog/en/lock-chart-position-switch-intervals-48558
- T4 https://www.tradingview.com/support/solutions/43000516996/
- T5 https://in.tradingview.com/support/solutions/43000707985-fixed-range-volume-profile-drawing-tool/
- T6 https://www.tradingview.com/script/qFnvccaB/ and https://in.tradingview.com/scripts/highertimeframecandles/ (search results, not opened)
- T7 https://www.tradingview.com/advanced-charts/
- T8 https://www.tradingview.com/charting-library-docs/latest/connecting_data/Datafeed-API
- T9 https://www.tradingview.com/charting-library-docs/latest/api/interfaces/Charting_Library.LibrarySymbolInfo
- T10 https://www.tradingview.com/charting-library-docs/latest/api/interfaces/Charting_Library.IChartWidgetApi
- T11 https://www.tradingview.com/charting-library-docs/latest/api/interfaces/Charting_Library.IChartingLibraryWidget
- T12 https://www.tradingview.com/charting-library-docs/latest/ui_elements/Legend
- T13 https://www.tradingview.com/charting-library-docs/latest/ui_elements/market-status
- T14 https://tradingview.github.io/lightweight-charts/docs/product-comparison
- T15 https://www.tradingview.com/charting-library-docs/latest/ui_elements/Time-Scale
- L1 https://registry.npmjs.org/lightweight-charts/latest and https://api.npmjs.org/downloads/point/last-week/lightweight-charts
- L2 https://api.github.com/repos/tradingview/lightweight-charts (and /releases/latest)
- L3 https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi
- L4 https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ITimeScaleApi
- L5 https://tradingview.github.io/lightweight-charts/docs/api/interfaces/TimeScaleOptions
- L6 https://tradingview.github.io/lightweight-charts/docs/api/interfaces/IChartApi
- L7 https://tradingview.github.io/lightweight-charts/docs/time-zones
- L8 https://tradingview.github.io/lightweight-charts/docs/time-scale
- L9 https://tradingview.github.io/lightweight-charts/docs/api/interfaces/LayoutOptions and https://raw.githubusercontent.com/tradingview/lightweight-charts/master/README.md
- L10 https://tradingview.github.io/lightweight-charts/docs/api/interfaces/TrackingModeOptions
- L11 https://tradingview.github.io/lightweight-charts/docs/api/interfaces/HandleScaleOptions and https://tradingview.github.io/lightweight-charts/docs/api/interfaces/HandleScrollOptions
- H1 https://registry.npmjs.org/highcharts/latest ; https://api.npmjs.org/downloads/point/last-week/highcharts ; https://api.github.com/repos/highcharts/highcharts
- H2 https://www.highcharts.com/products/stock/
- H3 https://www.highcharts.com/errors/15/
- H4 https://api.highcharts.com/highstock/xAxis.ordinal
- H5 https://api.highcharts.com/highstock/plotOptions.series.gapSize
- H6 https://api.highcharts.com/highstock/plotOptions.series.dataGrouping ; https://api.highcharts.com/highstock/plotOptions.series.dataGrouping.forced ; https://api.highcharts.com/highstock/rangeSelector.buttons.dataGrouping
- H7 https://api.highcharts.com/class-reference/Highcharts.Series#addPoint
- H8 https://api.highcharts.com/class-reference/Highcharts.Chart
- H9 https://api.highcharts.com/highstock/chart.pinchType
- H10 https://www.highcharts.com/license
- A1 https://registry.npmjs.org/@amcharts%2famcharts5/latest ; A1b https://api.github.com/repos/amcharts/amcharts5
- A2 https://www.amcharts.com/docs/v5/charts/stock/
- A3 https://www.amcharts.com/docs/v5/charts/xy-chart/axes/date-axis/
- A4 https://www.amcharts.com/docs/v5/getting-started/root-element/
- A5 https://www.amcharts.com/docs/v5/concepts/data/
- A6 https://www.amcharts.com/docs/v5/charts/xy-chart/zoom-and-pan/
- A7 https://www.amcharts.com/docs/v5/charts/stock/toolbar/interval-control/
- A8 https://www.amcharts.com/docs/v5/getting-started/
- E1 https://registry.npmjs.org/echarts/latest ; E1b https://api.github.com/repos/apache/echarts
- E2 https://github.com/apache/echarts-doc/blob/master/en/api/echarts-instance.md
- E3 https://github.com/apache/echarts-doc/blob/master/en/option/series/candlestick.md
- E4 https://github.com/apache/echarts-doc/blob/master/en/option/component/data-zoom-inside.md
- E5 https://echarts.apache.org/handbook/en/best-practices/canvas-vs-svg/
- E6 https://echarts.apache.org/handbook/en/how-to/data/dynamic-data/
- U1 https://registry.npmjs.org/uplot/latest ; U1b https://api.github.com/repos/leeoniya/uPlot (and /releases/latest)
- U2 https://github.com/leeoniya/uPlot/blob/master/README.md
- U3 https://github.com/leeoniya/uPlot/blob/master/docs/README.md
- D1 https://registry.npmjs.org/d3/latest ; https://registry.npmjs.org/d3-scale/latest ; https://registry.npmjs.org/d3-zoom/latest ; https://registry.npmjs.org/d3fc/latest
- D2 https://d3js.org/d3-zoom
- D3 https://d3js.org/d3-scale/band
- D4 https://github.com/d3fc/d3fc/blob/master/packages/d3fc-discontinuous-scale/README.md
- D5 https://api.github.com/repos/d3fc/d3fc
- G1 https://grafana.com/docs/grafana/latest/panels-visualizations/visualizations/time-series/
- G2 https://help.atas.net/en/support/solutions/articles/72000660409-what-to-do-if-market-data-stops-updating-or-lags
- G3 https://forum.ninjatrader.com/forum/ninjatrader-8/platform-technical-support-aa/1174583-missing-candlesticks?p=1312746 (snippet only)
- G4 https://www.sierrachart.com/SupportBoard.php?ThreadID=75630 (snippet only)
- G5 https://dev.to/kels180/fix-stock-candlestick-gaps-after-resumption-websocket-snapshot-recovery-guide-5367 (snippet only)
- G6 https://api.stackexchange.com/2.3/tags/lightweight-charts;highcharts;echarts;amcharts5;uplot;d3.js;tradingview-api/info?site=stackoverflow
- G7 GitHub search API, reproducible: https://api.github.com/search/issues?q=repo:tradingview/lightweight-charts+is:issue+(measure+OR+ruler+OR+"drawing+tools")+in:title and https://api.github.com/search/issues?q=repo:tradingview/lightweight-charts+is:issue+(backfill+OR+reconnect+OR+stale+OR+"missing+candles"+OR+"missing+bars")
