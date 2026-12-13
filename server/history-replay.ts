import { DEFAULT_PRICES, FALLBACK_PRICE } from './feed/replay';
import { INTERVAL_SECONDS, type HistoryData, type Interval } from './history-normalize';
import { hashString } from './util/random';

/** The simulated market "lists" on this day: asking for older bars returns nothing (so `more` turns false). */
export const HISTORY_START_SEC = Date.UTC(2025, 0, 1) / 1000;

// log-price = sum of smooth noise at several time scales, each with amplitude proportional to sqrt(wavelength).
// That is the scaling of a random walk, and it makes the price a PURE FUNCTION of (symbol, time):
// any page of any interval is generated independently and still joins up exactly with its neighbours.
const WAVELENGTHS_SEC = [30 * 86_400, 5 * 86_400, 86_400, 4 * 3600, 1800, 300, 60, 15];
const SIGMA_PER_SQRT_SEC = 5.2e-5; // roughly 0.04% per minute
const SAMPLES_PER_BAR = 12;

function hash01(seed: number, index: number): number {
  let h = (seed ^ Math.imul(index | 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [-1, 1]: random values on an integer lattice, smoothstep between them. */
function smoothNoise(seed: number, x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  const a = hash01(seed, i);
  const b = hash01(seed, i + 1);
  return (a + (b - a) * u) * 2 - 1;
}

function priceAt(symbol: string, seed: number, tSec: number): number {
  let logPrice = 0;
  WAVELENGTHS_SEC.forEach((wavelength, k) => {
    const octaveSeed = (seed + Math.imul(k + 1, 0x9e3779b1)) >>> 0;
    logPrice += SIGMA_PER_SQRT_SEC * Math.sqrt(wavelength) * smoothNoise(octaveSeed, tSec / wavelength);
  });
  return (DEFAULT_PRICES[symbol] ?? FALLBACK_PRICE) * Math.exp(logPrice);
}

const round = (x: number): number => Number(x.toPrecision(7));

export interface ReplayHistoryQuery {
  symbol: string;
  interval: Interval;
  limit: number;
  /** Exclusive upper bound (epoch seconds): only bars that start before it. */
  end?: number;
  nowSec: number;
}

/** Deterministic, oldest-first candles for replay mode. Volume only for stock-like symbols (no slash). */
export function generateHistory(query: ReplayHistoryQuery): HistoryData {
  const { symbol, interval, limit, nowSec } = query;
  const step = INTERVAL_SECONDS[interval];
  const seed = hashString(symbol);
  const withVolume = !symbol.includes('/');
  const latest = Math.min(query.end === undefined ? nowSec : query.end - 1, nowSec); // no bars from the future
  const lastBucket = Math.floor(latest / step) * step;

  const out: HistoryData = { t: [], o: [], h: [], l: [], c: [], more: false };
  const volume: number[] = [];
  for (let k = limit - 1; k >= 0; k--) {
    const bucket = lastBucket - k * step;
    if (bucket < HISTORY_START_SEC) continue;
    const span = Math.min(step, Math.max(0, nowSec - bucket)); // the bar that is still forming only reaches "now"
    let open = 0;
    let close = 0;
    let high = -Infinity;
    let low = Infinity;
    for (let i = 0; i <= SAMPLES_PER_BAR; i++) {
      const p = priceAt(symbol, seed, bucket + (span * i) / SAMPLES_PER_BAR);
      if (i === 0) open = p;
      close = p;
      high = Math.max(high, p);
      low = Math.min(low, p);
    }
    out.t.push(bucket);
    out.o.push(round(open));
    out.h.push(round(high));
    out.l.push(round(low));
    out.c.push(round(close));
    if (withVolume) volume.push(Math.round(20_000 * (step / 60) * (0.4 + 1.2 * hash01(seed ^ 0x5bd1e995, bucket / step))));
  }
  if (withVolume) out.v = volume;
  out.more = out.t.length === limit;
  return out;
}
