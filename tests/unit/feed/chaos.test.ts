import { describe, expect, it } from 'vitest';
import { ChaosInjector } from '../../../src/feed/chaos';
import type { ChaosMode } from '../../../src/feed/chaos';
import type { Tick } from '../../../src/core/types';

class FakeTimers {
  now = 0;
  private next = 1;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();
  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };
  clearTimeout = (id: unknown): void => {
    this.timers.delete(id as number);
  };
  get pending(): number {
    return this.timers.size;
  }
  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let due: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) if (entry[1].at <= target && (due === undefined || entry[1].at < due[1].at)) due = entry;
      if (due === undefined) break;
      this.timers.delete(due[0]);
      this.now = Math.max(this.now, due[1].at);
      due[1].fn();
    }
    this.now = target;
  }
}

const tick = (seq: number): Tick => ({ symbol: 'BTC/USD', time: 1_700_000_000_000 + seq * 1000, price: 100 + seq, seq, rt: 1_700_000_000_000 + seq * 1000 });

function setup(options: { gapMs?: number; slowMs?: number; reorderFlushMs?: number } = {}) {
  const timers = new FakeTimers();
  const out: number[] = [];
  const modes: ChaosMode[] = [];
  const injector = new ChaosInjector({
    deliver: (t) => out.push(t.seq ?? -1),
    timers: { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout },
    onModeChange: (m) => modes.push(m),
    ...options,
  });
  return { injector, timers, out, modes };
}

describe('ChaosInjector', () => {
  it('passes ticks straight through when off', () => {
    const { injector, out } = setup();
    expect(injector.mode).toBe('off');
    injector.push(tick(1));
    injector.push(tick(2));
    expect(out).toEqual([1, 2]);
    expect(injector.stats()).toEqual({ duplicated: 0, reordered: 0, dropped: 0, delayed: 0 });
  });

  it('duplicates every tick and replays the previous one late', () => {
    const { injector, out } = setup();
    injector.setMode('duplicates');
    injector.push(tick(1));
    injector.push(tick(2));
    expect(out).toEqual([1, 1, 2, 2, 1]);
    expect(injector.stats().duplicated).toBe(3);
  });

  it('swaps adjacent ticks in reorder mode', () => {
    const { injector, out } = setup();
    injector.setMode('reorder');
    injector.push(tick(1));
    expect(out).toEqual([]);
    injector.push(tick(2));
    expect(out).toEqual([2, 1]);
    injector.push(tick(3));
    injector.push(tick(4));
    expect(out).toEqual([2, 1, 4, 3]);
    expect(injector.stats().reordered).toBe(2);
  });

  it('flushes a held tick after the timeout so the last tick is never stuck', () => {
    const { injector, timers, out } = setup({ reorderFlushMs: 1500 });
    injector.setMode('reorder');
    injector.push(tick(1));
    timers.advance(1499);
    expect(out).toEqual([]);
    timers.advance(1);
    expect(out).toEqual([1]);
    expect(timers.pending).toBe(0);
  });

  it('flushes a held tick when the mode changes', () => {
    const { injector, out } = setup();
    injector.setMode('reorder');
    injector.push(tick(1));
    injector.setMode('off');
    expect(out).toEqual([1]);
    injector.push(tick(2));
    expect(out).toEqual([1, 2]);
  });

  it('drops ticks during a gap and ends it by itself', () => {
    const { injector, timers, out, modes } = setup({ gapMs: 150_000 });
    injector.setMode('gap');
    injector.push(tick(1));
    timers.advance(149_999);
    injector.push(tick(2));
    expect(out).toEqual([]);
    expect(injector.stats().dropped).toBe(2);
    timers.advance(1);
    expect(injector.mode).toBe('off');
    expect(modes).toEqual(['off']);
    injector.push(tick(3));
    expect(out).toEqual([3]);
  });

  it('cancels the gap timer when the mode is changed manually', () => {
    const { injector, timers, modes } = setup({ gapMs: 1000 });
    injector.setMode('gap');
    injector.setMode('off');
    expect(timers.pending).toBe(0);
    timers.advance(5000);
    expect(modes).toEqual([]);
  });

  it('delays ticks in slow mode and keeps their order', () => {
    const { injector, timers, out } = setup({ slowMs: 3000 });
    injector.setMode('slow');
    injector.push(tick(1));
    timers.advance(1000);
    injector.push(tick(2));
    expect(out).toEqual([]);
    timers.advance(2000);
    expect(out).toEqual([1]);
    timers.advance(1000);
    expect(out).toEqual([1, 2]);
    expect(injector.stats().delayed).toBe(2);
  });

  it('delivers delayed ticks immediately, in order, when slow mode ends', () => {
    const { injector, timers, out } = setup();
    injector.setMode('slow');
    injector.push(tick(1));
    injector.push(tick(2));
    injector.setMode('off');
    expect(out).toEqual([1, 2]);
    expect(timers.pending).toBe(0);
  });

  it('ignores setting the mode it is already in', () => {
    const { injector, timers } = setup({ gapMs: 1000 });
    injector.setMode('gap');
    timers.advance(600);
    injector.setMode('gap');
    timers.advance(400);
    expect(injector.mode).toBe('off');
  });

  it('dispose clears every timer and delivers nothing afterwards', () => {
    const { injector, timers, out } = setup();
    injector.setMode('slow');
    injector.push(tick(1));
    injector.setMode('reorder');
    injector.push(tick(2));
    injector.setMode('gap');
    const delivered = out.length;
    injector.dispose();
    expect(timers.pending).toBe(0);
    timers.advance(1_000_000);
    injector.push(tick(3));
    injector.setMode('duplicates');
    injector.push(tick(4));
    expect(out.length).toBe(delivered);
    injector.dispose();
  });

  it('dispose with delayed ticks still pending clears their timers and never delivers them', () => {
    const { injector, timers, out } = setup();
    injector.setMode('slow');
    injector.push(tick(1));
    injector.push(tick(2));
    expect(timers.pending).toBe(2);
    injector.dispose();
    expect(timers.pending).toBe(0);
    timers.advance(60_000);
    expect(out).toEqual([]);
  });
});
