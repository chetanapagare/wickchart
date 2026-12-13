import { createHash } from 'node:crypto';
import type { FeedMode } from './feed/types';
import {
  HistoryError,
  mapUpstreamCode,
  normalizeTimeSeries,
  TD_INTERVAL,
  type HistoryColumns,
  type HistoryData,
  type Interval,
} from './history-normalize';
import { generateHistory } from './history-replay';
import { systemClock, type Clock } from './util/clock';
import { CircuitBreaker } from './util/circuit-breaker';
import { LruCache } from './util/lru-cache';
import { nullLogger, type Logger } from './util/logger';
import { redactError } from './util/redact';
import { SingleFlight } from './util/single-flight';
import { TokenBucket } from './util/token-bucket';

export interface HistoryQuery {
  symbol: string;
  interval: Interval;
  limit: number;
  /** Epoch seconds, exclusive: only bars that start before it (used to page older data). */
  end?: number;
}

export interface HistoryBody extends HistoryColumns {
  symbol: string;
  interval: Interval;
  source: 'live' | 'replay' | 'cache';
  stale: boolean;
  more: boolean;
}

export interface HistoryResult {
  body: HistoryBody;
  etag: string;
}

export interface HistoryServiceOptions {
  /** 'replay' generates history locally and never calls Twelve Data. */
  mode: FeedMode;
  /** Required in live mode. Only ever sent to the upstream, never logged. */
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  clock?: Clock;
  random?: () => number;
  log?: Logger;
  sleep?: (ms: number) => Promise<void>;
  cacheMax?: number;
  timeoutMs?: number;
  maxRetries?: number;
  /** Upstream REST credit guard. Default: burst of 100, refill 8 per second. */
  budget?: { capacity: number; refillPerSec: number };
}

/** How long a cached answer counts as fresh. Pages with `end` are immutable, so they get 10x. */
export const TTL_MS: Readonly<Record<Interval, number>> = { '1m': 10_000, '5m': 30_000, '15m': 60_000, '1h': 120_000, '1d': 600_000 };
const PAGE_TTL_FACTOR = 10;
const RETRY_BASE_MS = 250;

interface Entry {
  data: HistoryData;
  origin: 'live' | 'replay';
  etag: string;
  staleEtag?: string;
}

/** Strong-looking tag over the data and the stale flag (not over `source`, which only says where the bytes came from). */
function etagOf(query: HistoryQuery, data: HistoryData, stale: boolean): string {
  return `"${createHash('sha1').update(JSON.stringify([query.symbol, query.interval, stale, data])).digest('hex').slice(0, 20)}"`;
}

const formatTdDatetime = (epochSec: number): string => new Date(epochSec * 1000).toISOString().slice(0, 19).replace('T', ' ');

/**
 * Everything between the route and Twelve Data /time_series:
 * LRU + TTL cache, single-flight, a credit budget, a circuit breaker, timeout and bounded retries.
 * When upstream cannot be used (budget empty, breaker open, 429, 5xx), an expired cache entry is served as `stale`.
 */
export class HistoryService {
  private readonly clock: Clock;
  private readonly cache: LruCache<Entry>;
  private readonly lastClose: LruCache<number>;
  private readonly flights = new SingleFlight<Entry>();
  private readonly budget: TokenBucket;
  private readonly breaker: CircuitBreaker;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly random: () => number;
  private readonly log: Logger;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: HistoryServiceOptions) {
    if (options.mode === 'live' && !options.apiKey) throw new Error('HistoryService: live mode needs an API key');
    this.clock = options.clock ?? systemClock;
    const now = (): number => this.clock.now();
    const cacheMax = options.cacheMax ?? 200;
    this.cache = new LruCache<Entry>(cacheMax, now);
    this.lastClose = new LruCache<number>(cacheMax, now);
    const budget = options.budget ?? { capacity: 100, refillPerSec: 8 };
    this.budget = new TokenBucket(budget.capacity, budget.refillPerSec, now);
    this.breaker = new CircuitBreaker({ failureThreshold: 5, openMs: 30_000 }, now);
    this.fetchFn = options.fetch ?? fetch;
    this.baseUrl = options.baseUrl ?? 'https://api.twelvedata.com';
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.maxRetries = options.maxRetries ?? 2;
    this.random = options.random ?? Math.random;
    this.log = options.log ?? nullLogger;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => this.clock.setTimeout(resolve, ms)));
  }

  /** The newest close we have seen for a symbol: lets the simulated live feed continue from the chart. */
  lastKnownPrice(symbol: string): number | undefined {
    return this.lastClose.get(symbol)?.value;
  }

  async get(query: HistoryQuery): Promise<HistoryResult> {
    const key = `${query.symbol}|${query.interval}|${query.limit}|${query.end ?? ''}`;
    const cached = this.cache.get(key);
    if (cached?.fresh) return this.present(query, cached.value, false, true);
    try {
      const entry = await this.flights.run(key, () => this.load(query, key));
      return this.present(query, entry, false, false);
    } catch (error) {
      if (cached && error instanceof HistoryError && error.serveStale) {
        this.log.warn('serving stale history', { symbol: query.symbol, interval: query.interval, reason: error.code });
        return this.present(query, cached.value, true, true);
      }
      throw error;
    }
  }

  private present(query: HistoryQuery, entry: Entry, stale: boolean, fromCache: boolean): HistoryResult {
    const source = entry.origin === 'replay' ? 'replay' : fromCache ? 'cache' : 'live';
    const etag = stale ? (entry.staleEtag ??= etagOf(query, entry.data, true)) : entry.etag;
    const { more, ...columns } = entry.data;
    return { etag, body: { symbol: query.symbol, interval: query.interval, source, stale, more, ...columns } };
  }

  private async load(query: HistoryQuery, key: string): Promise<Entry> {
    const data =
      this.options.mode === 'replay'
        ? generateHistory({ ...query, nowSec: Math.floor(this.clock.now() / 1000) })
        : await this.fetchUpstream(query);
    const entry: Entry = { data, origin: this.options.mode, etag: etagOf(query, data, false) };
    this.cache.set(key, entry, TTL_MS[query.interval] * (query.end === undefined ? 1 : PAGE_TTL_FACTOR));
    const lastClose = data.c.at(-1);
    if (query.end === undefined && lastClose !== undefined) this.lastClose.set(query.symbol, lastClose, Infinity);
    return entry;
  }

  /** One logical upstream request: budget check, breaker check, then up to 1 + maxRetries attempts. */
  private async fetchUpstream(query: HistoryQuery): Promise<HistoryData> {
    // Budget first: a refusal here must not use up the breaker's single half-open probe.
    if (this.budget.available < 1) {
      throw new HistoryError(503, 'rate_limited', 'Upstream request budget exhausted, try again shortly', {
        retryAfterSec: Math.max(1, Math.ceil(this.budget.msUntilAvailable() / 1000)),
        serveStale: true,
      });
    }
    if (!this.breaker.canRequest()) {
      throw new HistoryError(503, 'upstream_unavailable', 'Upstream temporarily unavailable', {
        retryAfterSec: Math.max(1, Math.ceil(this.breaker.retryAfterMs() / 1000)),
        serveStale: true,
      });
    }
    let lastError: HistoryError | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) {
        const step = RETRY_BASE_MS * 2 ** (attempt - 1);
        await this.sleep(Math.round(step / 2 + (this.random() * step) / 2)); // exponential backoff with jitter
      }
      if (!this.budget.tryTake() && attempt > 0) break; // out of credits: stop retrying
      try {
        const data = await this.callOnce(query);
        this.breaker.onSuccess();
        return data;
      } catch (error) {
        lastError = this.toHistoryError(error);
        if (!lastError.retryable) break;
      }
    }
    const error = lastError!;
    if (error.failure) this.breaker.onFailure();
    else this.breaker.onSuccess(); // the upstream answered; the request itself was the problem
    throw error;
  }

  private toHistoryError(error: unknown): HistoryError {
    if (error instanceof HistoryError) return error;
    // Timeouts and network errors. The message may hold the request URL (and key): log it redacted, never return it.
    this.log.warn('upstream request failed', { error: redactError(error, this.options.apiKey) });
    return new HistoryError(503, 'upstream_unavailable', 'Upstream request failed', { retryAfterSec: 5, retryable: true, failure: true, serveStale: true });
  }

  private async callOnce(query: HistoryQuery): Promise<HistoryData> {
    const params: Array<[string, string]> = [
      ['symbol', query.symbol],
      ['interval', TD_INTERVAL[query.interval]],
      ['outputsize', String(query.limit)],
      ['timezone', 'UTC'],
    ];
    // end_date is inclusive upstream; we want bars strictly before `end`, so ask for one second earlier.
    if (query.end !== undefined) params.push(['end_date', formatTdDatetime(query.end - 1)]);
    params.push(['apikey', this.options.apiKey!]);
    const url = `${this.baseUrl}/time_series?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;

    const response = await this.fetchFn(url, { signal: AbortSignal.timeout(this.timeoutMs), headers: { accept: 'application/json' } });
    if (response.status === 429) throw mapUpstreamCode(429);
    if (response.status >= 500) throw mapUpstreamCode(response.status);
    let body: unknown;
    try {
      body = JSON.parse(await response.text());
    } catch {
      throw mapUpstreamCode(500);
    }
    return normalizeTimeSeries(body, query.limit, query.end);
  }
}
