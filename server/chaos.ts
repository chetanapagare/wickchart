import type { ChaosMode, TickMessage } from './protocol';
import type { Clock, TimerHandle } from './util/clock';

export interface ChaosOptions {
  /** Sends one tick to this client's socket. */
  deliver: (message: TickMessage, json?: string) => void;
  clock: Clock;
  /** Closes this client's socket (the client should reconnect and resync). */
  disconnect: () => void;
  gapMs?: number;
  slowMs?: number;
}

interface Held {
  message: TickMessage;
  json: string | undefined;
}

/**
 * Per-client fault injection for the demo. It only changes what ONE client's outgoing tick stream looks like;
 * the hub, the other clients and the data itself are untouched.
 */
export class ChaosFilter {
  private mode: ChaosMode = 'off';
  private gapUntil = 0;
  private held: Held | undefined;
  private readonly timers = new Set<TimerHandle>();
  private readonly gapMs: number;
  private readonly slowMs: number;

  constructor(private readonly options: ChaosOptions) {
    this.gapMs = options.gapMs ?? 90_000;
    this.slowMs = options.slowMs ?? 3000;
  }

  setMode(mode: ChaosMode): void {
    this.releaseHeld(); // never leave a tick stuck in the reorder slot
    if (mode === 'disconnect') {
      this.mode = 'off'; // one-shot
      this.options.disconnect();
      return;
    }
    if (mode === 'gaps') this.gapUntil = this.options.clock.now() + this.gapMs;
    this.mode = mode;
  }

  tick(message: TickMessage, json?: string): void {
    const { deliver, clock } = this.options;
    switch (this.mode) {
      case 'duplicates':
        deliver(message, json);
        deliver(message, json);
        return;
      case 'reorder':
        if (this.held) {
          const first = this.held;
          this.held = undefined;
          deliver(message, json); // the later tick overtakes the earlier one
          deliver(first.message, first.json);
        } else {
          this.held = { message, json };
        }
        return;
      case 'gaps':
        if (clock.now() < this.gapUntil) return; // dropped
        this.mode = 'off';
        deliver(message, json);
        return;
      case 'slow': {
        const handle = clock.setTimeout(() => {
          this.timers.delete(handle);
          deliver(message, json);
        }, this.slowMs);
        this.timers.add(handle);
        return;
      }
      default:
        deliver(message, json);
    }
  }

  dispose(): void {
    for (const handle of this.timers) this.options.clock.clearTimeout(handle);
    this.timers.clear();
    this.held = undefined;
  }

  private releaseHeld(): void {
    const held = this.held;
    this.held = undefined;
    if (held) this.options.deliver(held.message, held.json);
  }
}
