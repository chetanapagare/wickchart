import type { FeedHealth } from '../core/integrity';
import type { FeedSourceKind, UpstreamStatus } from './protocol';
import type { ConnectionStatus as LinkStatus } from './proxy-client';

/** What the chart's feed badge shows. Same words the renderer draws. */
export type DisplayConnection = 'live' | 'reconnecting' | 'stale' | 'down' | 'simulated' | 'idle';

export interface ConnectionFacts {
  /** Our WebSocket to the proxy. */
  link: LinkStatus;
  /** The proxy's own feed to Twelve Data, when it has said. */
  upstream: UpstreamStatus | null;
  source: FeedSourceKind;
  health: FeedHealth;
}

/** Collapses the layers of "is the data real and fresh?" into the single state the user sees. Worst news wins. */
export function deriveConnection(facts: ConnectionFacts): DisplayConnection {
  if (facts.link === 'closed') return 'down';
  if (facts.link !== 'live') return 'reconnecting';
  if (facts.upstream === 'down') return 'down';
  if (facts.upstream === 'reconnecting') return 'reconnecting';
  if (facts.source === 'replay') return 'simulated';
  if (facts.health === 'stale') return 'stale';
  if (facts.health === 'idle') return 'idle';
  return 'live';
}
