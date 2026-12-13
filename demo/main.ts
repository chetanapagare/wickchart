// The demo app: wires the chart, the proxy feed, history loading, the integrity layer and the fault injector.
// Everything the page builds is created with createElement/CSSOM (no innerHTML), so the strict CSP holds.

import { createChart } from '../src/api/create-chart';
import type { Chart } from '../src/api/create-chart';
import { isTimeframe } from '../src/core/data/timeframes';
import { IntegrityTracker } from '../src/core/integrity';
import type { Tick, Timeframe } from '../src/core/types';
import { ChaosInjector } from '../src/feed/chaos';
import type { ChaosMode } from '../src/feed/chaos';
import { deriveConnection } from '../src/feed/connection';
import type { DisplayConnection } from '../src/feed/connection';
import { HistoryLoader } from '../src/feed/history-loader';
import type { LoadState } from '../src/feed/history-loader';
import type { FeedSourceKind, UpstreamStatus } from '../src/feed/protocol';
import { ProxyClient } from '../src/feed/proxy-client';
import type { ConnectionStatus as LinkStatus } from '../src/feed/proxy-client';
import { fmtInt, fmtMs, startFpsMeter } from './perf';
import type { FpsMeter } from './perf';

const SYMBOLS = [
  { id: 'BTC/USD', label: 'BTC/USD · Bitcoin' },
  { id: 'ETH/USD', label: 'ETH/USD · Ethereum' },
  { id: 'EUR/USD', label: 'EUR/USD · Euro' },
  { id: 'AAPL', label: 'AAPL · Apple' },
  { id: 'TSLA', label: 'TSLA · Tesla' },
] as const;
const TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '1h', '1d'];
const LOCAL_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const CONNECTION_LABEL: Record<DisplayConnection, string> = {
  live: 'Live',
  reconnecting: 'Reconnecting…',
  stale: 'Stale: no ticks',
  down: 'Feed down',
  simulated: 'Simulated feed',
  idle: 'Waiting for ticks',
};

const byId = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`wickchart demo: #${id} is missing from the page`);
  return node as T;
};

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage can be blocked
  }
}
function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = className;
  node.textContent = label;
  node.addEventListener('click', onClick);
  return node;
}

function setRows(list: HTMLElement, rows: ReadonlyArray<readonly [string, string]>): void {
  while (list.children.length < rows.length * 2) {
    list.appendChild(document.createElement('dt'));
    list.appendChild(document.createElement('dd'));
  }
  rows.forEach(([name, value], i) => {
    const dt = list.children[i * 2] as HTMLElement;
    const dd = list.children[i * 2 + 1] as HTMLElement;
    if (dt.textContent !== name) dt.textContent = name;
    if (dd.textContent !== value) dd.textContent = value;
  });
}

function main(): void {
  const params = new URLSearchParams(location.search);
  const wantedSymbol = params.get('symbol');
  const wantedFrame = params.get('tf');
  let symbol: string = SYMBOLS.some((s) => s.id === wantedSymbol) ? (wantedSymbol as string) : 'BTC/USD';
  let timeframe: Timeframe = isTimeframe(wantedFrame) ? wantedFrame : '1m';
  let theme: 'dark' | 'light' = readPref('wc-theme') === 'light' ? 'light' : 'dark';
  let zone = readPref('wc-tz') ?? '';

  const root = document.documentElement;
  root.dataset.theme = theme;

  // ------------------------------------------------------------ chart + feed
  const chartEl = byId('chart');
  const chart: Chart = createChart(chartEl, {
    symbol,
    timeframe,
    theme,
    timeZone: zone === '' ? LOCAL_ZONE : zone,
    showIntegrityLegend: true,
    ariaLabel: 'Live candlestick chart',
  });

  const integrity = new IntegrityTracker({ staleAfterMs: 30_000 });
  integrity.reset(Date.now());

  let link: LinkStatus = 'connecting';
  let upstream: UpstreamStatus | null = null;
  let source: FeedSourceKind = 'live';
  let everLive = false;
  const loaded = new Set<Timeframe>([timeframe]);
  let gapEvents = 0;
  const lastBackfill = new Map<Timeframe, number>();

  // ------------------------------------------------------------ page state (loading / empty / error)
  const stateEl = byId('state');
  const stateTitle = byId('state-title');
  const stateText = byId('state-text');
  const stateAction = byId<HTMLButtonElement>('state-action');
  let loadingTimer: number | null = null;
  let actionHandler: (() => void) | null = null;
  stateAction.addEventListener('click', () => actionHandler?.());

  const showState = (kind: 'loading' | 'error' | 'empty' | null, title = '', text = '', action?: { label: string; run: () => void }): void => {
    if (loadingTimer !== null) window.clearTimeout(loadingTimer);
    loadingTimer = null;
    chartEl.setAttribute('aria-busy', kind === 'loading' ? 'true' : 'false');
    if (kind === null) {
      stateEl.hidden = true;
      return;
    }
    const apply = (): void => {
      stateEl.dataset.kind = kind;
      stateTitle.textContent = title;
      stateText.textContent = text;
      stateAction.hidden = action === undefined;
      if (action !== undefined) stateAction.textContent = action.label;
      actionHandler = action?.run ?? null;
      stateEl.hidden = false;
    };
    // Fast loads never flash the spinner: it appears only if loading takes a moment.
    if (kind === 'loading') loadingTimer = window.setTimeout(apply, 220);
    else apply();
  };

  const ERROR_TEXT: Record<string, string> = {
    network: 'The server could not be reached. Check your connection.',
    timeout: 'The server took too long to answer.',
    http: 'The server could not provide this history right now.',
    invalid: 'The server answered with data the chart could not read.',
  };

  const noticeEl = byId('notice');
  let noticeTimer: number | null = null;
  const notify = (message: string): void => {
    noticeEl.textContent = message;
    noticeEl.hidden = false;
    if (noticeTimer !== null) window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => {
      noticeEl.hidden = true;
    }, 6000);
  };

  const sourceNote = byId('source-note');
  const renderLoadState = (state: LoadState): void => {
    switch (state.kind) {
      case 'idle':
        showState(null);
        break;
      case 'loading':
        showState('loading', `Loading ${state.symbol} ${state.timeframe}…`, 'Fetching history');
        break;
      case 'ready':
        showState(null);
        if (state.stale) notify('Showing cached history: live history is temporarily unavailable.');
        break;
      case 'empty':
        showState('empty', `No data for ${state.symbol} ${state.timeframe}`, 'The market may be closed, or this symbol has no history at this interval.', symbol === 'BTC/USD' ? undefined : { label: 'Switch to BTC/USD', run: () => changeSymbol('BTC/USD') });
        break;
      case 'error':
        showState('error', `Couldn't load ${state.symbol} ${state.timeframe}`, ERROR_TEXT[state.code] ?? 'Something went wrong.', { label: 'Retry', run: state.retry });
        break;
    }
  };

  const loader = new HistoryLoader({ chart, onState: renderLoadState, onNotice: notify, pageSize: 500 });
  chart.on('requestHistory', (request) => {
    if (request.before === null) loaded.add(request.timeframe);
    loader.request(request);
  });

  const backfill = (frames: readonly Timeframe[]): void => {
    void loader.backfill(frames);
    const now = Date.now();
    for (const frame of frames) lastBackfill.set(frame, now);
  };

  chart.on('gapDetected', (gap) => {
    gapEvents++;
    notify(`Gap detected: ${gap.missingBars} missing ${gap.timeframe} bar${gap.missingBars === 1 ? '' : 's'}. Refetching to repair.`);
    const last = lastBackfill.get(gap.timeframe) ?? 0;
    if (Date.now() - last > 15_000) backfill([gap.timeframe]);
  });

  // ------------------------------------------------------------ connection status
  const pill = byId('connection');
  const refreshConnection = (): void => {
    const now = Date.now();
    const health = integrity.check(now);
    const display = deriveConnection({ link, upstream, source, health });
    chart.setConnection(display);
    pill.dataset.state = display;
    const rtt = client.rttMs;
    const text = CONNECTION_LABEL[display] + (display === 'live' && rtt !== null ? ` · ${Math.round(rtt)} ms` : '');
    if (pill.textContent !== text) pill.textContent = text;
    sourceNote.textContent = source === 'replay' ? 'Simulated data: no market feed key on this server' : 'Data: Twelve Data';
  };

  // ------------------------------------------------------------ feed
  let counters = { applied: 0, duplicate: 0, sealed: 0, rejected: 0, ignored: 0 };
  const deliver = (tick: Tick): void => {
    if (tick.symbol === chart.getSymbol()) integrity.tick(Date.now());
    const result = chart.pushTick(tick);
    counters[result.status]++;
  };

  const chaos = new ChaosInjector({
    deliver,
    timers: { setTimeout: (fn, ms) => window.setTimeout(fn, ms), clearTimeout: (id) => window.clearTimeout(id as number) },
    onModeChange: (mode) => renderChaosButtons(mode),
  });

  const client: ProxyClient = new ProxyClient({
    url: `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`,
    firstPingDelayMs: 1000,
    handlers: {
      onStatus: (status) => {
        const wasLive = link === 'live';
        link = status;
        if (status === 'live') {
          integrity.linkLive(true, Date.now());
          if (everLive) {
            notify('Reconnected. Refetching history to repair any gap.');
            backfill([...loaded]);
          }
          everLive = true;
        } else if (wasLive) {
          integrity.linkLive(false, Date.now());
        }
        refreshConnection();
      },
      onTick: (tick) => chaos.push(tick),
      onResync: (_symbol, ticks) => {
        for (const tick of ticks) deliver(tick); // replayed after a reconnect; bypasses fault injection
      },
      onRefetch: () => backfill([...loaded]),
      onRun: (_sid, changed, kind) => {
        source = kind;
        if (changed) chart.newProxyRun();
        refreshConnection();
      },
      onUpstream: (status, kind) => {
        upstream = status;
        source = kind;
        refreshConnection();
      },
      onError: (message) => notify(message),
    },
  });
  client.subscribe([symbol]);
  client.start();

  // ------------------------------------------------------------ toolbar
  const symbolSelect = byId<HTMLSelectElement>('symbol');
  for (const item of SYMBOLS) {
    const option = document.createElement('option');
    option.value = item.id;
    option.textContent = item.label;
    symbolSelect.appendChild(option);
  }
  symbolSelect.value = symbol;
  symbolSelect.addEventListener('change', () => changeSymbol(symbolSelect.value));

  const frameBox = byId('timeframes');
  const frameButtons = new Map<Timeframe, HTMLButtonElement>();
  for (const frame of TIMEFRAMES) {
    const node = button(frame, 'seg', () => changeTimeframe(frame));
    frameButtons.set(frame, node);
    frameBox.appendChild(node);
  }
  const syncFrameButtons = (): void => {
    for (const [frame, node] of frameButtons) node.setAttribute('aria-pressed', String(frame === timeframe));
  };
  syncFrameButtons();

  const updateUrl = (): void => {
    const next = new URLSearchParams(location.search);
    next.set('symbol', symbol);
    next.set('tf', timeframe);
    history.replaceState(null, '', `${location.pathname}?${next.toString()}`);
  };

  function changeSymbol(next: string): void {
    if (next === symbol || !SYMBOLS.some((s) => s.id === next)) return;
    const previous = symbol;
    symbol = next;
    symbolSelect.value = next;
    loader.reset();
    loaded.clear();
    loaded.add(timeframe);
    lastBackfill.clear();
    client.unsubscribe([previous]);
    client.subscribe([next]);
    integrity.reset(Date.now());
    chart.setIntegrityBands([]);
    counters = { applied: 0, duplicate: 0, sealed: 0, rejected: 0, ignored: 0 };
    gapEvents = 0;
    chart.setSymbol(next); // asks for the newest page of the current timeframe
    updateUrl();
    refreshConnection();
  }

  function changeTimeframe(next: Timeframe): void {
    if (next === timeframe) return;
    timeframe = next;
    syncFrameButtons();
    loaded.add(next);
    chart.setTimeframe(next); // instant when cached; otherwise it asks for history
    if (chart.getSeries().length > 0) showState(null);
    updateUrl();
  }

  const themeButton = byId<HTMLButtonElement>('btn-theme');
  themeButton.addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = theme;
    writePref('wc-theme', theme);
    chart.applyOptions({ theme });
  });

  const zoneSelect = byId<HTMLSelectElement>('tz');
  zoneSelect.value = zone;
  zoneSelect.addEventListener('change', () => {
    zone = zoneSelect.value;
    writePref('wc-tz', zone);
    chart.applyOptions({ timeZone: zone === '' ? LOCAL_ZONE : zone });
  });

  const legendButton = byId<HTMLButtonElement>('btn-legend');
  legendButton.addEventListener('click', () => {
    const on = legendButton.getAttribute('aria-pressed') !== 'true';
    legendButton.setAttribute('aria-pressed', String(on));
    chart.applyOptions({ showIntegrityLegend: on });
  });

  // ------------------------------------------------------------ panels
  const perfPanel = byId('perf-panel');
  const perfButton = byId<HTMLButtonElement>('btn-perf');
  const perfList = byId('perf-list');
  const chaosPanel = byId('chaos-panel');
  const chaosButton = byId<HTMLButtonElement>('btn-chaos');
  const chaosList = byId('chaos-list');
  const chaosButtons = byId('chaos-buttons');
  let fpsMeter: FpsMeter | null = null;
  let panelTimer: number | null = null;

  const renderPanels = (): void => {
    if (!perfPanel.hidden) {
      const stats = chart.stats();
      setRows(perfList, [
        ['Frame rate', fpsMeter?.fps == null ? '–' : `${fpsMeter.fps.toFixed(0)} fps`],
        ['Draw time (avg)', fmtMs(stats.avgDrawMs, 2)],
        ['Draw time (worst of 120)', fmtMs(stats.maxDrawMs, 2)],
        ['Proxy to screen (median)', fmtMs(stats.latency.p50Ms, 0)],
        ['Proxy to screen (95th)', fmtMs(stats.latency.p95Ms, 0)],
        ['Proxy to screen (last)', fmtMs(stats.latency.lastMs, 0)],
        ['Round trip to proxy', fmtMs(client.rttMs, 0)],
        ['Bars on screen series', fmtInt(stats.bars)],
        ['Frames drawn', fmtInt(stats.frames)],
        ['Ticks applied', fmtInt(stats.core.ticksApplied)],
      ]);
    }
    if (!chaosPanel.hidden) {
      const injected = chaos.stats();
      const core = chart.stats().core;
      setRows(chaosList, [
        ['Duplicates injected', fmtInt(injected.duplicated)],
        ['Ticks delivered late', fmtInt(injected.reordered)],
        ['Ticks dropped', fmtInt(injected.dropped)],
        ['Ticks delayed', fmtInt(injected.delayed)],
        ['Duplicates ignored by chart', fmtInt(core.ticksDuplicate)],
        ['Late ticks sealed out', fmtInt(core.ticksSealed)],
        ['Bars repaired', fmtInt(core.barsRepaired)],
        ['Gaps detected', fmtInt(gapEvents)],
      ]);
    }
  };
  const syncPanelTimer = (): void => {
    const needed = !perfPanel.hidden || !chaosPanel.hidden;
    if (needed && panelTimer === null) panelTimer = window.setInterval(renderPanels, 500);
    if (!needed && panelTimer !== null) {
      window.clearInterval(panelTimer);
      panelTimer = null;
    }
  };
  const togglePerf = (): void => {
    const show = perfPanel.hidden;
    perfPanel.hidden = !show;
    perfButton.setAttribute('aria-pressed', String(show));
    if (show) fpsMeter = startFpsMeter();
    else {
      fpsMeter?.stop();
      fpsMeter = null;
    }
    renderPanels();
    syncPanelTimer();
  };
  perfButton.addEventListener('click', togglePerf);
  document.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement | null;
    if (event.key.toLowerCase() !== 'p' || event.ctrlKey || event.metaKey || event.altKey) return;
    if (target !== null && (target.tagName === 'SELECT' || target.tagName === 'INPUT')) return;
    togglePerf();
  });

  const chaosModes: ReadonlyArray<{ mode: ChaosMode; label: string }> = [
    { mode: 'duplicates', label: 'Duplicates' },
    { mode: 'reorder', label: 'Out of order' },
    { mode: 'gap', label: 'Gap (150 s)' },
    { mode: 'slow', label: 'Slow link (3 s)' },
  ];
  const modeButtons = new Map<ChaosMode, HTMLButtonElement>();
  for (const item of chaosModes) {
    const node = button(item.label, 'btn', () => setChaos(chaos.mode === item.mode ? 'off' : item.mode));
    node.setAttribute('aria-pressed', 'false');
    modeButtons.set(item.mode, node);
    chaosButtons.appendChild(node);
  }
  chaosButtons.appendChild(button('Drop connection', 'btn', () => client.simulateDrop()));
  chaosButtons.appendChild(button('Stop all', 'btn', () => setChaos('off')));
  function renderChaosButtons(active: ChaosMode): void {
    for (const [mode, node] of modeButtons) node.setAttribute('aria-pressed', String(mode === active));
  }
  function setChaos(mode: ChaosMode): void {
    chaos.setMode(mode);
    renderChaosButtons(chaos.mode);
  }
  chaosButton.addEventListener('click', () => {
    const show = chaosPanel.hidden;
    chaosPanel.hidden = !show;
    chaosButton.setAttribute('aria-pressed', String(show));
    renderPanels();
    syncPanelTimer();
  });

  // ------------------------------------------------------------ housekeeping
  const everySecond = window.setInterval(() => {
    refreshConnection();
    chart.setIntegrityBands(integrity.bands(Date.now()));
    if (client.rttMs !== null) chart.setClockOffset(client.clockOffsetMs);
  }, 1000);

  window.addEventListener('pagehide', () => {
    window.clearInterval(everySecond);
    if (panelTimer !== null) window.clearInterval(panelTimer);
    fpsMeter?.stop();
    client.close();
    chaos.dispose();
    loader.dispose();
    chart.destroy();
  });

  if (params.has('debug')) (window as unknown as { __wc: unknown }).__wc = { chart, client, chaos, integrity, loader };

  loader.request({ timeframe, before: null });
  refreshConnection();
}

main();
