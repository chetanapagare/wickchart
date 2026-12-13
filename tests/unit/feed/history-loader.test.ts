import { describe, expect, it } from 'vitest';
import { HistoryError } from '../../../src/feed/history-client';
import type { FetchHistoryOptions, HistoryPayload } from '../../../src/feed/history-client';
import { HistoryLoader } from '../../../src/feed/history-loader';
import type { LoadState, LoaderChart } from '../../../src/feed/history-loader';
import type { Bar, Timeframe } from '../../../src/core/types';

const bar = (time: number): Bar => ({ time, open: 1, high: 2, low: 0.5, close: 1.5 });
const payload = (symbol: string, interval: Timeframe, times: number[], extra: Partial<HistoryPayload> = {}): HistoryPayload => ({
  symbol,
  interval,
  source: 'live',
  stale: false,
  more: true,
  hasVolume: false,
  bars: times.map(bar),
  ...extra,
});

interface Deferred {
  symbol: string;
  interval: Timeframe;
  options: FetchHistoryOptions;
  resolve(p: HistoryPayload): void;
  reject(e: unknown): void;
}

function setup(initialSymbol: string | null = 'BTC/USD', initialTf: Timeframe = '1m') {
  const calls: Deferred[] = [];
  const log: string[] = [];
  const states: LoadState[] = [];
  const notices: string[] = [];
  let symbol = initialSymbol;
  let timeframe = initialTf;
  const chart: LoaderChart = {
    getSymbol: () => symbol,
    getTimeframe: () => timeframe,
    setHistory: (tf, bars) => log.push(`set ${tf} ${bars.length}`),
    prependHistory: (tf, bars) => log.push(`prepend ${tf} ${bars.length}`),
    backfillHistory: (tf, bars) => log.push(`backfill ${tf} ${bars.length}`),
    historyFailed: (tf) => log.push(`failed ${tf}`),
  };
  const loader = new HistoryLoader({
    chart,
    pageSize: 500,
    fetcher: (s, interval, options = {}) =>
      new Promise<HistoryPayload>((resolve, reject) => {
        const deferred: Deferred = { symbol: s, interval, options, resolve, reject };
        calls.push(deferred);
        options.signal?.addEventListener('abort', () => reject(new HistoryError('aborted', 'cancelled')));
      }),
    onState: (s) => states.push(s),
    onNotice: (m) => notices.push(m),
  });
  return {
    loader,
    calls,
    log,
    states,
    notices,
    setSymbol: (s: string | null) => (symbol = s),
    setTimeframe: (t: Timeframe) => (timeframe = t),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('HistoryLoader: first page', () => {
  it('loads the newest page, sets it, and reports loading then ready', async () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: null });
    expect(t.states.at(-1)).toMatchObject({ kind: 'loading', symbol: 'BTC/USD', timeframe: '1m' });
    expect(t.calls[0]).toMatchObject({ symbol: 'BTC/USD', interval: '1m' });
    expect(t.calls[0]!.options.end).toBeUndefined();
    expect(t.calls[0]!.options.limit).toBe(500);
    t.calls[0]!.resolve(payload('BTC/USD', '1m', [60, 120]));
    await flush();
    expect(t.log).toEqual(['set 1m 2']);
    expect(t.states.at(-1)).toMatchObject({ kind: 'ready', bars: 2, stale: false });
  });

  it('reports empty when the server has no bars', async () => {
    const t = setup('AAPL');
    t.loader.request({ timeframe: '1m', before: null });
    t.calls[0]!.resolve(payload('AAPL', '1m', []));
    await flush();
    expect(t.states.at(-1)).toMatchObject({ kind: 'empty', symbol: 'AAPL' });
  });

  it('carries the stale flag so the UI can say the data is cached', async () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: null });
    t.calls[0]!.resolve(payload('BTC/USD', '1m', [60], { stale: true }));
    await flush();
    expect(t.states.at(-1)).toMatchObject({ kind: 'ready', stale: true });
  });

  it('does not send the same request twice while it is in flight', () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: null });
    t.loader.request({ timeframe: '1m', before: null });
    expect(t.calls).toHaveLength(1);
  });

  it('ignores requests when no symbol is set', () => {
    const t = setup(null);
    t.loader.request({ timeframe: '1m', before: null });
    expect(t.calls).toHaveLength(0);
    expect(t.states).toHaveLength(0);
  });
});

describe('HistoryLoader: failures and retry', () => {
  it('reports an error with a retry that asks again', async () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: null });
    t.calls[0]!.reject(new HistoryError('network', 'Could not reach the server.'));
    await flush();
    const state = t.states.at(-1);
    expect(state).toMatchObject({ kind: 'error', code: 'network', message: 'Could not reach the server.' });
    expect(t.log).toEqual(['failed 1m']);
    (state as Extract<LoadState, { kind: 'error' }>).retry();
    expect(t.calls).toHaveLength(2);
    expect(t.states.at(-1)).toMatchObject({ kind: 'loading' });
    t.calls[1]!.resolve(payload('BTC/USD', '1m', [60]));
    await flush();
    expect(t.states.at(-1)).toMatchObject({ kind: 'ready' });
  });

  it('turns a non-HistoryError rejection into a network error', async () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: null });
    t.calls[0]!.reject(new Error('boom'));
    await flush();
    expect(t.states.at(-1)).toMatchObject({ kind: 'error', code: 'network' });
  });

  it('keeps the chart usable when an older page fails: a notice, not an error screen', async () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: 600 });
    t.calls[0]!.reject(new HistoryError('http', 'History request failed (503).', 503));
    await flush();
    expect(t.log).toEqual(['failed 1m']);
    expect(t.notices).toHaveLength(1);
    expect(t.states.some((s) => s.kind === 'error')).toBe(false);
  });

  it('does not report an error for a different timeframe than the one on screen', async () => {
    const t = setup('BTC/USD', '5m');
    t.loader.request({ timeframe: '1m', before: null });
    t.calls[0]!.reject(new HistoryError('network', 'x'));
    await flush();
    expect(t.log).toEqual(['failed 1m']);
    expect(t.states.some((s) => s.kind === 'error')).toBe(false);
  });
});

describe('HistoryLoader: older pages', () => {
  it('pages backwards with end = before and prepends the result', async () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: 6000 });
    expect(t.calls[0]!.options.end).toBe(6000);
    t.calls[0]!.resolve(payload('BTC/USD', '1m', [5400, 5460]));
    await flush();
    expect(t.log).toEqual(['prepend 1m 2']);
    expect(t.states.some((s) => s.kind === 'loading')).toBe(false);
  });

  it('prepends an empty page so the core can mark the history exhausted', async () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: 6000 });
    t.calls[0]!.resolve(payload('BTC/USD', '1m', [], { more: false }));
    await flush();
    expect(t.log).toEqual(['prepend 1m 0']);
  });
});

describe('HistoryLoader: races', () => {
  it('drops an answer that arrives after the symbol changed', async () => {
    const t = setup('BTC/USD');
    t.loader.request({ timeframe: '1m', before: null });
    t.setSymbol('ETH/USD');
    t.loader.reset();
    t.calls[0]!.resolve(payload('BTC/USD', '1m', [60]));
    await flush();
    expect(t.log).toEqual([]);
    expect(t.states.some((s) => s.kind === 'ready')).toBe(false);
  });

  it('reset aborts in-flight requests without reporting them as errors', async () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: null });
    t.loader.reset();
    expect(t.calls[0]!.options.signal?.aborted).toBe(true);
    await flush();
    expect(t.states.some((s) => s.kind === 'error')).toBe(false);
    expect(t.log).toEqual([]);
  });

  it('drops an answer when the chart moved to another symbol and nobody called reset', async () => {
    const t = setup('BTC/USD');
    t.loader.request({ timeframe: '1m', before: null });
    t.setSymbol('ETH/USD');
    t.calls[0]!.resolve(payload('BTC/USD', '1m', [60]));
    await flush();
    expect(t.log).toEqual([]);
  });

  it('drops an answer whose payload belongs to another symbol, even without a reset', async () => {
    const t = setup('BTC/USD');
    t.loader.request({ timeframe: '1m', before: null });
    t.calls[0]!.resolve(payload('ETH/USD', '1m', [60]));
    await flush();
    expect(t.log).toEqual([]);
  });

  it('after reset the same request can be made again for the new symbol', async () => {
    const t = setup('BTC/USD');
    t.loader.request({ timeframe: '1m', before: null });
    t.setSymbol('ETH/USD');
    t.loader.reset();
    t.loader.request({ timeframe: '1m', before: null });
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]!.symbol).toBe('ETH/USD');
    t.calls[1]!.resolve(payload('ETH/USD', '1m', [60, 120, 180]));
    await flush();
    expect(t.log).toEqual(['set 1m 3']);
  });
});

describe('HistoryLoader: backfill after a reconnect', () => {
  it('refetches the newest page of each timeframe and backfills it', async () => {
    const t = setup();
    const done = t.loader.backfill(['1m', '5m']);
    expect(t.calls.map((c) => c.interval)).toEqual(['1m', '5m']);
    t.calls[0]!.resolve(payload('BTC/USD', '1m', [60, 120]));
    t.calls[1]!.resolve(payload('BTC/USD', '5m', [300]));
    await done;
    expect(t.log).toEqual(['backfill 1m 2', 'backfill 5m 1']);
    expect(t.states.some((s) => s.kind === 'loading')).toBe(false);
  });

  it('survives a failing timeframe and still backfills the others', async () => {
    const t = setup();
    const done = t.loader.backfill(['1m', '5m']);
    t.calls[0]!.reject(new HistoryError('network', 'x'));
    t.calls[1]!.resolve(payload('BTC/USD', '5m', [300]));
    await done;
    expect(t.log).toEqual(['backfill 5m 1']);
    expect(t.notices).toHaveLength(1);
    expect(t.log).not.toContain('failed 1m');
  });

  it('a newer backfill cancels the one before it', async () => {
    const t = setup();
    void t.loader.backfill(['1m']);
    const second = t.loader.backfill(['1m']);
    expect(t.calls[0]!.options.signal?.aborted).toBe(true);
    t.calls[1]!.resolve(payload('BTC/USD', '1m', [60]));
    await second;
    expect(t.log).toEqual(['backfill 1m 1']);
  });

  it('drops a backfill answer when the symbol changed meanwhile', async () => {
    const t = setup('BTC/USD');
    const done = t.loader.backfill(['1m']);
    t.setSymbol('ETH/USD');
    t.loader.reset();
    await done;
    expect(t.log).toEqual([]);
  });

  it('does nothing without a symbol', async () => {
    const t = setup(null);
    await t.loader.backfill(['1m']);
    expect(t.calls).toHaveLength(0);
  });
});

describe('HistoryLoader: dispose', () => {
  it('aborts everything and ignores later requests', async () => {
    const t = setup();
    t.loader.request({ timeframe: '1m', before: null });
    t.loader.dispose();
    t.loader.dispose();
    expect(t.calls[0]!.options.signal?.aborted).toBe(true);
    t.loader.request({ timeframe: '5m', before: null });
    expect(t.calls).toHaveLength(1);
    await flush();
    expect(t.log).toEqual([]);
  });
});
