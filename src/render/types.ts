// Shapes shared by the renderer and the platform that drives it.

import type { SeriesStore } from '../core/data/series-store';
import type { ChartState } from '../core/state/chart-state';
import type { Timeframe } from '../core/types';

export type ConnectionStatus = 'live' | 'reconnecting' | 'stale' | 'down' | 'simulated' | 'idle';

/** A stretch of time in which the feed was lost (`reconnect`) or silent (`stale`). Epoch seconds. */
export interface IntegrityBand {
  fromTime: number;
  toTime: number;
  kind: 'reconnect' | 'stale';
}

/** Everything one frame needs. The renderer reads it and keeps nothing between frames. */
export interface FrameInput {
  state: ChartState;
  series: SeriesStore;
  timeframe: Timeframe;
  /** The clock, supplied by the platform. Drives the countdown. */
  nowMs: number;
  connection: ConnectionStatus;
  bands: ReadonlyArray<IntegrityBand>;
  showIntegrityLegend: boolean;
}
