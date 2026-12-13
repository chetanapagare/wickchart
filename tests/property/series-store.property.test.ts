import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SeriesStore } from '../../src/core/data/series-store';
import type { Bar, Tick } from '../../src/core/types';

const DAY = 1_700_006_400; // 2023-11-15T00:00:00Z
const INTERVAL = 60;

/** Ticks inside a 15-minute window, unique seq, half of them with the source's minute-rounded time. */
const ticksArb = fc
  .array(
    fc.record({
      offset: fc.integer({ min: 0, max: 900 }),
      ms: fc.integer({ min: 0, max: 999 }),
      cents: fc.integer({ min: 1, max: 100_000 }),
      rounded: fc.boolean(),
    }),
    { minLength: 1, maxLength: 40 },
  )
  .map((specs): Tick[] =>
    specs.map((s, i) => ({
      symbol: 'X',
      time: s.rounded ? (DAY + 60 * Math.floor(s.offset / 60)) * 1000 : (DAY + s.offset) * 1000 + s.ms,
      price: s.cents / 100,
      seq: i + 1,
    })),
  );

/** Independent model: group by bucket, sort by (time, seq), take first/last/max/min. */
function reference(ticks: Tick[]) {
  const buckets = new Map<number, Tick[]>();
  for (const t of ticks) {
    const key = Math.floor(Math.floor(t.time / 1000) / INTERVAL) * INTERVAL;
    const list = buckets.get(key) ?? [];
    list.push(t);
    buckets.set(key, list);
  }
  return [...buckets.keys()]
    .sort((a, b) => a - b)
    .map((time) => {
      const ordered = buckets.get(time)!.slice().sort((a, b) => a.time - b.time || a.seq! - b.seq!);
      const prices = ordered.map((t) => t.price);
      return {
        time,
        open: prices[0]!,
        high: Math.max(...prices),
        low: Math.min(...prices),
        close: prices[prices.length - 1]!,
      };
    });
}

function ohlc(store: SeriesStore) {
  const c = store.columns();
  return Array.from(c.time, (time, i) => ({
    time,
    open: c.open[i]!,
    high: c.high[i]!,
    low: c.low[i]!,
    close: c.close[i]!,
  }));
}

function full(store: SeriesStore) {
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

describe('SeriesStore properties: ticks', () => {
  it('arrival order and replays never change the result (merge is order-independent and idempotent)', () => {
    fc.assert(
      fc.property(
        ticksArb.chain((ticks) =>
          fc.tuple(
            fc.shuffledSubarray(ticks, { minLength: ticks.length, maxLength: ticks.length }),
            fc.shuffledSubarray(ticks),
          ),
        ),
        ([arrival, replays]) => {
          const store = new SeriesStore('1m');
          const sequence = [...arrival, ...replays];
          let applied = 0;
          for (const t of sequence) if (store.applyTick(t).status === 'applied') applied++;
          expect(ohlc(store)).toEqual(reference(arrival));
          expect(applied).toBe(arrival.length);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('keeps every bar sorted, unique and internally consistent', () => {
    fc.assert(
      fc.property(ticksArb, (ticks) => {
        const store = new SeriesStore('1m');
        for (const t of ticks) store.applyTick(t);
        const c = store.columns();
        for (let i = 0; i < c.length; i++) {
          if (i > 0) expect(c.time[i]!).toBeGreaterThan(c.time[i - 1]!);
          expect(c.time[i]! % INTERVAL).toBe(0);
          expect(c.high[i]!).toBeGreaterThanOrEqual(Math.max(c.open[i]!, c.close[i]!, c.low[i]!));
          expect(c.low[i]!).toBeLessThanOrEqual(Math.min(c.open[i]!, c.close[i]!, c.high[i]!));
        }
      }),
      { numRuns: 200 },
    );
  });

  it('flags a gap exactly where consecutive bars are more than one interval apart', () => {
    fc.assert(
      fc.property(ticksArb, (ticks) => {
        const store = new SeriesStore('1m');
        for (const t of ticks) store.applyTick(t);
        const c = store.columns();
        for (let i = 0; i < c.length; i++) {
          const expected = i > 0 && c.time[i]! - c.time[i - 1]! > INTERVAL;
          expect((c.flags[i]! & 1) !== 0).toBe(expected);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('never throws on arbitrary input, and a rejected tick leaves the store unchanged', () => {
    fc.assert(
      fc.property(fc.anything(), (junk) => {
        const store = new SeriesStore('1m');
        store.applyTick({ symbol: 'X', time: DAY * 1000, price: 5, seq: 1 });
        const before = full(store);
        const result = store.applyTick(junk as Tick);
        if (result.status === 'rejected') expect(full(store)).toEqual(before);
      }),
      { numRuns: 300 },
    );
  });
});

describe('SeriesStore properties: history', () => {
  const barFor = (minute: number): Bar => ({
    time: DAY + minute * INTERVAL,
    open: 100 + minute,
    high: 110 + minute,
    low: 95 + minute,
    close: 105 + minute,
    volume: minute,
  });

  const chunksArb = fc
    .uniqueArray(fc.integer({ min: 0, max: 200 }), { minLength: 1, maxLength: 40 })
    .chain((minutes) => {
      const sorted = [...minutes].sort((a, b) => a - b);
      return fc.tuple(
        fc.constant(sorted),
        fc.array(fc.integer({ min: 1, max: 6 }), { minLength: 1, maxLength: 12 }),
        fc.integer({ min: 0, max: 2 }),
      );
    })
    .chain(([sorted, sizes, overlap]) => {
      const chunks: number[][] = [];
      let at = 0;
      for (let k = 0; at < sorted.length; k++) {
        const size = sizes[k % sizes.length]!;
        chunks.push(sorted.slice(Math.max(0, at - overlap), at + size));
        at += size;
      }
      return fc.tuple(fc.constant(sorted), fc.shuffledSubarray(chunks, { minLength: chunks.length, maxLength: chunks.length }));
    });

  it('merging history chunks in any order equals loading it all at once', () => {
    fc.assert(
      fc.property(chunksArb, ([sorted, chunks]) => {
        const whole = new SeriesStore('1m');
        whole.setHistory(sorted.map(barFor));
        const merged = new SeriesStore('1m');
        for (const chunk of chunks) merged.mergeBars(chunk.map(barFor));
        expect(full(merged)).toEqual(full(whole));
      }),
      { numRuns: 200 },
    );
  });

  it('loading the same history twice is a no-op', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 200 }), { minLength: 1, maxLength: 40 }), (minutes) => {
        const store = new SeriesStore('1m');
        store.setHistory(minutes.map(barFor));
        const once = full(store);
        store.setHistory(minutes.map(barFor));
        expect(full(store)).toEqual(once);
        const result = store.mergeBars(minutes.map(barFor), { markRepaired: true });
        expect(result.updated).toBe(0);
        expect(full(store)).toEqual(once);
      }),
      { numRuns: 100 },
    );
  });
});
