// The browser chart: three stacked canvases, the headless core, the renderer and the input wiring.
// Everything it creates is registered with one DisposableBag, so destroy() undoes all of it.

import { ChartCore, createChartCore } from '../core/chart-core';
import type { ChartCoreEvents, ChartCoreOptions, CoreStats, PushResult } from '../core/chart-core';
import type { HistoryResult } from '../core/data/series-store';
import type { SeriesStore } from '../core/data/series-store';
import { LAYER_ALL, LAYER_MAIN, LAYER_OVERLAY } from '../core/layers';
import { isFollowingLive } from '../core/state/chart-state';
import type { VisibleRange } from '../core/state/chart-state';
import type { Bar, Tick, Timeframe } from '../core/types';
import { DisposableBag } from '../platform/disposable';
import { attachDomInput } from '../platform/dom-input';
import { DARK_THEME, LIGHT_THEME, backingSize, createRenderer, createScheduler, mergeTheme, priceDecimals } from '../render';
import type { ConnectionStatus, FrameInput, IntegrityBand, Renderer, Scheduler, Theme } from '../render';

export type { ConnectionStatus, IntegrityBand } from '../render';

export interface ChartOptions {
  symbol?: string | null;
  timeframe?: Timeframe;
  /** A preset, or overrides applied on top of the dark theme. */
  theme?: 'dark' | 'light' | Partial<Theme>;
  /** IANA zone for time labels (for example "UTC" or "Asia/Dubai"). Default: the browser's zone. */
  timeZone?: string;
  locale?: string;
  /** Fixed number of price decimals. Default: chosen from the price level when data loads. */
  priceDecimals?: number;
  showIntegrityLegend?: boolean;
  ariaLabel?: string;
  limits?: ChartCoreOptions['limits'];
  gestures?: ChartCoreOptions['gestures'];
  storeOptions?: ChartCoreOptions['storeOptions'];
  maxStores?: number;
  requestHistoryThresholdBars?: number;
}

export type ChartOptionUpdate = Pick<ChartOptions, 'theme' | 'timeZone' | 'locale' | 'priceDecimals' | 'showIntegrityLegend' | 'ariaLabel'>;

export interface LatencyStats {
  samples: number;
  lastMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
}

export interface ChartStats {
  /** Frames drawn so far. The chart draws only when something changed. */
  frames: number;
  lastDrawMs: number;
  avgDrawMs: number;
  /** Slowest of the last 120 draws. */
  maxDrawMs: number;
  /** Proxy receive time to the moment the frame carrying that tick was drawn. Needs `rt` on ticks and a clock offset. */
  latency: LatencyStats;
  bars: number;
  drawErrors: number;
  core: CoreStats;
}

export interface Chart {
  setSymbol(symbol: string | null): void;
  setHistory(timeframe: Timeframe, bars: readonly Bar[]): HistoryResult | null;
  prependHistory(timeframe: Timeframe, bars: readonly Bar[]): HistoryResult | null;
  /** Merges bars into existing history and marks the bars it changes as repaired. For refetches after a gap. */
  backfillHistory(timeframe: Timeframe, bars: readonly Bar[]): HistoryResult | null;
  pushTick(tick: Tick): PushResult;
  pushBar(bar: Bar, timeframe?: Timeframe): HistoryResult | null;
  /** Tells the chart a requested history page failed, so it may ask again. */
  historyFailed(timeframe: Timeframe): void;
  /** The proxy restarted: its sequence numbers start over. */
  newProxyRun(): void;
  setTimeframe(timeframe: Timeframe): void;
  getTimeframe(): Timeframe;
  getSymbol(): string | null;
  getSeries(): SeriesStore;
  /** Sizes follow the container by themselves; passing a size forces the container to that size. */
  resize(width?: number, height?: number): void;
  applyOptions(update: ChartOptionUpdate): void;
  scrollToLatest(): void;
  getVisibleRange(): VisibleRange | null;
  /** What the feed badge shows. */
  setConnection(status: ConnectionStatus): void;
  /** Stretches of time with no live data, shaded on the chart. */
  setIntegrityBands(bands: readonly IntegrityBand[]): void;
  /** Server clock minus client clock, in ms, used to turn a tick's proxy receive time into latency. */
  setClockOffset(ms: number): void;
  stats(): ChartStats;
  on<K extends keyof ChartCoreEvents>(event: K, handler: (payload: ChartCoreEvents[K]) => void): void;
  off<K extends keyof ChartCoreEvents>(event: K, handler: (payload: ChartCoreEvents[K]) => void): void;
  /** Removes every listener, observer, timer, frame request and element the chart created. Safe to call twice. */
  destroy(): void;
}

const EMPTY_STATS: ChartStats = {
  frames: 0,
  lastDrawMs: 0,
  avgDrawMs: 0,
  maxDrawMs: 0,
  latency: { samples: 0, lastMs: null, p50Ms: null, p95Ms: null },
  bars: 0,
  drawErrors: 0,
  core: { ticksApplied: 0, ticksDuplicate: 0, ticksSealed: 0, ticksRejected: 0, ticksIgnored: 0, barsRejected: 0, barsRepaired: 0, handlerErrors: 0 },
};

const SAMPLES = 120;

function resolveTheme(theme: ChartOptions['theme']): Theme {
  if (theme === undefined || theme === 'dark') return DARK_THEME;
  if (theme === 'light') return LIGHT_THEME;
  return mergeTheme(DARK_THEME, theme);
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

/** Creates a live chart inside `container`. The container needs a size (for example a height in CSS). */
export function createChart(container: HTMLElement, options: ChartOptions = {}): Chart {
  const bag = new DisposableBag();
  let destroyed = false;

  // ---- container: remember what we change so destroy() can put it back
  const touchedStyle = (el: HTMLElement, prop: 'position' | 'overflow' | 'userSelect' | 'minHeight', value: string): void => {
    const previous = el.style[prop];
    el.style[prop] = value;
    bag.add(() => {
      el.style[prop] = previous;
    });
  };
  if (getComputedStyle(container).position === 'static') touchedStyle(container, 'position', 'relative');
  touchedStyle(container, 'overflow', 'hidden');
  touchedStyle(container, 'userSelect', 'none');

  const makeCanvas = (): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.left = '0';
    canvas.style.top = '0';
    canvas.style.display = 'block';
    container.appendChild(canvas);
    bag.add(() => canvas.remove());
    return canvas;
  };
  const backgroundCanvas = makeCanvas();
  const mainCanvas = makeCanvas();
  const overlayCanvas = makeCanvas();
  const canvases = [backgroundCanvas, mainCanvas, overlayCanvas];
  const contexts = canvases.map((canvas) => canvas.getContext('2d'));
  const [bg, main, overlay] = contexts;
  if (bg === null || bg === undefined || main === null || main === undefined || overlay === null || overlay === undefined) {
    bag.dispose();
    throw new Error('wickchart: this browser cannot create a 2D canvas.');
  }
  const layers = { background: bg, main, overlay };

  // The top canvas takes the input, so the "Jump to latest" button above it keeps working normally.
  overlayCanvas.style.touchAction = 'none';
  overlayCanvas.style.cursor = 'crosshair';
  overlayCanvas.style.outline = 'none';
  overlayCanvas.tabIndex = 0;
  overlayCanvas.setAttribute('role', 'img');
  overlayCanvas.setAttribute('aria-label', options.ariaLabel ?? 'Price chart');

  // ---- state
  let theme = resolveTheme(options.theme);
  let timeZone = options.timeZone;
  let locale = options.locale;
  let fixedDecimals = options.priceDecimals;
  let decimals = fixedDecimals ?? 2;
  let showLegend = options.showIntegrityLegend ?? false;
  let ariaLabel = options.ariaLabel;
  let connection: ConnectionStatus = 'idle';
  let bands: readonly IntegrityBand[] = [];
  let clockOffsetMs = 0;
  let cssWidth = 0;
  let cssHeight = 0;
  let dpr = 0;
  let sized = false;
  let pendingRt: number | null = null;

  const frame: FrameInput = {
    state: undefined as unknown as FrameInput['state'],
    series: undefined as unknown as FrameInput['series'],
    timeframe: options.timeframe ?? '1m',
    nowMs: 0,
    connection,
    bands,
    showIntegrityLegend: showLegend,
  };

  let renderer: Renderer = createRenderer(layers, { theme, timeZone, locale });
  bag.add(() => renderer.destroy());

  let scheduler: Scheduler;
  const core: ChartCore = createChartCore({
    symbol: options.symbol,
    timeframe: options.timeframe,
    limits: options.limits,
    gestures: options.gestures,
    storeOptions: options.storeOptions,
    maxStores: options.maxStores,
    requestHistoryThresholdBars: options.requestHistoryThresholdBars,
    onInvalidate: (mask) => scheduler?.invalidate(mask),
  });
  bag.add(() => core.destroy());

  // ---- "Jump to latest" button (DOM, no innerHTML)
  const latestButton = document.createElement('button');
  latestButton.type = 'button';
  latestButton.textContent = 'Latest ›';
  latestButton.setAttribute('aria-label', 'Jump to the latest bar');
  latestButton.hidden = true;
  Object.assign(latestButton.style, {
    position: 'absolute',
    padding: '4px 10px',
    font: '600 12px system-ui, sans-serif',
    borderRadius: '4px',
    cursor: 'pointer',
    border: '1px solid transparent',
  });
  container.appendChild(latestButton);
  bag.add(() => latestButton.remove());
  const onLatest = (): void => core.scrollToLatest();
  latestButton.addEventListener('click', onLatest);
  bag.add(() => latestButton.removeEventListener('click', onLatest));

  const styleButton = (): void => {
    latestButton.style.background = theme.labelBackground;
    latestButton.style.color = theme.labelText;
    latestButton.style.borderColor = theme.axisBorder;
  };
  const placeButton = (): void => {
    const layout = renderer.layout();
    latestButton.style.right = `${layout.width - layout.plot.width + 12}px`;
    latestButton.style.bottom = `${layout.height - layout.plot.height + 12}px`;
  };
  styleButton();

  const updateButton = (): void => {
    const series = core.getSeries();
    const show = series.length > 0 && !isFollowingLive(core.getState(), series);
    if (latestButton.hidden === show) latestButton.hidden = !show;
  };

  // ---- frame statistics
  const drawTimes = new Float64Array(SAMPLES);
  let drawCount = 0;
  let avgDraw = 0;
  let drawErrors = 0;
  const latencies: number[] = [];
  let latencyHead = 0;
  let lastLatency: number | null = null;

  const drawFrame = (mask: number): void => {
    if (destroyed || !sized) return;
    const started = performance.now();
    frame.state = core.getState();
    frame.series = core.getSeries();
    frame.timeframe = core.getTimeframe();
    frame.nowMs = Date.now();
    frame.connection = connection;
    frame.bands = bands;
    frame.showIntegrityLegend = showLegend;
    try {
      renderer.draw(mask, frame);
    } catch (error) {
      drawErrors++;
      if (drawErrors === 1) console.error('wickchart: drawing failed', error);
    }
    const spent = performance.now() - started;
    drawTimes[drawCount % SAMPLES] = spent;
    drawCount++;
    avgDraw = drawCount === 1 ? spent : avgDraw * 0.9 + spent * 0.1;
    if (pendingRt !== null && (mask & LAYER_MAIN) !== 0) {
      const latency = Date.now() + clockOffsetMs - pendingRt;
      pendingRt = null;
      if (Number.isFinite(latency)) {
        lastLatency = Math.max(0, latency);
        if (latencies.length < SAMPLES) latencies.push(lastLatency);
        else latencies[latencyHead++ % SAMPLES] = lastLatency;
      }
    }
    updateButton();
  };

  scheduler = createScheduler({
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (id) => cancelAnimationFrame(id),
    draw: drawFrame,
  });
  bag.add(() => scheduler.destroy());

  // ---- sizing
  const applySize = (force: boolean): void => {
    if (destroyed) return;
    const rect = container.getBoundingClientRect();
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    const ratio = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    if (width < 1 || height < 1) return; // hidden or not laid out yet: keep the last good size
    if (!force && width === cssWidth && height === cssHeight && ratio === dpr) return;
    cssWidth = width;
    cssHeight = height;
    dpr = ratio;
    const backing = backingSize(width, height, ratio);
    for (const canvas of canvases) {
      canvas.width = backing.width; // resetting the backing store also resets the context, so the renderer re-applies its transform
      canvas.height = backing.height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    renderer.resize(width, height, ratio);
    sized = true;
    relayout();
  };

  /** After anything that can move the plot (resize, theme, price decimals): size the core to the plot and redraw. */
  const relayout = (): void => {
    const { plot } = renderer.layout();
    core.resize(plot.width, plot.height);
    placeButton();
    scheduler.invalidate(LAYER_ALL);
  };

  let resizeFrame: number | null = null;
  const scheduleResize = (): void => {
    if (destroyed || resizeFrame !== null) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null;
      applySize(false);
    });
  };
  bag.add(() => {
    if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
    resizeFrame = null;
  });

  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(scheduleResize);
    observer.observe(container);
    bag.add(() => observer.disconnect());
  }

  // Moving the window to another screen, or browser zoom, changes the pixel ratio without resizing the container.
  let mediaQuery: MediaQueryList | null = null;
  const onRatioChange = (): void => {
    watchRatio();
    scheduleResize();
  };
  const watchRatio = (): void => {
    mediaQuery?.removeEventListener('change', onRatioChange);
    mediaQuery = typeof matchMedia === 'function' ? matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`) : null;
    mediaQuery?.addEventListener('change', onRatioChange);
  };
  watchRatio();
  bag.add(() => {
    mediaQuery?.removeEventListener('change', onRatioChange);
    mediaQuery = null;
  });

  // ---- input
  const detachInput = attachDomInput({
    element: overlayCanvas,
    layout: () => renderer.layout(),
    sink: core,
    now: () => performance.now(),
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (id) => cancelAnimationFrame(id),
    visibility: { target: document, hidden: () => document.hidden },
  });
  bag.add(detachInput);

  // ---- countdown and accessible summary: one timer, aligned to wall-clock seconds, cleared on destroy
  let secondTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSummary = '';
  const summary = (): string => {
    const series = core.getSeries();
    const last = series.lastBar();
    const name = `${core.getSymbol() ?? ''} ${core.getTimeframe()}`.trim();
    if (last === undefined) return `${ariaLabel ?? 'Price chart'}${name === '' ? '' : `: ${name}`}, no data`;
    const change = last.open === 0 ? 0 : ((last.close - last.open) / last.open) * 100;
    return `${ariaLabel ?? 'Price chart'}: ${name}, last price ${last.close.toFixed(decimals)}, ${change >= 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(2)} percent on the latest bar, ${series.length} bars`;
  };
  const everySecond = (): void => {
    secondTimer = null;
    if (destroyed) return;
    if (core.getSeries().length > 0) scheduler.invalidate(LAYER_MAIN); // the candle-close countdown
    const text = summary();
    if (text !== lastSummary) {
      lastSummary = text;
      overlayCanvas.setAttribute('aria-label', text);
    }
    secondTimer = setTimeout(everySecond, 1005 - (Date.now() % 1000));
  };
  secondTimer = setTimeout(everySecond, 1005 - (Date.now() % 1000));
  bag.add(() => {
    if (secondTimer !== null) clearTimeout(secondTimer);
    secondTimer = null;
  });

  // ---- data helpers
  /** Price decimals follow the price level, but only when data is loaded, so labels never change width mid-stream. */
  const syncDecimals = (): void => {
    if (fixedDecimals !== undefined) return;
    const last = core.getSeries().lastBar();
    if (last === undefined) return;
    const wanted = priceDecimals(last.close);
    if (wanted === decimals) return;
    decimals = wanted;
    renderer.setPriceDecimals(decimals);
    if (sized) relayout();
  };

  applySize(true);
  if (fixedDecimals !== undefined) renderer.setPriceDecimals(fixedDecimals);

  const guard = <T>(fallback: T, run: () => T): T => (destroyed ? fallback : run());

  const chart: Chart = {
    setSymbol: (symbol) => {
      if (destroyed) return;
      core.setSymbol(symbol);
      pendingRt = null;
    },
    setHistory: (timeframe, bars) =>
      guard(null, () => {
        const result = core.setHistory(timeframe, bars);
        syncDecimals();
        return result;
      }),
    prependHistory: (timeframe, bars) => guard(null, () => core.prependHistory(timeframe, bars)),
    backfillHistory: (timeframe, bars) => guard(null, () => core.backfillHistory(timeframe, bars)),
    pushTick: (tick) =>
      guard<PushResult>({ status: 'ignored' }, () => {
        const result = core.pushTick(tick);
        if (result.status === 'applied' && tick.rt !== undefined && pendingRt === null) pendingRt = tick.rt;
        return result;
      }),
    pushBar: (bar, timeframe) => guard(null, () => core.pushBar(bar, timeframe)),
    historyFailed: (timeframe) => {
      if (!destroyed) core.historyFailed(timeframe);
    },
    newProxyRun: () => {
      if (!destroyed) core.newProxyRun();
    },
    setTimeframe: (timeframe) => {
      if (destroyed) return;
      core.setTimeframe(timeframe);
      syncDecimals();
    },
    getTimeframe: () => core.getTimeframe(),
    getSymbol: () => core.getSymbol(),
    getSeries: () => core.getSeries(),
    resize: (width, height) => {
      if (destroyed) return;
      if (width !== undefined && width > 0) container.style.width = `${width}px`;
      if (height !== undefined && height > 0) container.style.height = `${height}px`;
      applySize(true);
    },
    applyOptions: (update) => {
      if (destroyed) return;
      let rebuild = false;
      if (update.theme !== undefined) {
        theme = resolveTheme(update.theme);
        styleButton();
        renderer.setTheme(theme);
      }
      if (update.timeZone !== undefined && update.timeZone !== timeZone) {
        timeZone = update.timeZone;
        rebuild = true;
      }
      if (update.locale !== undefined && update.locale !== locale) {
        locale = update.locale;
        rebuild = true;
      }
      if (update.priceDecimals !== undefined) {
        fixedDecimals = update.priceDecimals;
        decimals = update.priceDecimals;
        renderer.setPriceDecimals(decimals);
      }
      if (update.showIntegrityLegend !== undefined) showLegend = update.showIntegrityLegend;
      if (update.ariaLabel !== undefined) {
        ariaLabel = update.ariaLabel;
        lastSummary = '';
      }
      if (rebuild) {
        // Time zone and locale are fixed per renderer, so make a new one on the same canvases.
        renderer.destroy();
        renderer = createRenderer(layers, { theme, timeZone, locale });
        renderer.setPriceDecimals(decimals);
        renderer.resize(cssWidth, cssHeight, dpr);
      }
      if (sized) relayout();
    },
    scrollToLatest: () => core.scrollToLatest(),
    getVisibleRange: () => core.getVisibleRange(),
    setConnection: (status) => {
      if (destroyed || status === connection) return;
      connection = status;
      scheduler.invalidate(LAYER_MAIN | LAYER_OVERLAY);
    },
    setIntegrityBands: (next) => {
      if (destroyed) return;
      bands = next;
      scheduler.invalidate(LAYER_MAIN | LAYER_OVERLAY);
    },
    setClockOffset: (ms) => {
      if (!destroyed && Number.isFinite(ms)) clockOffsetMs = ms;
    },
    stats: () => {
      if (destroyed) return EMPTY_STATS;
      const sorted = [...latencies].sort((a, b) => a - b);
      let max = 0;
      for (let i = 0; i < Math.min(drawCount, SAMPLES); i++) max = Math.max(max, drawTimes[i]!);
      return {
        frames: drawCount,
        lastDrawMs: drawCount === 0 ? 0 : drawTimes[(drawCount - 1) % SAMPLES]!,
        avgDrawMs: avgDraw,
        maxDrawMs: max,
        latency: { samples: sorted.length, lastMs: lastLatency, p50Ms: percentile(sorted, 0.5), p95Ms: percentile(sorted, 0.95) },
        bars: core.getSeries().length,
        drawErrors,
        core: core.stats(),
      };
    },
    on: (event, handler) => {
      if (!destroyed) core.on(event, handler);
    },
    off: (event, handler) => {
      if (!destroyed) core.off(event, handler);
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      bag.dispose();
    },
  };
  return chart;
}
