import type { Bar, Timeframe } from '../core/types';
import { isTimeframe } from '../core/data/timeframes';

/** Where the bytes of a history page came from: the live upstream, the built-in simulator, or the proxy's cache. */
export type HistorySource = 'live' | 'replay' | 'cache';

export type HistoryErrorCode = 'network' | 'timeout' | 'http' | 'invalid' | 'aborted';

/** The only error `fetchHistory` throws. Messages are generic on purpose: nothing from a response body is echoed. */
export class HistoryError extends Error {
  readonly code: HistoryErrorCode;
  readonly status: number | undefined;

  constructor(code: HistoryErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'HistoryError';
    this.code = code;
    this.status = status;
  }
}

export interface HistoryPayload {
  symbol: string;
  interval: Timeframe;
  source: HistorySource;
  /** The proxy served cached data because its upstream budget or circuit ran out. */
  stale: boolean;
  /** Older bars exist before the first one returned. */
  more: boolean;
  hasVolume: boolean;
  /** Oldest first. */
  bars: Bar[];
}

/** One request is capped well above what the proxy sends (limit ≤ 5000) so a bad answer cannot flood the chart. */
export const MAX_BARS_PER_RESPONSE = 10_000;

const invalid = (why: string): HistoryError => new HistoryError('invalid', `Unexpected history response (${why}).`);

function column(raw: Record<string, unknown>, key: string, length: number | null): number[] {
  const value = raw[key];
  if (!Array.isArray(value)) throw invalid(`${key} is not a list`);
  if (length !== null && value.length !== length) throw invalid(`${key} has the wrong length`);
  if (value.length > MAX_BARS_PER_RESPONSE) throw invalid('too many bars');
  for (const item of value) if (typeof item !== 'number' || !Number.isFinite(item)) throw invalid(`${key} has a non-numeric value`);
  return value as number[];
}

/** Validates the proxy's columnar JSON and turns it into bars. Structural problems throw `HistoryError('invalid')`. */
export function decodeHistory(raw: unknown): HistoryPayload {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw invalid('not an object');
  const body = raw as Record<string, unknown>;
  if (typeof body.symbol !== 'string' || body.symbol.length === 0) throw invalid('symbol');
  if (!isTimeframe(body.interval)) throw invalid('interval');
  const source = body.source === undefined ? 'live' : body.source;
  if (source !== 'live' && source !== 'replay' && source !== 'cache') throw invalid('source');

  const t = column(body, 't', null);
  const n = t.length;
  const o = column(body, 'o', n);
  const h = column(body, 'h', n);
  const l = column(body, 'l', n);
  const c = column(body, 'c', n);
  const v = body.v === undefined ? null : column(body, 'v', n);

  const bars: Bar[] = new Array<Bar>(n);
  for (let i = 0; i < n; i++) {
    bars[i] = v === null ? { time: t[i]!, open: o[i]!, high: h[i]!, low: l[i]!, close: c[i]! } : { time: t[i]!, open: o[i]!, high: h[i]!, low: l[i]!, close: c[i]!, volume: v[i]! };
  }
  return { symbol: body.symbol, interval: body.interval, source, stale: body.stale === true, more: body.more === true, hasVolume: v !== null, bars };
}

export interface FetchHistoryOptions {
  fetch?: typeof fetch;
  /** Same-origin by default. */
  baseUrl?: string;
  /** Page backwards: only bars strictly older than this time (epoch seconds). */
  end?: number | null;
  limit?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Extra attempts after the first for network errors, timeouts, 429 and 5xx. */
  retries?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** A function call, so TypeScript does not assume the flag keeps the value it had at the start of an async function. */
const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

const RETRY_DELAYS_MS = [400, 1200, 3000];

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => globalThis.setTimeout(resolve, ms));

function shouldRetry(error: HistoryError): boolean {
  if (error.code === 'network' || error.code === 'timeout') return true;
  return error.code === 'http' && error.status !== undefined && (error.status === 429 || error.status >= 500);
}

function buildUrl(symbol: string, interval: Timeframe, options: FetchHistoryOptions): string {
  const query = new URLSearchParams({ symbol, interval });
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  if (options.end !== undefined && options.end !== null) query.set('end', String(Math.floor(options.end)));
  return `${options.baseUrl ?? ''}/api/history?${query.toString()}`;
}

async function attempt(url: string, options: FetchHistoryOptions): Promise<HistoryPayload> {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const controller = new AbortController();
  let timedOut = false;
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? 15_000);
  const onCallerAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onCallerAbort);
  try {
    let response: Response;
    try {
      response = await doFetch(url, { signal: controller.signal, credentials: 'same-origin', headers: { Accept: 'application/json' } });
    } catch {
      if (isAborted(options.signal)) throw new HistoryError('aborted', 'History request cancelled.');
      if (timedOut) throw new HistoryError('timeout', 'History request timed out.');
      throw new HistoryError('network', 'Could not reach the server.');
    }
    if (!response.ok) throw new HistoryError('http', `History request failed (${response.status}).`, response.status);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      if (isAborted(options.signal)) throw new HistoryError('aborted', 'History request cancelled.');
      if (timedOut) throw new HistoryError('timeout', 'History request timed out.');
      throw invalid('not JSON');
    }
    return decodeHistory(body);
  } finally {
    globalThis.clearTimeout(timer);
    options.signal?.removeEventListener('abort', onCallerAbort);
  }
}

/** Fetches one page of history from our proxy. Cancellable, bounded in time, and retries only what is safe to retry. */
export async function fetchHistory(symbol: string, interval: Timeframe, options: FetchHistoryOptions = {}): Promise<HistoryPayload> {
  if (isAborted(options.signal)) throw new HistoryError('aborted', 'History request cancelled.');
  const url = buildUrl(symbol, interval, options);
  const sleep = options.sleep ?? defaultSleep;
  const retries = options.retries ?? 2;
  for (let tries = 0; ; tries++) {
    try {
      return await attempt(url, options);
    } catch (error) {
      const failure = error instanceof HistoryError ? error : new HistoryError('network', 'Could not reach the server.');
      if (tries >= retries || !shouldRetry(failure)) throw failure;
      await sleep(RETRY_DELAYS_MS[Math.min(tries, RETRY_DELAYS_MS.length - 1)]!);
      if (isAborted(options.signal)) throw new HistoryError('aborted', 'History request cancelled.');
    }
  }
}
