// Number and time formatting. Intl formatters are built once per (timeZone, locale) and cached.

import type { Bar, Timeframe } from '../core/types';
import { formatPrice } from '../core/scale/price-scale';

/** Decimals that suit a price of this magnitude: 2 from 10 up, 4 for forex-like 1.0843, 5-6 below 1. */
export function priceDecimals(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 2;
  if (price >= 10) return 2;
  if (price >= 1) return 4;
  if (price >= 0.1) return 5;
  return 6;
}

/** "mm:ss", or "h:mm:ss" from one hour up. Negative and non-finite input counts as 0. */
export function formatCountdown(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const two = (n: number): string => (n < 10 ? `0${n}` : String(n));
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

const SUFFIXES = ['', 'K', 'M', 'B', 'T'];

/** 950 -> "950", 1234 -> "1.2K", 3400000 -> "3.4M". Empty for non-finite input. */
export function formatVolume(volume: number): string {
  if (!Number.isFinite(volume)) return '';
  let n = Math.abs(volume);
  let unit = 0;
  while (n >= 999.95 && unit < SUFFIXES.length - 1) {
    n /= 1000;
    unit += 1;
  }
  const text = unit === 0 ? String(Number(n.toFixed(2))) : String(Number(n.toFixed(1)));
  return `${volume < 0 ? '-' : ''}${text}${SUFFIXES[unit]}`;
}

/** Signed percent with two decimals: "+2.00%", "-0.37%", "0.00%". Empty for non-finite input. */
export function formatPercent(percent: number): string {
  if (!Number.isFinite(percent)) return '';
  const text = percent.toFixed(2);
  if (Number(text) === 0) return '0.00%';
  return `${percent > 0 ? '+' : ''}${text}%`;
}

/** Legend line for one bar: "O 100.00  H 105.00  L 95.00  C 102.00  +2.00%  V 1.2K". Percent is close against open. */
export function formatLegend(bar: Bar, decimals: number): string {
  const o = formatPrice(bar.open, decimals);
  const h = formatPrice(bar.high, decimals);
  const l = formatPrice(bar.low, decimals);
  const c = formatPrice(bar.close, decimals);
  const pct = formatPercent(((bar.close - bar.open) / bar.open) * 100);
  const volume = bar.volume !== undefined && Number.isFinite(bar.volume) ? `  V ${formatVolume(bar.volume)}` : '';
  return `O ${o}  H ${h}  L ${l}  C ${c}  ${pct}${volume}`;
}

/** Time formatting in one zone and locale. `timeSec` is UTC epoch seconds everywhere. */
export interface TimeFormatter {
  /** "14:30", 24 hour. */
  hm(timeSec: number): string;
  /** "13" */
  day(timeSec: number): string;
  /** "Dec" */
  month(timeSec: number): string;
  /** "2026" */
  year(timeSec: number): string;
  /** Full stamp for the crosshair pill: date only for 1d, else date and time. */
  full(timeSec: number, timeframe: Timeframe): string;
  /** Seconds to add to a UTC time to get the wall-clock time in this zone. */
  offsetSeconds(timeSec: number): number;
}

const formatters = new Map<string, TimeFormatter>();

/** `timeZone` undefined means the runtime's local zone. The same instance comes back for the same arguments. */
export function getTimeFormatter(timeZone?: string, locale?: string): TimeFormatter {
  const key = `${timeZone ?? ''}|${locale ?? ''}`;
  let found = formatters.get(key);
  if (found === undefined) {
    found = createTimeFormatter(timeZone, locale);
    formatters.set(key, found);
  }
  return found;
}

function createTimeFormatter(timeZone: string | undefined, locale: string | undefined): TimeFormatter {
  const make = (options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat =>
    new Intl.DateTimeFormat(locale, { timeZone, ...options });
  const hm = make({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const day = make({ day: 'numeric' });
  const month = make({ month: 'short' });
  const year = make({ year: 'numeric' });
  const date = make({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const dateTime = make({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const parts = make({ year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' });

  return {
    hm: (t) => hm.format(t * 1000),
    day: (t) => day.format(t * 1000),
    month: (t) => month.format(t * 1000),
    year: (t) => year.format(t * 1000),
    full: (t, timeframe) => (timeframe === '1d' ? date : dateTime).format(t * 1000),
    offsetSeconds(t) {
      const whole = Math.floor(t);
      const v: Record<string, number> = {};
      for (const p of parts.formatToParts(whole * 1000)) if (p.type !== 'literal') v[p.type] = Number(p.value);
      return Date.UTC(v.year!, v.month! - 1, v.day!, v.hour! % 24, v.minute!, v.second!) / 1000 - whole;
    },
  };
}
