import { describe, expect, it, vi } from 'vitest';
import { formatCountdown, formatLegend, formatPercent, formatVolume, getTimeFormatter, priceDecimals } from '../../../src/render/format';

describe('priceDecimals', () => {
  it('follows the magnitude', () => {
    expect(priceDecimals(97_432.5)).toBe(2);
    expect(priceDecimals(1000)).toBe(2);
    expect(priceDecimals(187.43)).toBe(2);
    expect(priceDecimals(10)).toBe(2);
    expect(priceDecimals(1.0843)).toBe(4);
    expect(priceDecimals(0.66123)).toBe(5);
    expect(priceDecimals(0.012345)).toBe(6);
    expect(priceDecimals(0.000123)).toBe(6);
  });

  it('never exceeds 6 and falls back to 2 for bad input', () => {
    for (const p of [1e9, 5000, 50, 5, 0.5, 0.05, 1e-9]) expect(priceDecimals(p)).toBeLessThanOrEqual(6);
    for (const p of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(priceDecimals(p)).toBe(2);
  });
});

describe('formatCountdown', () => {
  it('prints mm:ss and h:mm:ss', () => {
    expect(formatCountdown(42_000)).toBe('00:42');
    expect(formatCountdown(42_999)).toBe('00:42');
    expect(formatCountdown(61_000)).toBe('01:01');
    expect(formatCountdown(599_000)).toBe('09:59');
    expect(formatCountdown(3_600_000)).toBe('1:00:00');
    expect(formatCountdown(3_725_000)).toBe('1:02:05');
    expect(formatCountdown(86_399_000)).toBe('23:59:59');
  });

  it('clamps at zero', () => {
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(-5000)).toBe('00:00');
    expect(formatCountdown(Number.NaN)).toBe('00:00');
  });
});

describe('formatVolume', () => {
  it('abbreviates thousands, millions and billions', () => {
    expect(formatVolume(950)).toBe('950');
    expect(formatVolume(0)).toBe('0');
    expect(formatVolume(12.5)).toBe('12.5');
    expect(formatVolume(1234)).toBe('1.2K');
    expect(formatVolume(1000)).toBe('1K');
    expect(formatVolume(3_400_000)).toBe('3.4M');
    expect(formatVolume(1_500_000_000)).toBe('1.5B');
  });

  it('never prints 1000K', () => {
    expect(formatVolume(999_960)).toBe('1M');
    expect(formatVolume(999_000)).toBe('999K');
  });

  it('is empty for non-finite input', () => {
    expect(formatVolume(Number.NaN)).toBe('');
  });
});

describe('formatPercent', () => {
  it('signs and rounds', () => {
    expect(formatPercent(2)).toBe('+2.00%');
    expect(formatPercent(-0.374)).toBe('-0.37%');
    expect(formatPercent(0)).toBe('0.00%');
    expect(formatPercent(-0.001)).toBe('0.00%');
    expect(formatPercent(Number.NaN)).toBe('');
  });
});

describe('formatLegend', () => {
  it('prints O H L C, the percent and the volume only when the bar has one', () => {
    const bar = { time: 0, open: 100, high: 105, low: 95, close: 102 };
    expect(formatLegend({ ...bar, volume: 1234 }, 2)).toBe('O 100.00  H 105.00  L 95.00  C 102.00  +2.00%  V 1.2K');
    expect(formatLegend(bar, 2)).toBe('O 100.00  H 105.00  L 95.00  C 102.00  +2.00%');
    expect(formatLegend({ ...bar, close: 98 }, 1)).toBe('O 100.0  H 105.0  L 95.0  C 98.0  -2.00%');
  });
});

describe('getTimeFormatter', () => {
  const t = Date.UTC(2026, 11, 13, 14, 30, 0) / 1000;

  it('formats in the requested zone', () => {
    const utc = getTimeFormatter('UTC', 'en-US');
    expect(utc.hm(t)).toBe('14:30');
    expect(utc.day(t)).toBe('13');
    expect(utc.month(t)).toBe('Dec');
    expect(utc.year(t)).toBe('2026');
    expect(getTimeFormatter('Asia/Tokyo', 'en-US').hm(t)).toBe('23:30');
    expect(utc.full(t, '1m')).toContain('14:30');
    expect(utc.full(t, '1d')).not.toContain('14:30');
    expect(utc.full(t, '1d')).toContain('2026');
  });

  it('reports the UTC offset, including half-hour zones and a night-time clock', () => {
    expect(getTimeFormatter('UTC', 'en-US').offsetSeconds(t)).toBe(0);
    expect(getTimeFormatter('Asia/Kolkata', 'en-US').offsetSeconds(t)).toBe(19_800);
    expect(getTimeFormatter('America/New_York', 'en-US').offsetSeconds(t)).toBe(-18_000);
    expect(getTimeFormatter('America/New_York', 'en-US').offsetSeconds(Date.UTC(2026, 6, 1) / 1000)).toBe(-14_400);
    const midnight = Date.UTC(2026, 11, 13, 0, 0, 0) / 1000;
    expect(getTimeFormatter('UTC', 'en-US').hm(midnight)).toBe('00:00');
  });

  it('builds the Intl formatters once per (timeZone, locale)', () => {
    const spy = vi.spyOn(Intl, 'DateTimeFormat');
    try {
      const fmt = getTimeFormatter('Pacific/Auckland', 'en-NZ');
      const created = spy.mock.calls.length;
      expect(created).toBeGreaterThan(0);
      for (let i = 0; i < 20; i++) {
        fmt.hm(t + i);
        fmt.full(t + i, '1m');
        fmt.offsetSeconds(t + i);
        expect(getTimeFormatter('Pacific/Auckland', 'en-NZ')).toBe(fmt);
      }
      expect(spy.mock.calls.length).toBe(created);
      getTimeFormatter('Pacific/Auckland', 'en-US');
      expect(spy.mock.calls.length).toBeGreaterThan(created);
    } finally {
      spy.mockRestore();
    }
  });

  it('uses the runtime zone when none is given', () => {
    const local = getTimeFormatter(undefined, 'en-US');
    expect(local.offsetSeconds(t)).toBe(-new Date(t * 1000).getTimezoneOffset() * 60);
  });
});
