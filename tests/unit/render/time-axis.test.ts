import { describe, expect, it } from 'vitest';
import { indexToX } from '../../../src/core/scale/time-scale';
import type { TimeScaleState } from '../../../src/core/scale/types';
import { getTimeFormatter } from '../../../src/render/format';
import { MIN_LABEL_PX, chooseTimeLabels, createTimeLabels } from '../../../src/render/time-axis';
import type { TimeLabels } from '../../../src/render/time-axis';
import { INTERVAL, T0 } from './fixtures';

const fmt = getTimeFormatter('UTC', 'en-US');

function times(count: number, interval: number, start = T0, skipAfter: Array<[number, number]> = []): Float64Array {
  const out = new Float64Array(count);
  let t = start;
  for (let i = 0; i < count; i++) {
    out[i] = t;
    t += interval;
    for (const [at, skip] of skipAfter) if (i === at) t += skip * interval;
  }
  return out;
}

/** Newest bar at the right edge, `width` CSS px of plot. */
const scaleOf = (width: number, barSpacing: number, length: number): TimeScaleState => ({ width, barSpacing, rightIndex: length - 1 + 2 });

function run(t: Float64Array, interval: number, barSpacing: number, width = 800): TimeLabels {
  const out = createTimeLabels();
  chooseTimeLabels(out, scaleOf(width, barSpacing, t.length), t, t.length, interval, fmt);
  return out;
}

const spacings = (out: TimeLabels): number[] => Array.from({ length: out.count - 1 }, (_, k) => out.x[k + 1]! - out.x[k]!);
const textsOf = (out: TimeLabels): string[] => out.text.slice(0, out.count);

describe('chooseTimeLabels', () => {
  it('puts 1m labels on whole 15-minute marks, 90-130 px apart', () => {
    const out = run(times(400, 60), 60, 8);
    expect(out.count).toBeGreaterThan(4);
    for (const gap of spacings(out)) {
      expect(gap).toBeGreaterThanOrEqual(MIN_LABEL_PX);
      expect(gap).toBeLessThanOrEqual(130);
    }
    for (let k = 0; k < out.count; k++) {
      if (out.bold[k] === 0) expect(out.text[k]).toMatch(/^\d\d:(00|15|30|45)$/);
    }
  });

  it('keeps each label at the x of its bar on the logical axis', () => {
    const t = times(400, 60);
    const scale = scaleOf(800, 8, 400);
    const out = createTimeLabels();
    chooseTimeLabels(out, scale, t, 400, 60, fmt);
    for (let k = 0; k < out.count; k++) expect(out.x[k]).toBe(indexToX(scale, out.index[k]!));
  });

  it('emphasises a new day with a bold day number', () => {
    const start = T0 + 86_400 - 350 * 60; // midnight is bar 350, inside the last 100 bars that are in view
    const out = run(times(400, 60, start), 60, 8);
    const bold = Array.from({ length: out.count }, (_, k) => k).filter((k) => out.bold[k] === 1);
    expect(bold).toHaveLength(1);
    expect(out.text[bold[0]!]).toBe('14');
    expect(textsOf(out)).toContain('23:45');
  });

  it('uses 12-hour steps for 1h bars, with the day number at midnight', () => {
    const out = run(times(120, 3600), 3600, 8);
    for (let k = 0; k < out.count; k++) {
      if (out.bold[k] === 0) expect(out.text[k]).toBe('12:00');
      else expect(out.text[k]).toMatch(/^\d+$/);
    }
    expect(out.count).toBeGreaterThan(2);
    for (const gap of spacings(out)) expect(gap).toBeGreaterThanOrEqual(MIN_LABEL_PX);
  });

  it('shows month and year starts in bold on daily bars', () => {
    const start = Date.UTC(2026, 10, 10) / 1000; // Nov 10 2026, 180 daily bars into 2027
    const out = run(times(180, INTERVAL['1d'], start), INTERVAL['1d'], 8, 1400);
    const bold = textsOf(out).filter((_, k) => out.bold[k] === 1);
    expect(bold).toEqual(expect.arrayContaining(['Dec', '2027', 'Feb']));
    expect(bold).not.toContain('Jan');
    for (const gap of spacings(out)) expect(gap).toBeGreaterThanOrEqual(MIN_LABEL_PX);
  });

  it('shows plain day numbers when daily bars are wide, with month starts bold', () => {
    const out = run(times(60, INTERVAL['1d'], Date.UTC(2026, 11, 20) / 1000), INTERVAL['1d'], 40); // shows Jan 30 - Feb 17
    for (let k = 0; k < out.count; k++) {
      if (out.bold[k] === 0) expect(Number(out.text[k]) % 5).toBe(0);
    }
    expect(textsOf(out)).toContain('Feb');
    expect(out.bold[textsOf(out).indexOf('Feb')]).toBe(1);
  });

  it('never packs labels closer than the minimum, even across gaps in the data', () => {
    // 1h bars with a missing weekend (48 bars) twice: times are not evenly spaced, the index axis still is.
    const t = times(300, 3600, T0, [[60, 48], [160, 48]]);
    for (const spacing of [3, 8, 20]) {
      const out = run(t, 3600, spacing, 1000);
      expect(out.count).toBeGreaterThan(0);
      for (const gap of spacings(out)) expect(gap).toBeGreaterThanOrEqual(MIN_LABEL_PX);
    }
  });

  it('honours the minimum at every zoom level and timeframe', () => {
    for (const interval of Object.values(INTERVAL)) {
      for (const spacing of [0.5, 1, 2.5, 6, 12, 30, 100]) {
        const out = run(times(2000, interval), interval, spacing, 1000);
        for (const gap of spacings(out)) expect(gap).toBeGreaterThanOrEqual(MIN_LABEL_PX);
        for (let k = 0; k < out.count; k++) {
          expect(out.x[k]).toBeGreaterThanOrEqual(-spacing / 2);
          expect(out.x[k]).toBeLessThanOrEqual(1000 + spacing / 2);
        }
      }
    }
  });

  it('gives no labels without bars, and fills the same buffers every time', () => {
    const out = createTimeLabels(8);
    const arrays = [out.x, out.index, out.bold, out.text];
    chooseTimeLabels(out, scaleOf(800, 8, 0), new Float64Array(0), 0, 60, fmt);
    expect(out.count).toBe(0);
    const t = times(400, 60);
    chooseTimeLabels(out, scaleOf(800, 8, 400), t, 400, 60, fmt);
    expect(out.count).toBeGreaterThan(0);
    expect(out.count).toBeLessThanOrEqual(8);
    expect([out.x, out.index, out.bold, out.text]).toEqual(arrays);
    expect(out.x).toBe(arrays[0]);
  });

  it('only labels bars that are in view', () => {
    const t = times(2000, 60);
    const scale: TimeScaleState = { width: 800, barSpacing: 8, rightIndex: 1000 };
    const out = createTimeLabels();
    chooseTimeLabels(out, scale, t, 2000, 60, fmt);
    for (let k = 0; k < out.count; k++) {
      expect(out.index[k]).toBeGreaterThanOrEqual(1000 - 101);
      expect(out.index[k]).toBeLessThanOrEqual(1000);
    }
  });

  it('respects the zone: Kolkata midnight is the day boundary there', () => {
    const kolkata = getTimeFormatter('Asia/Kolkata', 'en-US');
    const start = T0 + 18.5 * 3600 - 250 * 60; // local midnight (18:30 UTC) is bar 250
    const t = times(300, 60, start);
    const out = createTimeLabels();
    chooseTimeLabels(out, scaleOf(800, 8, 300), t, 300, 60, kolkata);
    const k = Array.from({ length: out.count }, (_, i) => i).find((i) => out.bold[i] === 1)!;
    expect(out.text[k]).toBe('14');
    expect(kolkata.hm(t[out.index[k]!]!)).toBe('00:00');
  });
});
