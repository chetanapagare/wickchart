import type { Bar, Timeframe } from '../core/types';
import { fetchHistory, HistoryError } from './history-client';
import type { FetchHistoryOptions, HistoryErrorCode, HistoryPayload, HistorySource } from './history-client';

/** The part of the chart the loader drives. `Chart` satisfies it. */
export interface LoaderChart {
  getSymbol(): string | null;
  getTimeframe(): Timeframe;
  setHistory(timeframe: Timeframe, bars: readonly Bar[]): unknown;
  prependHistory(timeframe: Timeframe, bars: readonly Bar[]): unknown;
  backfillHistory(timeframe: Timeframe, bars: readonly Bar[]): unknown;
  historyFailed(timeframe: Timeframe): void;
}

/** What the page should show in place of, or over, the chart. */
export type LoadState =
  | { kind: 'idle' }
  | { kind: 'loading'; symbol: string; timeframe: Timeframe }
  | { kind: 'ready'; symbol: string; timeframe: Timeframe; bars: number; source: HistorySource; stale: boolean }
  | { kind: 'empty'; symbol: string; timeframe: Timeframe }
  | { kind: 'error'; symbol: string; timeframe: Timeframe; code: HistoryErrorCode; message: string; retry: () => void };

export interface HistoryRequestLike {
  timeframe: Timeframe;
  /** Time of the oldest bar on screen, or null for the newest page. */
  before: number | null;
}

export interface HistoryLoaderOptions {
  chart: LoaderChart;
  onState(state: LoadState): void;
  /** Small, non-blocking problems (an older page or a backfill failed). */
  onNotice?(message: string): void;
  pageSize?: number;
  /** Injectable for tests. */
  fetcher?: (symbol: string, interval: Timeframe, options?: FetchHistoryOptions) => Promise<HistoryPayload>;
}

const toHistoryError = (error: unknown): HistoryError => (error instanceof HistoryError ? error : new HistoryError('network', 'Could not reach the server.'));

/**
 * Turns the chart's `requestHistory` events into fetches and keeps them honest: one request per page,
 * answers for a symbol that is no longer on screen are dropped, and a symbol change cancels what is in flight.
 */
export class HistoryLoader {
  private readonly options: HistoryLoaderOptions;
  private readonly fetcher: NonNullable<HistoryLoaderOptions['fetcher']>;
  private readonly pageSize: number;
  private readonly inflight = new Map<string, AbortController>();
  private backfillController: AbortController | null = null;
  private disposed = false;

  constructor(options: HistoryLoaderOptions) {
    this.options = options;
    this.fetcher = options.fetcher ?? fetchHistory;
    this.pageSize = options.pageSize ?? 500;
  }

  /** Handles one `requestHistory` event. */
  request(request: HistoryRequestLike): void {
    if (this.disposed) return;
    const symbol = this.options.chart.getSymbol();
    if (symbol === null) return;
    const { timeframe, before } = request;
    const key = `${symbol}|${timeframe}|${before ?? 'latest'}`;
    if (this.inflight.has(key)) return;
    const controller = new AbortController();
    this.inflight.set(key, controller);
    const first = before === null;
    if (first && timeframe === this.options.chart.getTimeframe()) this.options.onState({ kind: 'loading', symbol, timeframe });
    void this.run(symbol, timeframe, before, key, controller, first);
  }

  /**
   * After a reconnect: fetch the newest page of each timeframe and merge it, marking what changed as repaired.
   * Starting a new backfill cancels the previous one. Resolves when every timeframe has been tried.
   */
  async backfill(timeframes: readonly Timeframe[]): Promise<void> {
    if (this.disposed) return;
    const symbol = this.options.chart.getSymbol();
    if (symbol === null) return;
    this.backfillController?.abort();
    const controller = new AbortController();
    this.backfillController = controller;
    await Promise.all(
      timeframes.map(async (timeframe) => {
        try {
          const page = await this.fetcher(symbol, timeframe, { limit: this.pageSize, signal: controller.signal });
          if (this.stale(symbol, page, controller)) return;
          this.options.chart.backfillHistory(timeframe, page.bars);
        } catch (error) {
          if (toHistoryError(error).code === 'aborted' || controller.signal.aborted) return;
          this.options.onNotice?.(`Could not refresh ${timeframe} history after the reconnect.`);
        }
      }),
    );
    if (this.backfillController === controller) this.backfillController = null;
  }

  /** The symbol changed: cancel everything in flight. Answers still on the wire are dropped. */
  reset(): void {
    for (const controller of this.inflight.values()) controller.abort();
    this.inflight.clear();
    this.backfillController?.abort();
    this.backfillController = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
  }

  // ---------------------------------------------------------------- internals

  private stale(symbol: string, page: HistoryPayload, controller: AbortController): boolean {
    return this.disposed || controller.signal.aborted || this.options.chart.getSymbol() !== symbol || page.symbol !== symbol;
  }

  private async run(symbol: string, timeframe: Timeframe, before: number | null, key: string, controller: AbortController, first: boolean): Promise<void> {
    const chart = this.options.chart;
    try {
      const page = await this.fetcher(symbol, timeframe, { limit: this.pageSize, signal: controller.signal, ...(before !== null && { end: before }) });
      if (this.inflight.get(key) === controller) this.inflight.delete(key);
      if (this.stale(symbol, page, controller)) return;
      if (first) {
        chart.setHistory(timeframe, page.bars);
        if (timeframe === chart.getTimeframe()) {
          this.options.onState(
            page.bars.length === 0
              ? { kind: 'empty', symbol, timeframe }
              : { kind: 'ready', symbol, timeframe, bars: page.bars.length, source: page.source, stale: page.stale },
          );
        }
      } else {
        chart.prependHistory(timeframe, page.bars);
      }
    } catch (error) {
      if (this.inflight.get(key) === controller) this.inflight.delete(key);
      const failure = toHistoryError(error);
      if (failure.code === 'aborted' || controller.signal.aborted || this.disposed || chart.getSymbol() !== symbol) return;
      chart.historyFailed(timeframe);
      if (first && timeframe === chart.getTimeframe()) {
        this.options.onState({ kind: 'error', symbol, timeframe, code: failure.code, message: failure.message, retry: () => this.request({ timeframe, before }) });
      } else {
        this.options.onNotice?.(first ? `Could not load ${timeframe} history.` : 'Could not load older history. Scroll again to retry.');
      }
    }
  }
}
