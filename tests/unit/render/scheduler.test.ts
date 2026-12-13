import { describe, expect, it } from 'vitest';
import { LAYER_BACKGROUND, LAYER_MAIN, LAYER_OVERLAY } from '../../../src/core/layers';
import { createScheduler } from '../../../src/render/scheduler';

/** A fake animation-frame queue: callbacks wait until `flush()`. */
function fakeFrames() {
  let nextId = 1;
  const queue = new Map<number, (t: number) => void>();
  const drawn: number[] = [];
  const cancelled: number[] = [];
  let requests = 0;
  const scheduler = createScheduler({
    requestFrame: (cb) => {
      requests++;
      queue.set(nextId, cb);
      return nextId++;
    },
    cancelFrame: (id) => {
      cancelled.push(id);
      queue.delete(id);
    },
    draw: (layers) => {
      drawn.push(layers);
    },
  });
  const flush = (): void => {
    const callbacks = [...queue.values()];
    queue.clear();
    for (const cb of callbacks) cb(16);
  };
  return { scheduler, drawn, cancelled, flush, queue, requests: () => requests };
}

describe('createScheduler', () => {
  it('coalesces many invalidations into one frame and one draw', () => {
    const f = fakeFrames();
    for (let i = 0; i < 50; i++) f.scheduler.invalidate(LAYER_OVERLAY);
    expect(f.requests()).toBe(1);
    expect(f.scheduler.pending).toBe(true);
    f.flush();
    expect(f.drawn).toEqual([LAYER_OVERLAY]);
    expect(f.scheduler.pending).toBe(false);
  });

  it('ORs the flags of every call and clears them after the draw', () => {
    const f = fakeFrames();
    f.scheduler.invalidate(LAYER_MAIN);
    f.scheduler.invalidate(LAYER_OVERLAY);
    f.scheduler.invalidate(LAYER_MAIN);
    f.flush();
    expect(f.drawn).toEqual([LAYER_MAIN | LAYER_OVERLAY]);
    f.scheduler.invalidate(LAYER_BACKGROUND);
    f.flush();
    expect(f.drawn).toEqual([LAYER_MAIN | LAYER_OVERLAY, LAYER_BACKGROUND]);
  });

  it('has at most one frame requested at a time, and asks again after it ran', () => {
    const f = fakeFrames();
    f.scheduler.invalidate(LAYER_MAIN);
    f.scheduler.invalidate(LAYER_MAIN);
    expect(f.queue.size).toBe(1);
    f.flush();
    f.scheduler.invalidate(LAYER_MAIN);
    expect(f.requests()).toBe(2);
    expect(f.queue.size).toBe(1);
  });

  it('schedules a new frame for an invalidation made while drawing', () => {
    let scheduler!: ReturnType<typeof createScheduler>;
    const drawn: number[] = [];
    const queue: Array<(t: number) => void> = [];
    scheduler = createScheduler({
      requestFrame: (cb) => queue.push(cb),
      cancelFrame: () => undefined,
      draw: (layers) => {
        drawn.push(layers);
        if (drawn.length === 1) scheduler.invalidate(LAYER_OVERLAY);
      },
    });
    scheduler.invalidate(LAYER_MAIN);
    queue.shift()!(0);
    expect(scheduler.pending).toBe(true);
    queue.shift()!(0);
    expect(drawn).toEqual([LAYER_MAIN, LAYER_OVERLAY]);
  });

  it('ignores an empty mask', () => {
    const f = fakeFrames();
    f.scheduler.invalidate(0);
    expect(f.requests()).toBe(0);
    expect(f.scheduler.pending).toBe(false);
  });

  it('destroy cancels the pending frame and makes invalidate a no-op; twice is safe', () => {
    const f = fakeFrames();
    f.scheduler.invalidate(LAYER_MAIN);
    f.scheduler.destroy();
    expect(f.cancelled).toEqual([1]);
    expect(f.scheduler.pending).toBe(false);
    f.scheduler.invalidate(LAYER_MAIN);
    expect(f.requests()).toBe(1);
    expect(() => f.scheduler.destroy()).not.toThrow();
    expect(f.cancelled).toEqual([1]);
    f.flush();
    expect(f.drawn).toEqual([]);
  });

  it('destroy with nothing pending cancels nothing', () => {
    const f = fakeFrames();
    f.scheduler.destroy();
    expect(f.cancelled).toEqual([]);
  });
});
