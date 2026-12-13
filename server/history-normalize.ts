export const INTERVALS = ['1m', '5m', '15m', '1h', '1d'] as const;
export type Interval = (typeof INTERVALS)[number];
export const INTERVAL_SECONDS: Readonly<Record<Interval, number>> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '1d': 86_400 };
/** Our interval names -> the names Twelve Data expects. */
export const TD_INTERVAL: Readonly<Record<Interval, string>> = { '1m': '1min', '5m': '5min', '15m': '15min', '1h': '1h', '1d': '1day' };

/** Oldest-first columns. `v` exists ONLY when the upstream bars carried volume (crypto and forex do not). */
export interface HistoryColumns {
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v?: number[];
}
/** `more` is true when exactly `limit` bars came back, i.e. there is probably older data to page in. */
export type HistoryData = HistoryColumns & { more: boolean };

interface ErrorOptions {
  retryAfterSec?: number;
  /** Worth another attempt (timeouts, 5xx). */
  retryable?: boolean;
  /** Counts against the circuit breaker (the upstream is unhealthy, as opposed to the caller asking for nonsense). */
  failure?: boolean;
  /** A cached (stale) answer is better than this error. */
  serveStale?: boolean;
}

/**
 * Our own error for the history path. The message is ALWAYS ours, never upstream text:
 * upstream messages may echo the request URL, which contains the API key.
 */
export class HistoryError extends Error {
  readonly retryAfterSec: number | undefined;
  readonly retryable: boolean;
  readonly failure: boolean;
  readonly serveStale: boolean;

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message);
    this.retryAfterSec = options.retryAfterSec;
    this.retryable = options.retryable ?? false;
    this.failure = options.failure ?? false;
    this.serveStale = options.serveStale ?? false;
  }
}

/** Twelve Data reports errors as {"code":429,"message":...,"status":"error"} inside an HTTP 200 body. Map the code. */
export function mapUpstreamCode(code: number): HistoryError {
  if (code === 429) {
    return new HistoryError(503, 'upstream_rate_limited', 'Upstream rate limit reached, try again shortly', { retryAfterSec: 30, failure: true, serveStale: true });
  }
  if (code === 400) return new HistoryError(400, 'upstream_rejected', 'The upstream rejected the request');
  if (code === 404) return new HistoryError(404, 'not_found', 'No data found for this symbol');
  return new HistoryError(502, 'upstream_error', 'Upstream error', { retryable: code >= 500, failure: true, serveStale: true });
}

const DATETIME = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/;

/** "YYYY-MM-DD HH:MM:SS" or "YYYY-MM-DD" (requested with timezone=UTC) -> epoch seconds, or undefined. */
export function parseTdDatetime(text: string): number | undefined {
  const m = DATETIME.exec(text);
  if (!m) return undefined;
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number) as [number, number, number, number, number, number];
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(ms); // Date.UTC rolls 2026-02-30 over to March: reject by round trip
  const valid = check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day && hour < 24 && minute < 60 && second < 60;
  return valid ? ms / 1000 : undefined;
}

const num = (value: unknown): number => (typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN);

interface Row {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | undefined;
}

/**
 * Twelve Data /time_series body (newest first, every value a string) -> oldest-first columns.
 * Throws a HistoryError for error bodies. Bars at or after `endExclusive` (epoch seconds) are dropped.
 */
export function normalizeTimeSeries(body: unknown, limit: number, endExclusive?: number): HistoryData {
  if (typeof body !== 'object' || body === null) throw mapUpstreamCode(0);
  const b = body as Record<string, unknown>;
  if (b.status === 'error' || (b.code !== undefined && !Array.isArray(b.values))) throw mapUpstreamCode(num(b.code));
  if (!Array.isArray(b.values)) throw mapUpstreamCode(0);

  const rows: Row[] = [];
  for (const raw of b.values as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue;
    const r = raw as Record<string, unknown>;
    const t = typeof r.datetime === 'string' ? parseTdDatetime(r.datetime) : undefined;
    const [o, h, l, c] = [num(r.open), num(r.high), num(r.low), num(r.close)];
    if (t === undefined || !(o > 0 && h > 0 && l > 0 && c > 0)) continue; // also rejects NaN
    if (endExclusive !== undefined && t >= endExclusive) continue;
    const volume = r.volume === undefined ? undefined : num(r.volume);
    rows.push({ t, o, h, l, c, v: volume !== undefined && Number.isFinite(volume) ? volume : undefined });
  }
  rows.sort((a, z) => a.t - z.t);
  const bars = rows.filter((row, i) => i === 0 || row.t !== rows[i - 1]!.t);

  const result: HistoryData = { t: bars.map((x) => x.t), o: bars.map((x) => x.o), h: bars.map((x) => x.h), l: bars.map((x) => x.l), c: bars.map((x) => x.c), more: bars.length === limit };
  if (bars.some((x) => x.v !== undefined)) {
    // keep `more` last so the JSON reads t,o,h,l,c,v,more
    const { more, ...columns } = result;
    return { ...columns, v: bars.map((x) => x.v ?? 0), more };
  }
  return result;
}
