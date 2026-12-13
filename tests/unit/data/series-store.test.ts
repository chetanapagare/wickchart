import { describe, expect, it } from 'vitest';
import { FLAG_GAP_BEFORE, FLAG_LIVE, FLAG_REPAIRED, SeriesStore } from '../../../src/core/data/series-store';
import type { Bar, Tick } from '../../../src/core/types';

const DAY = 1_700_006_400; // 2023-11-15T00:00:00Z, aligned to every timeframe

/** A tick at `sec` epoch seconds (fractions allowed). */
function tick(sec: number, price: number, seq?: number): Tick {
  const t: Tick = { symbol: 'BTC/USD', time: Math.round(sec * 1000), price };
  if (seq !== undefined) t.seq = seq;
  return t;
}

function bar(sec: number, open: number, high: number, low: number, close: number, volume?: number): Bar {
  const b: Bar = { time: sec, open, high, low, close };
  if (volume !== undefined) b.volume = volume;
  return b;
}

function snap(store: SeriesStore) {
  const c = store.columns();
  return {
    time: Array.from(c.time),
    open: Array.from(c.open),
    high: Array.from(c.high),
    low: Array.from(c.low),
    close: Array.from(c.close),
    volume: Array.from(c.volume),
    flags: Array.from(c.flags),
  };
}

const gapAt = (s: SeriesStore, i: number) => (s.columns().flags[i]! & FLAG_GAP_BEFORE) !== 0;

describe('SeriesStore: basics', () => {
  it('starts empty', () => {
    const s = new SeriesStore('1m');
    expect(s.length).toBe(0);
    expect(s.interval).toBe(60);
    expect(s.timeframe).toBe('1m');
    expect(s.lastBar()).toBeUndefined();
    expect(s.hasVolume).toBe(false);
    expect(s.indexAtOrBefore(DAY)).toBe(-1);
    expect(s.priceRange(0, 0)).toBeNull();
    expect(s.columns().time.length).toBe(0);
  });

  it('creates a bar at the bucket start from the first tick', () => {
    const s = new SeriesStore('1m');
    const r = s.applyTick(tick(DAY + 37.5, 100, 1));
    expect(r).toEqual({ status: 'applied', index: 0, created: true, dropped: 0 });
    expect(s.barAt(0)).toEqual({ time: DAY, open: 100, high: 100, low: 100, close: 100 });
    expect(s.barAt(0)).not.toHaveProperty('volume');
  });

  it('floors tick milliseconds into the right bucket at the boundary', () => {
    const s = new SeriesStore('1m');
    s.applyTick({ symbol: 'X', time: (DAY + 59) * 1000 + 999, price: 1, seq: 1 });
    s.applyTick({ symbol: 'X', time: (DAY + 60) * 1000, price: 2, seq: 2 });
    expect(s.length).toBe(2);
    expect(s.timeAt(0)).toBe(DAY);
    expect(s.timeAt(1)).toBe(DAY + 60);
  });

  it('merges the ticks of one bucket into open, high, low and close', () => {
    const s = new SeriesStore('1m');
    [100, 105, 98, 101].forEach((p, i) => s.applyTick(tick(DAY + 10 * (i + 1), p, i + 1)));
    expect(s.length).toBe(1);
    expect(s.barAt(0)).toEqual({ time: DAY, open: 100, high: 105, low: 98, close: 101 });
  });

  it('appends a new bar for the next bucket and reports it', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 10, 100, 1));
    const r = s.applyTick(tick(DAY + 70, 101, 2));
    expect(r).toEqual({ status: 'applied', index: 1, created: true, dropped: 0 });
    const again = s.applyTick(tick(DAY + 80, 102, 3));
    expect(again).toEqual({ status: 'applied', index: 1, created: false, dropped: 0 });
  });

  it.each([
    ['5m', 300],
    ['15m', 900],
    ['1h', 3600],
    ['1d', 86400],
  ] as const)('buckets %s ticks into %i-second bars', (tf, secs) => {
    const s = new SeriesStore(tf);
    s.applyTick(tick(DAY + 1, 10, 1));
    s.applyTick(tick(DAY + secs - 1, 12, 2));
    s.applyTick(tick(DAY + secs, 11, 3));
    expect(s.length).toBe(2);
    expect(s.barAt(0)).toEqual({ time: DAY, open: 10, high: 12, low: 10, close: 12 });
    expect(s.barAt(1)).toEqual({ time: DAY + secs, open: 11, high: 11, low: 11, close: 11 });
  });
});

describe('SeriesStore: order key (A1)', () => {
  it('orders ticks that share one minute-rounded time by seq, whatever the arrival order', () => {
    const s = new SeriesStore('1m');
    const rounded = DAY + 60; // the source rounded all three to the minute
    s.applyTick(tick(rounded, 30, 3));
    s.applyTick(tick(rounded, 10, 1));
    s.applyTick(tick(rounded, 20, 2));
    expect(s.barAt(0)).toEqual({ time: DAY + 60, open: 10, high: 30, low: 10, close: 30 });
  });

  it('orders by time first and uses seq only to break ties', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 50, 5, 1)); // later time, lower seq
    s.applyTick(tick(DAY + 10, 9, 2)); // earlier time, higher seq
    expect(s.barAt(0)).toMatchObject({ open: 9, close: 5 });
  });

  it('gives seq-less ticks an arrival counter, so the later arrival closes the bar', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 5, 7));
    s.applyTick(tick(DAY + 5, 8));
    expect(s.barAt(0)).toMatchObject({ open: 7, close: 8 });
  });
});

describe('SeriesStore: duplicates', () => {
  it('ignores a tick whose seq was already applied', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 5, 7, 1));
    const before = snap(s);
    expect(s.applyTick(tick(DAY + 5, 7, 1))).toEqual({ status: 'duplicate' });
    expect(snap(s)).toEqual(before);
  });

  it('recognises a replayed seq after its bucket was left behind', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 5, 7, 1));
    s.applyTick(tick(DAY + 65, 8, 2));
    expect(s.applyTick(tick(DAY + 5, 7, 1)).status).toBe('duplicate');
  });

  it('forgets seq values beyond the window, and the merge stays idempotent anyway', () => {
    const s = new SeriesStore('1m', { seenWindow: 4 });
    for (let i = 1; i <= 6; i++) s.applyTick(tick(DAY + i, 100 + i, i));
    const before = snap(s);
    expect(s.applyTick(tick(DAY + 6, 106, 6)).status).toBe('duplicate'); // still inside the window
    expect(s.applyTick(tick(DAY + 1, 101, 1)).status).toBe('applied'); // evicted, so applied again...
    expect(snap(s)).toEqual(before); // ...without changing anything
  });

  it('accepts a seq again after clearSeen (a new proxy run)', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 5, 7, 1));
    s.clearSeen();
    expect(s.applyTick(tick(DAY + 5, 7, 1)).status).toBe('applied');
  });

  it('drops a seq-less tick equal in time and price to the one just applied', () => {
    const s = new SeriesStore('1m');
    expect(s.applyTick(tick(DAY + 5, 7)).status).toBe('applied');
    expect(s.applyTick(tick(DAY + 5, 7)).status).toBe('duplicate');
  });

  it('does not treat a non-consecutive repeat of a seq-less tick as a duplicate', () => {
    const s = new SeriesStore('1m');
    expect(s.applyTick(tick(DAY + 5, 7)).status).toBe('applied');
    expect(s.applyTick(tick(DAY + 6, 8)).status).toBe('applied');
    expect(s.applyTick(tick(DAY + 5, 7)).status).toBe('applied');
  });

  it('never applies the seq-less rule to a tick that carries a seq', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 5, 7, 1));
    expect(s.applyTick(tick(DAY + 5, 7, 2)).status).toBe('applied');
  });
});

describe('SeriesStore: late and out-of-order ticks', () => {
  it('merges a late tick into an older bar that exists', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 10, 100, 1));
    s.applyTick(tick(DAY + 70, 200, 2));
    const r = s.applyTick(tick(DAY + 30, 150, 3));
    expect(r).toEqual({ status: 'applied', index: 0, created: false, dropped: 0 });
    expect(s.barAt(0)).toEqual({ time: DAY, open: 100, high: 150, low: 100, close: 150 });
    expect(s.barAt(1)).toEqual({ time: DAY + 60, open: 200, high: 200, low: 200, close: 200 });
  });

  it('inserts a missing older bucket in sorted position', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY, 1, 1));
    s.applyTick(tick(DAY + 180, 3, 2));
    const r = s.applyTick(tick(DAY + 60, 2, 3));
    expect(r).toEqual({ status: 'applied', index: 1, created: true, dropped: 0 });
    expect(Array.from(s.columns().time)).toEqual([DAY, DAY + 60, DAY + 180]);
  });

  it('recomputes the gap flags around inserted bars', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY, 1, 1));
    s.applyTick(tick(DAY + 180, 3, 2)); // minutes 1 and 2 missing
    s.applyTick(tick(DAY + 300, 5, 3)); // minute 4 missing
    expect([0, 1, 2].map((i) => gapAt(s, i))).toEqual([false, true, true]);
    s.applyTick(tick(DAY + 60, 2, 4)); // [0, 1, 3, 5]
    expect([0, 1, 2, 3].map((i) => gapAt(s, i))).toEqual([false, false, true, true]);
    s.applyTick(tick(DAY + 120, 2.5, 5)); // [0, 1, 2, 3, 5]
    expect([0, 1, 2, 3, 4].map((i) => gapAt(s, i))).toEqual([false, false, false, false, true]);
  });

  it('accepts a tick a few buckets before the first bar and flags the seam', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 600, 10, 1));
    const r = s.applyTick(tick(DAY + 60, 9, 2));
    expect(r).toMatchObject({ status: 'applied', index: 0, created: true });
    expect(s.length).toBe(2);
    expect(gapAt(s, 0)).toBe(false);
    expect(gapAt(s, 1)).toBe(true);
  });

  it('rejects ticks absurdly far from the stored range and leaves it untouched', () => {
    const s = new SeriesStore('1m', { maxTimeSkewSeconds: 3600 });
    s.applyTick(tick(DAY + 7200, 10, 1));
    const before = snap(s);
    expect(s.applyTick(tick(DAY + 7200 + 3 * 3600, 10, 2)).status).toBe('rejected');
    expect(s.applyTick(tick(DAY + 7200 - 3 * 3600, 10, 3)).status).toBe('rejected');
    expect(snap(s)).toEqual(before);
  });
});

describe('SeriesStore: gaps', () => {
  it('flags the bar after a missing interval and never flags the first bar', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY, 1, 1));
    s.applyTick(tick(DAY + 60, 1, 2));
    s.applyTick(tick(DAY + 180, 1, 3));
    expect([0, 1, 2].map((i) => gapAt(s, i))).toEqual([false, false, true]);
  });

  it('flags once, however many buckets are missing, and creates no fake bars', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY, 1, 1));
    s.applyTick(tick(DAY + 600, 1, 2));
    expect(s.length).toBe(2);
    expect(gapAt(s, 1)).toBe(true);
  });
});

describe('SeriesStore: invalid input', () => {
  const base = { symbol: 'X', time: DAY * 1000, price: 5 };
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['a string', 'tick'],
    ['an array', []],
    ['an empty object', {}],
    ['a NaN price', { ...base, price: Number.NaN }],
    ['an infinite price', { ...base, price: Number.POSITIVE_INFINITY }],
    ['a zero price', { ...base, price: 0 }],
    ['a negative price', { ...base, price: -1 }],
    ['a string price', { ...base, price: '5' }],
    ['a NaN time', { ...base, time: Number.NaN }],
    ['a negative seq', { ...base, seq: -1 }],
    ['a fractional seq', { ...base, seq: 1.5 }],
  ])('rejects %s with a reason and leaves the store untouched', (_name, bad) => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY, 5, 1));
    const before = snap(s);
    const r = s.applyTick(bad as Tick);
    expect(r.status).toBe('rejected');
    if (r.status === 'rejected') expect(r.reason.length).toBeGreaterThan(0);
    expect(snap(s)).toEqual(before);
  });

  it('does not remember the seq of a rejected tick', () => {
    const s = new SeriesStore('1m');
    expect(s.applyTick({ symbol: 'X', time: DAY * 1000, price: Number.NaN, seq: 9 }).status).toBe('rejected');
    expect(s.applyTick({ symbol: 'X', time: DAY * 1000, price: 5, seq: 9 }).status).toBe('applied');
  });
});

describe('SeriesStore: setHistory', () => {
  it('sorts, de-duplicates (the later bar wins) and counts rejected bars', () => {
    const s = new SeriesStore('1m');
    const r = s.setHistory([
      bar(DAY + 120, 3, 4, 2, 3),
      bar(DAY, 1, 2, 1, 2),
      bar(DAY + 60, 2, 3, 2, 3),
      bar(DAY + 60, 20, 30, 20, 30),
      bar(DAY + 180, 5, 4, 6, 5), // high below low
    ]);
    expect(r).toMatchObject({ accepted: 3, rejected: 1, dropped: 0 });
    expect(typeof r.firstReason).toBe('string');
    expect(Array.from(s.columns().time)).toEqual([DAY, DAY + 60, DAY + 120]);
    expect(s.barAt(1)).toEqual({ time: DAY + 60, open: 20, high: 30, low: 20, close: 30 });
  });

  it('snaps bar times that are not bucket-aligned to the bucket start', () => {
    const s = new SeriesStore('1h');
    s.setHistory([bar(DAY + 3600 + 1800, 1, 2, 1, 2)]);
    expect(s.timeAt(0)).toBe(DAY + 3600);
  });

  it('replaces earlier content, flags and remembered seq values', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 5, 9, 1));
    s.setHistory([bar(DAY + 600, 1, 2, 1, 2)]);
    expect(s.length).toBe(1);
    expect(s.columns().flags[0]).toBe(0);
    expect(s.applyTick(tick(DAY + 5, 9, 1)).status).toBe('applied');
  });

  it('flags gaps between history bars but not live state', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(DAY, 1, 2, 1, 2), bar(DAY + 60, 1, 2, 1, 2), bar(DAY + 300, 1, 2, 1, 2)]);
    expect([0, 1, 2].map((i) => gapAt(s, i))).toEqual([false, false, true]);
    expect(Array.from(s.columns().flags).some((f) => (f & FLAG_LIVE) !== 0)).toBe(false);
  });

  it('keeps volume only when the history carries it', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(DAY, 1, 2, 1, 2), bar(DAY + 60, 2, 3, 2, 3)]);
    expect(s.hasVolume).toBe(false);
    expect(s.barAt(0)).not.toHaveProperty('volume');
    s.setHistory([bar(DAY, 1, 2, 1, 2, 500), bar(DAY + 60, 2, 3, 2, 3, 0)]);
    expect(s.hasVolume).toBe(true);
    expect(s.barAt(0)?.volume).toBe(500);
    expect(s.barAt(1)?.volume).toBe(0);
  });

  it('accepts an empty history and empties the store', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY, 1, 1));
    expect(s.setHistory([])).toMatchObject({ accepted: 0, rejected: 0 });
    expect(s.length).toBe(0);
    expect(s.lastBar()).toBeUndefined();
  });

  it('survives garbage entries without throwing', () => {
    const s = new SeriesStore('1m');
    const r = s.setHistory([null, undefined, 5, 'x', {}, bar(DAY, 1, 2, 1, 2)] as unknown as Bar[]);
    expect(r).toMatchObject({ accepted: 1, rejected: 5 });
    expect(s.length).toBe(1);
  });
});

describe('SeriesStore: history meets live', () => {
  it('keeps the history open and merges live ticks into the in-progress bar', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(DAY, 10, 12, 9, 11, 300)]);
    expect(s.applyTick(tick(DAY + 30, 13, 1))).toMatchObject({ status: 'applied', created: false });
    expect(s.barAt(0)).toEqual({ time: DAY, open: 10, high: 13, low: 9, close: 13, volume: 300 });
    expect(s.columns().flags[0]! & FLAG_LIVE).toBe(FLAG_LIVE);
  });

  it('starts a new bar after the history and leaves the older one alone', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(DAY, 10, 12, 9, 11)]);
    expect(s.applyTick(tick(DAY + 70, 13, 1))).toMatchObject({ status: 'applied', index: 1, created: true });
    expect(s.barAt(0)).toEqual({ time: DAY, open: 10, high: 12, low: 9, close: 11 });
    expect(s.columns().flags[0]! & FLAG_LIVE).toBe(0);
  });

  it('drops a late tick for a closed bar that only history has touched', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(DAY, 10, 12, 9, 11), bar(DAY + 60, 11, 13, 10, 12)]);
    const before = snap(s);
    expect(s.applyTick(tick(DAY + 20, 99, 1))).toEqual({ status: 'sealed' });
    expect(snap(s)).toEqual(before);
  });

  it('still merges late ticks into a closed bar that live ticks already touched', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 10, 10, 1));
    s.applyTick(tick(DAY + 70, 11, 2));
    expect(s.applyTick(tick(DAY + 20, 15, 3))).toMatchObject({ status: 'applied', index: 0 });
    expect(s.barAt(0)).toMatchObject({ high: 15, close: 15 });
  });
});

describe('SeriesStore: mergeBars', () => {
  it('merges history into the newest live bar: history open, high/low union, live close', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 10, 20, 1));
    s.applyTick(tick(DAY + 30, 25, 2));
    const r = s.mergeBars([bar(DAY, 18, 22, 17, 21, 700)], { markRepaired: true });
    expect(r).toMatchObject({ inserted: 0, updated: 1 });
    expect(s.barAt(0)).toEqual({ time: DAY, open: 18, high: 25, low: 17, close: 25, volume: 700 });
    expect(s.columns().flags[0]! & FLAG_REPAIRED).toBe(FLAG_REPAIRED);
    s.applyTick(tick(DAY + 5, 1, 3)); // an earlier tick can no longer replace the history open
    expect(s.barAt(0)).toMatchObject({ open: 18, low: 1 });
  });

  it('lets history win over a closed live bar and returns the bar to history ownership', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 10, 20, 1));
    s.applyTick(tick(DAY + 70, 30, 2)); // bar 0 is closed now
    s.mergeBars([bar(DAY, 19, 24, 18, 23)], { markRepaired: true });
    expect(s.barAt(0)).toEqual({ time: DAY, open: 19, high: 24, low: 18, close: 23 });
    const flags = s.columns().flags[0]!;
    expect(flags & FLAG_REPAIRED).toBe(FLAG_REPAIRED);
    expect(flags & FLAG_LIVE).toBe(0);
    expect(s.applyTick(tick(DAY + 20, 99, 3))).toEqual({ status: 'sealed' });
  });

  it('fills a gap with repaired bars and clears the gap flag', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(DAY, 1, 2, 1, 2), bar(DAY + 180, 3, 4, 3, 4)]);
    expect(gapAt(s, 1)).toBe(true);
    const r = s.mergeBars([bar(DAY + 60, 2, 3, 2, 3), bar(DAY + 120, 3, 3, 2, 3)], { markRepaired: true });
    expect(r).toMatchObject({ accepted: 2, inserted: 2, updated: 0, insertedBeforeFirst: 0 });
    const flags = Array.from(s.columns().flags);
    expect(flags.map((f) => f & FLAG_GAP_BEFORE)).toEqual([0, 0, 0, 0]);
    expect(flags.map((f) => (f & FLAG_REPAIRED) !== 0)).toEqual([false, true, true, false]);
  });

  it('flags a stored history bar that the new history changes', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(DAY, 1, 2, 1, 2)]);
    const r = s.mergeBars([bar(DAY, 1, 3, 1, 3)], { markRepaired: true });
    expect(r).toMatchObject({ updated: 1, unchanged: 0 });
    expect(s.barAt(0)).toEqual({ time: DAY, open: 1, high: 3, low: 1, close: 3 });
    expect(s.columns().flags[0]! & FLAG_REPAIRED).toBe(FLAG_REPAIRED);
  });

  it('changes and flags nothing when identical history is merged again', () => {
    const s = new SeriesStore('1m');
    const history = [bar(DAY, 1, 2, 1, 2, 5), bar(DAY + 60, 2, 3, 2, 3, 6)];
    s.setHistory(history);
    const before = snap(s);
    const r = s.mergeBars(history, { markRepaired: true });
    expect(r).toMatchObject({ inserted: 0, updated: 0, unchanged: 2 });
    expect(snap(s)).toEqual(before);
  });

  it('prepends older history without repaired flags and reports how many bars went first', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(DAY + 600, 5, 6, 5, 6), bar(DAY + 660, 6, 7, 6, 7)]);
    const r = s.mergeBars([bar(DAY, 1, 2, 1, 2), bar(DAY + 60, 2, 3, 2, 3)]);
    expect(r).toMatchObject({ inserted: 2, insertedBeforeFirst: 2 });
    expect(Array.from(s.columns().flags).map((f) => f & FLAG_REPAIRED)).toEqual([0, 0, 0, 0]);
    expect([0, 1, 2, 3].map((i) => gapAt(s, i))).toEqual([false, false, true, false]);
  });

  it('merges an overlapping prepended chunk without duplicating bars', () => {
    const s = new SeriesStore('1m');
    const all = Array.from({ length: 10 }, (_, i) => bar(DAY + i * 60, 10 + i, 20 + i, 5 + i, 12 + i));
    s.setHistory(all.slice(5));
    const r = s.mergeBars(all.slice(0, 7));
    expect(r).toMatchObject({ accepted: 7, inserted: 5, unchanged: 2, insertedBeforeFirst: 5 });
    const reference = new SeriesStore('1m');
    reference.setHistory(all);
    expect(snap(s)).toEqual(snap(reference));
  });

  it('rejects invalid bars in a merge and keeps the rest', () => {
    const s = new SeriesStore('1m');
    const r = s.mergeBars([bar(DAY, 1, 2, 1, 2), bar(DAY + 60, 3, 1, 2, 3)]);
    expect(r).toMatchObject({ accepted: 1, rejected: 1 });
    expect(s.length).toBe(1);
  });
});

describe('SeriesStore: capacity', () => {
  it('drops the oldest bars once capacity is exceeded and reports how many', () => {
    const s = new SeriesStore('1m', { capacity: 100 });
    let dropped = 0;
    for (let i = 0; i < 130; i++) {
      const r = s.applyTick(tick(DAY + i * 60, 100 + i, i + 1));
      if (r.status === 'applied') dropped += r.dropped;
    }
    expect(s.length).toBeLessThanOrEqual(100);
    expect(s.length + dropped).toBe(130);
    expect(s.lastBar()?.time).toBe(DAY + 129 * 60);
    expect(gapAt(s, 0)).toBe(false);
    const time = s.columns().time;
    for (let i = 1; i < s.length; i++) expect(time[i]! - time[i - 1]!).toBe(60);
  });

  it('trims the oldest bars when a history load exceeds capacity', () => {
    const s = new SeriesStore('1m', { capacity: 10 });
    const bars = Array.from({ length: 25 }, (_, i) => bar(DAY + i * 60, 1, 2, 1, 2));
    const r = s.setHistory(bars);
    expect(s.length).toBeLessThanOrEqual(10);
    expect(r.dropped).toBe(25 - s.length);
    expect(s.lastBar()?.time).toBe(DAY + 24 * 60);
  });
});

describe('SeriesStore: lookups', () => {
  const build = () => {
    const s = new SeriesStore('1m');
    s.setHistory([0, 1, 2, 5].map((m) => bar(DAY + m * 60, 10 + m, 20 + m, 5 + m, 12 + m)));
    return s;
  };

  it('indexAtOrBefore finds the last bar not after a time', () => {
    const s = build();
    expect(s.indexAtOrBefore(DAY - 1)).toBe(-1);
    expect(s.indexAtOrBefore(DAY)).toBe(0);
    expect(s.indexAtOrBefore(DAY + 59)).toBe(0);
    expect(s.indexAtOrBefore(DAY + 60)).toBe(1);
    expect(s.indexAtOrBefore(DAY + 179)).toBe(2);
    expect(s.indexAtOrBefore(DAY + 299)).toBe(2);
    expect(s.indexAtOrBefore(DAY + 300)).toBe(3);
    expect(s.indexAtOrBefore(DAY + 99_999)).toBe(3);
  });

  it('indexOfTime is exact and returns -1 for a missing bucket', () => {
    const s = build();
    expect(s.indexOfTime(DAY + 120)).toBe(2);
    expect(s.indexOfTime(DAY + 180)).toBe(-1);
  });

  it('priceRange spans the inclusive index range and clamps out-of-range bounds', () => {
    const s = build();
    expect(s.priceRange(0, 3)).toEqual({ min: 5, max: 25 });
    expect(s.priceRange(1, 2)).toEqual({ min: 6, max: 22 });
    expect(s.priceRange(-5, 99)).toEqual({ min: 5, max: 25 });
    expect(s.priceRange(3, 1)).toBeNull();
  });

  it('flagsAt reads one bar\'s flags and is 0 out of range', () => {
    const s = new SeriesStore('1m');
    s.setHistory([bar(DAY, 1, 2, 1, 2), bar(DAY + 180, 1, 2, 1, 2)]);
    expect(s.flagsAt(0)).toBe(0);
    expect(s.flagsAt(1)).toBe(FLAG_GAP_BEFORE);
    expect(s.flagsAt(2)).toBe(0);
    expect(s.flagsAt(-1)).toBe(0);
  });

  it('timeAt and barAt are safe out of range', () => {
    const s = build();
    expect(Number.isNaN(s.timeAt(-1))).toBe(true);
    expect(Number.isNaN(s.timeAt(4))).toBe(true);
    expect(s.barAt(-1)).toBeUndefined();
    expect(s.barAt(4)).toBeUndefined();
    expect(s.lastBar()?.time).toBe(DAY + 300);
  });

  it('columns() is a fresh view of exactly `length` rows after every change', () => {
    const s = build();
    expect(s.columns().time.length).toBe(4);
    s.applyTick(tick(DAY + 600, 50, 1));
    const c = s.columns();
    expect(c.length).toBe(5);
    expect(c.time.length).toBe(5);
    expect(c.flags.length).toBe(5);
    expect(c.close[4]).toBe(50);
  });
});

describe('SeriesStore: proxy restart', () => {
  it('resetOrdering forgets seq values and keeps opens, so a restarted seq cannot reorder a bar', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 10, 50, 500)); // old run, high seq
    s.resetOrdering(); // the new run counts from 1 again
    expect(s.applyTick(tick(DAY + 10, 60, 1)).status).toBe('applied');
    expect(s.barAt(0)).toMatchObject({ open: 50, close: 60, high: 60 });
  });
});

describe('SeriesStore: late ticks repair closed bars', () => {
  const repaired = (s: SeriesStore, i: number) => (s.flagsAt(i) & FLAG_REPAIRED) !== 0;

  it('flags a closed bar that a late tick changed', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 10, 100, 1));
    s.applyTick(tick(DAY + 70, 110, 2)); // bar 0 is closed now
    s.applyTick(tick(DAY + 30, 150, 3)); // late: new high and new close
    expect(repaired(s, 0)).toBe(true);
    expect(repaired(s, 1)).toBe(false);
  });

  it('does not flag a late tick that changes nothing', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 10, 100, 1));
    s.applyTick(tick(DAY + 50, 120, 2));
    s.applyTick(tick(DAY + 70, 110, 3));
    s.applyTick(tick(DAY + 30, 110, 4)); // between the first and last tick, inside the range
    expect(repaired(s, 0)).toBe(false);
  });

  it('does not flag ordinary updates of the newest bar, even out of order', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY + 50, 100, 1));
    s.applyTick(tick(DAY + 10, 90, 2));
    expect(repaired(s, 0)).toBe(false);
  });

  it('flags a bar created in the middle by a late tick, but not an appended one', () => {
    const s = new SeriesStore('1m');
    s.applyTick(tick(DAY, 1, 1));
    s.applyTick(tick(DAY + 180, 3, 2));
    expect(repaired(s, 1)).toBe(false);
    s.applyTick(tick(DAY + 60, 2, 3));
    expect(repaired(s, 1)).toBe(true);
    expect(repaired(s, 2)).toBe(false);
  });
});
