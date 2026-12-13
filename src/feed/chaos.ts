import type { Tick } from '../core/types';
import type { TimerApi } from './proxy-client';

/**
 * Demo-only fault injection between the feed and the chart, so edge cases can be shown on demand:
 * duplicates, out-of-order ticks, a missing stretch of data, and a slow link.
 */
export type ChaosMode = 'off' | 'duplicates' | 'reorder' | 'gap' | 'slow';

export interface ChaosStats {
  /** Extra deliveries of a tick the chart has already seen. */
  duplicated: number;
  /** Ticks that arrived after a later one. */
  reordered: number;
  dropped: number;
  delayed: number;
}

export interface ChaosOptions {
  deliver(tick: Tick): void;
  timers: TimerApi;
  /** How long a `gap` lasts before the injector turns itself off. Default 150 s (two missing 1m bars). */
  gapMs?: number;
  slowMs?: number;
  /** A tick held back for reordering is released after this long if no partner arrives. */
  reorderFlushMs?: number;
  /** Called when a timed mode ends on its own. */
  onModeChange?(mode: ChaosMode): void;
}

export class ChaosInjector {
  private readonly options: ChaosOptions;
  private current: ChaosMode = 'off';
  private disposed = false;
  private held: Tick | null = null;
  private heldTimer: unknown = null;
  private previous: Tick | null = null;
  private gapTimer: unknown = null;
  private readonly delayed = new Map<unknown, Tick>();
  private readonly counters: ChaosStats = { duplicated: 0, reordered: 0, dropped: 0, delayed: 0 };

  constructor(options: ChaosOptions) {
    this.options = options;
  }

  get mode(): ChaosMode {
    return this.current;
  }

  stats(): ChaosStats {
    return { ...this.counters };
  }

  setMode(mode: ChaosMode): void {
    if (this.disposed || mode === this.current) return;
    this.flush();
    this.cancelGapTimer();
    this.current = mode;
    this.previous = null;
    if (mode === 'gap') {
      this.gapTimer = this.options.timers.setTimeout(() => {
        this.gapTimer = null;
        this.current = 'off';
        this.options.onModeChange?.('off');
      }, this.options.gapMs ?? 150_000);
    }
  }

  push(tick: Tick): void {
    if (this.disposed) return;
    switch (this.current) {
      case 'off':
        this.options.deliver(tick);
        break;
      case 'duplicates':
        this.options.deliver(tick);
        this.options.deliver(tick);
        this.counters.duplicated++;
        if (this.previous !== null) {
          this.options.deliver(this.previous);
          this.counters.duplicated++;
        }
        this.previous = tick;
        break;
      case 'reorder':
        this.reorder(tick);
        break;
      case 'gap':
        this.counters.dropped++;
        break;
      case 'slow':
        this.delay(tick);
        break;
    }
  }

  /** Clears every timer and delivers nothing afterwards. Safe to call twice. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelHeldTimer();
    this.cancelGapTimer();
    for (const id of this.delayed.keys()) this.options.timers.clearTimeout(id);
    this.delayed.clear();
    this.held = null;
    this.previous = null;
    this.current = 'off';
  }

  // ---------------------------------------------------------------- internals

  private reorder(tick: Tick): void {
    if (this.held === null) {
      this.held = tick;
      this.heldTimer = this.options.timers.setTimeout(() => {
        this.heldTimer = null;
        this.releaseHeld();
      }, this.options.reorderFlushMs ?? 1500);
      return;
    }
    const earlier = this.held;
    this.held = null;
    this.cancelHeldTimer();
    this.options.deliver(tick);
    this.options.deliver(earlier);
    this.counters.reordered++;
  }

  private delay(tick: Tick): void {
    this.counters.delayed++;
    const id = this.options.timers.setTimeout(() => {
      this.delayed.delete(id);
      this.options.deliver(tick);
    }, this.options.slowMs ?? 3000);
    this.delayed.set(id, tick);
  }

  private releaseHeld(): void {
    const tick = this.held;
    this.held = null;
    if (tick !== null) this.options.deliver(tick);
  }

  /** Delivers whatever a mode is still holding, in arrival order, so changing mode loses no ticks. */
  private flush(): void {
    this.cancelHeldTimer();
    this.releaseHeld();
    const pending = [...this.delayed.entries()];
    this.delayed.clear();
    for (const [id, tick] of pending) {
      this.options.timers.clearTimeout(id);
      this.options.deliver(tick);
    }
  }

  private cancelHeldTimer(): void {
    if (this.heldTimer !== null) this.options.timers.clearTimeout(this.heldTimer);
    this.heldTimer = null;
  }

  private cancelGapTimer(): void {
    if (this.gapTimer !== null) this.options.timers.clearTimeout(this.gapTimer);
    this.gapTimer = null;
  }
}
