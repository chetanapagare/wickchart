import type { Clock } from '../util/clock';
import { repeat } from '../util/clock';
import { Emitter } from '../util/emitter';
import { gaussian, hashString, mulberry32 } from '../util/random';
import type { FeedEvents, FeedSource } from './types';

/** Start prices used when there is no history to continue from. */
export const DEFAULT_PRICES: Readonly<Record<string, number>> = {
  'BTC/USD': 48_000,
  'ETH/USD': 1_500,
  'EUR/USD': 1.08,
  AAPL: 190,
};
export const FALLBACK_PRICE = 100;

export interface ReplayOptions {
  clock: Clock;
  /** Same seed, same ticks. */
  seed?: number;
  intervalMs?: number;
  /** Per-tick volatility of the log price. */
  volatility?: number;
  /** Last known price for a symbol (the history cache), so the simulation continues from the chart. */
  priceHint?: (symbol: string) => number | undefined;
}

interface Walk {
  price: number;
  random: () => number;
}

/**
 * Simulated feed: one random-walk tick per second for every subscribed symbol.
 * Each symbol has its own random stream (seed + hash of the symbol), so a symbol's path does not depend on
 * what else is subscribed. Like the real feed, the tick time is rounded down to the minute.
 */
export class ReplaySource extends Emitter<FeedEvents> implements FeedSource {
  readonly source = 'replay' as const;
  private readonly subscribed = new Set<string>();
  private readonly walks = new Map<string, Walk>();
  private stopRepeat: (() => void) | undefined;
  private readonly seed: number;
  private readonly intervalMs: number;
  private readonly volatility: number;

  constructor(private readonly options: ReplayOptions) {
    super();
    this.seed = options.seed ?? 42;
    this.intervalMs = options.intervalMs ?? 1000;
    this.volatility = options.volatility ?? 0.0002;
  }

  start(): void {
    if (this.stopRepeat) return;
    this.stopRepeat = repeat(this.options.clock, this.intervalMs, () => this.step());
    this.emit('status', 'live');
  }

  stop(): void {
    if (!this.stopRepeat) return;
    this.stopRepeat();
    this.stopRepeat = undefined;
    this.emit('status', 'down');
  }

  subscribe(symbols: readonly string[]): void {
    for (const symbol of symbols) this.subscribed.add(symbol);
  }

  unsubscribe(symbols: readonly string[]): void {
    for (const symbol of symbols) {
      this.subscribed.delete(symbol);
      this.walks.delete(symbol); // bounded memory: a walk only lives while the symbol is subscribed
    }
  }

  private walkFor(symbol: string): Walk {
    let walk = this.walks.get(symbol);
    if (!walk) {
      walk = {
        price: this.options.priceHint?.(symbol) ?? DEFAULT_PRICES[symbol] ?? FALLBACK_PRICE,
        random: mulberry32(this.seed ^ hashString(symbol)),
      };
      this.walks.set(symbol, walk);
    }
    return walk;
  }

  private step(): void {
    const timeMs = Math.floor(this.options.clock.now() / 60_000) * 60_000;
    for (const symbol of this.subscribed) {
      const walk = this.walkFor(symbol);
      walk.price *= Math.exp(this.volatility * gaussian(walk.random));
      this.emit('tick', { symbol, timeMs, price: Number(walk.price.toPrecision(7)) });
    }
  }
}
