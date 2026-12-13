// Time-axis label selection. Pure: no canvas. Bars sit on a LOGICAL index axis, so bar times are not evenly
// spaced when there are gaps; labels are chosen by index position (pixels) and by wall-clock alignment (text).

import { indexToX, visibleBars } from '../core/scale/time-scale';
import type { TimeScaleState } from '../core/scale/types';
import type { TimeFormatter } from './format';

/** Fewest CSS px between two label centres. With the step ladder below, typical spacing is 90-200 px. */
export const MIN_LABEL_PX = 90;

/** Reusable output: `count` labels, parallel arrays, nothing is allocated per call. */
export interface TimeLabels {
  count: number;
  /** CSS px of the label centre, from the left edge of the plot. */
  x: Float64Array;
  /** Bar index each label belongs to. */
  index: Int32Array;
  /** 1 when the label marks a new day (intraday), month or year and is drawn bold. */
  bold: Uint8Array;
  text: string[];
}

export function createTimeLabels(capacity = 128): TimeLabels {
  return { count: 0, x: new Float64Array(capacity), index: new Int32Array(capacity), bold: new Uint8Array(capacity), text: new Array<string>(capacity).fill('') };
}

const DAY = 86_400;

interface Step {
  kind: 'clock' | 'day' | 'month';
  /** Seconds for 'clock' (labels at wall-clock multiples), days of the month for 'day', months for 'month'. */
  n: number;
  /** Approximate seconds between labels, used to pick the finest step that fits. */
  seconds: number;
}

const clock = (n: number): Step => ({ kind: 'clock', n, seconds: n });
const STEPS: readonly Step[] = [
  clock(60), clock(120), clock(300), clock(600), clock(900), clock(1800), clock(3600), clock(7200), clock(14_400), clock(21_600), clock(43_200),
  { kind: 'day', n: 1, seconds: DAY },
  { kind: 'day', n: 2, seconds: 2 * DAY },
  { kind: 'day', n: 5, seconds: 5 * DAY },
  { kind: 'day', n: 10, seconds: 10 * DAY },
  { kind: 'day', n: 15, seconds: 15 * DAY },
  { kind: 'month', n: 1, seconds: 30.44 * DAY },
  { kind: 'month', n: 3, seconds: 91.3 * DAY },
  { kind: 'month', n: 6, seconds: 182.6 * DAY },
  { kind: 'month', n: 12, seconds: 365.25 * DAY },
];

/** Finest step whose labels are at least `minPx` apart on a gapless axis, and never finer than one bar. */
function pickStep(interval: number, barSpacing: number, minPx: number): Step {
  const needed = (minPx / barSpacing) * interval;
  return STEPS.find((s) => s.seconds >= needed && s.seconds >= interval) ?? STEPS[STEPS.length - 1]!;
}

const cur = { y: 0, m: 0, d: 0 };
const prev = { y: 0, m: 0, d: 0 };

/** Civil date of a day number (days since 1970-01-01), after Howard Hinnant's `civil_from_days`. */
function civilFromDays(days: number, out: { y: number; m: number; d: number }): void {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  out.d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  out.m = mp < 10 ? mp + 3 : mp - 9;
  out.y = yoe + era * 400 + (out.m <= 2 ? 1 : 0);
}

/**
 * Fills `out` with the labels for the visible bars. `times` are bar times (epoch seconds, ascending),
 * `interval` is seconds per bar. Labels sit on whole wall-clock steps (15:00, 15:15, ...); a new day, month
 * or year always gets a bold label ("13", "Dec", "2027") and wins over a plain label that is too close.
 * Consecutive labels are never closer than `minPx`.
 */
export function chooseTimeLabels(
  out: TimeLabels,
  scale: TimeScaleState,
  times: ArrayLike<number>,
  length: number,
  interval: number,
  fmt: TimeFormatter,
  minPx: number = MIN_LABEL_PX,
): void {
  out.count = 0;
  const range = visibleBars(scale, length);
  if (range === null || !(scale.barSpacing > 0) || !(interval > 0)) return;

  const step = pickStep(interval, scale.barSpacing, minPx);
  const offset = fmt.offsetSeconds(times[range.first]!);
  const capacity = out.x.length;
  let prevDay = Math.floor(((range.first > 0 ? times[range.first - 1]! : times[range.first]!) + offset) / DAY);

  for (let i = range.first; i <= range.last && out.count < capacity; i++) {
    const t = times[i]!;
    const local = t + offset;
    const day = Math.floor(local / DAY);
    // 0 plain, 1 new day, 2 new month, 3 new year
    let boundary = 0;
    if (day !== prevDay) {
      civilFromDays(day, cur);
      civilFromDays(prevDay, prev);
      boundary = cur.y !== prev.y ? 3 : cur.m !== prev.m ? 2 : 1;
      prevDay = day;
    }

    let candidate: boolean;
    if (step.kind === 'clock') candidate = boundary > 0 || local % step.n === 0;
    else if (step.kind === 'day') candidate = boundary >= 2 || (boundary === 1 && (step.n === 1 || cur.d % step.n === 0));
    else candidate = boundary >= 2 && (cur.m - 1) % step.n === 0;
    if (!candidate) continue;

    const bold = boundary >= 2 || (boundary === 1 && interval < DAY) ? 1 : 0;
    const x = indexToX(scale, i);
    const n = out.count;
    if (n === 0 || x - out.x[n - 1]! >= minPx) {
      put(out, n, i, x, bold, text(boundary, t, fmt));
      out.count = n + 1;
    } else if (bold === 1 && out.bold[n - 1] === 0 && (n === 1 || x - out.x[n - 2]! >= minPx)) {
      put(out, n - 1, i, x, bold, text(boundary, t, fmt)); // a boundary replaces the plain label it crowds
    }
  }
}

function text(boundary: number, t: number, fmt: TimeFormatter): string {
  if (boundary === 3) return fmt.year(t);
  if (boundary === 2) return fmt.month(t);
  if (boundary === 1) return fmt.day(t);
  return fmt.hm(t);
}

function put(out: TimeLabels, k: number, index: number, x: number, bold: number, label: string): void {
  out.x[k] = x;
  out.index[k] = index;
  out.bold[k] = bold;
  out.text[k] = label;
}
