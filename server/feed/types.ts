import type { Emitter } from '../util/emitter';

export type UpstreamStatus = 'live' | 'reconnecting' | 'down';
/** Where ticks come from: the real Twelve Data stream, or the built-in simulator. */
export type FeedMode = 'live' | 'replay';

/** One price update as the source reports it. timeMs is the SOURCE time (Twelve Data rounds it to the minute). */
export interface FeedTick {
  symbol: string;
  timeMs: number;
  price: number;
}

export interface FeedEvents {
  tick: FeedTick;
  status: UpstreamStatus;
}

/** What the hub needs from a tick source. The hub ref-counts, so subscribe/unsubscribe are called once per symbol. */
export interface FeedSource {
  readonly source: FeedMode;
  start(): void;
  stop(): void;
  subscribe(symbols: readonly string[]): void;
  unsubscribe(symbols: readonly string[]): void;
  on: Emitter<FeedEvents>['on'];
}
