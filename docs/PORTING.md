# Porting wickchart to Flutter

The browser implementation is deliberately split so the chart behavior can be reused without a DOM or JavaScript runtime.

## Portable core

`src/core` has no DOM, Node APIs, clocks, timers, randomness, or browser globals. It owns:

- `SeriesStore`: columnar OHLCV data, deduplication, ordering, sealing, gap flags, and repaired bars.
- `TimeScale` and `PriceScale`: coordinate mapping, clamping, zoom, pan, and nice ticks.
- `ChartState`: immutable view state and time-anchored timeframe switching.
- `GestureMachine`: pointer, wheel, keyboard, touch, pinch, and inertia state.
- `ChartCore`: the headless facade, event surface, history requests, and invalidation masks.

The core is compiled separately with no DOM or Node typings. A Flutter port should keep these rules and replace only the platform adapters.

## Data model

Each bar is a fixed set of values:

```text
time, open, high, low, close, volume?
```

The ordering key is `(time, seq)`. History uses `-Infinity` for its key, while live ticks carry a proxy-issued sequence. Open comes from the lowest key and close from the highest; high and low are extrema. This makes duplicate and out-of-order application deterministic.

The store keeps a bounded sequence window for duplicate detection and a capacity for bars. Late ticks for history-owned closed bars are sealed. A reconnect backfill can repair bars without overwriting the live close.

## Coordinate mapping

The time scale uses logical bar indices, not a continuous epoch axis. A bar at index `i` occupies `[i - 0.5, i + 0.5)`. Gaps have no width and are represented by flags. The mapping is piecewise linear and invertible:

```text
indexToX = width - (rightIndex - index) * barSpacing
xToIndex = rightIndex - (width - x) / barSpacing
```

The price scale maps a visible price range to the plot height and can be auto-fit or manually adjusted. Refit only after a data or view change that can affect the visible range.

## State and gestures

`ChartState` is immutable. Every transition returns a new state, so a Flutter implementation can use a reducer or a small state object with the same transition functions.

Gesture actions are platform-neutral:

```text
pan, pan-bars, zoom, crosshair, crosshair-hide,
price-scale-drag, price-scale-reset,
scroll-to-latest, scroll-to-start
```

The browser adapter converts Pointer Events, wheel events, and keys into these actions. Flutter should convert gestures into the same action shapes and leave chart semantics in the core.

## Rendering boundary

The renderer receives state plus visible series data and draws three logical layers:

1. grid, axes, and labels
2. candles, volume, and price line
3. crosshair, legend, and integrity markers

The browser implementation uses Canvas2D. Flutter can implement the same `Renderer` contract with `CustomPainter` and `CustomPaint`. The core emits a layer bitmask so a platform only redraws affected layers.

## Lifecycle

`createChartCore` and `createChart` expose:

```text
setSymbol
setHistory
prependHistory
backfillHistory
pushTick
pushBar
setTimeframe
resize
destroy
```

`destroy()` must stop timers and animation frames, remove listeners and observers, clear handlers, and release series data. The browser E2E proof creates and destroys 500 instances and verifies zero active listeners, timers, and animation frames after cleanup.

## Flutter implementation order

1. Port `SeriesStore` and update rules with property tests.
2. Port `TimeScale`, `PriceScale`, and time mapping.
3. Port `ChartState` and `GestureMachine`.
4. Implement `CustomPainter` for the three layers.
5. Connect Flutter gestures and resize callbacks.
6. Reuse the same WebSocket protocol and normalized tick shape.

The browser and Flutter implementations should share the same test vectors for merge order, gap detection, coordinate round trips, and timeframe anchoring.
