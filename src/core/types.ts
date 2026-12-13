// Portable core types. No DOM, no Node, no imports: see tests/unit/layer-rules.test.ts.

/** A candle. `time` is the UTC epoch second at the start of its bucket. */
export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Present only when the history source provides it. Live ticks never change it. */
  volume?: number;
}

/** A raw price tick from a feed. Ticks carry no volume. */
export interface Tick {
  symbol: string;
  /**
   * Epoch ms. Selects the bucket only: the source may round it
   * (Twelve Data rounded it to the minute in our probe), so it cannot order ticks.
   */
  time: number;
  price: number;
  /** Proxy-assigned, strictly increasing within one proxy run. Tick identity and in-bucket order. */
  seq?: number;
  /** Proxy receive time, epoch ms. Used to measure proxy-to-paint latency. */
  rt?: number;
}

export type Timeframe = '1m' | '5m' | '15m' | '1h' | '1d';
