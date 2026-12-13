import { z } from 'zod';
import { ConfigError } from './config';
import type { FeedMode } from './feed/types';
import { parseSymbolList } from './util/symbols';

// Tunables of the proxy (config.ts keeps the basics: port, log level, the key). Every one has a safe default.
const schema = z.object({
  NODE_ENV: z.string().optional(),
  /** replay = simulated feed and history. Unset: live when a key exists, else replay. */
  FEED_MODE: z.enum(['live', 'replay']).optional(),
  MAX_UPSTREAM_SYMBOLS: z.coerce.number().int().min(1).max(500).default(50),
  MAX_SUBS_PER_CONNECTION: z.coerce.number().int().min(1).max(200).default(20),
  MAX_WS_PER_IP: z.coerce.number().int().min(1).max(1000).default(20),
  UNSUBSCRIBE_GRACE_MS: z.coerce.number().int().min(0).max(600_000).default(30_000),
  RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(100_000).default(120),
  HISTORY_CACHE_MAX: z.coerce.number().int().min(1).max(10_000).default(200),
  SYMBOL_ALLOWLIST: z.string().optional(),
  ALLOWED_ORIGINS: z.string().optional(),
  ENABLE_CHAOS: z.enum(['0', '1']).default('0'),
  /** How many reverse proxies sit in front (Render: 1), so the client IP is read from X-Forwarded-For. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).optional(),
  REPLAY_SEED: z.coerce.number().int().default(42),
});

export interface ProxySettings {
  feedMode: FeedMode | undefined;
  maxUpstreamSymbols: number;
  maxSubscriptionsPerConnection: number;
  maxConnectionsPerIp: number;
  unsubscribeGraceMs: number;
  rateLimitPerMin: number;
  historyCacheMax: number;
  symbolAllowlist: Set<string> | undefined;
  allowedOrigins: string[];
  enableChaos: boolean;
  trustProxyHops: number;
  replaySeed: number;
}

/** Validates the proxy tunables once at startup. The error names fields and rules, never values. */
export function loadProxySettings(env: Record<string, string | undefined> = process.env): ProxySettings {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ''));
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`);
    throw new ConfigError(`Invalid proxy configuration:\n${lines.join('\n')}`);
  }
  const e = result.data;
  return {
    feedMode: e.FEED_MODE,
    maxUpstreamSymbols: e.MAX_UPSTREAM_SYMBOLS,
    maxSubscriptionsPerConnection: e.MAX_SUBS_PER_CONNECTION,
    maxConnectionsPerIp: e.MAX_WS_PER_IP,
    unsubscribeGraceMs: e.UNSUBSCRIBE_GRACE_MS,
    rateLimitPerMin: e.RATE_LIMIT_PER_MIN,
    historyCacheMax: e.HISTORY_CACHE_MAX,
    symbolAllowlist: parseSymbolList(e.SYMBOL_ALLOWLIST),
    allowedOrigins: (e.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin !== ''),
    enableChaos: e.ENABLE_CHAOS === '1',
    trustProxyHops: e.TRUST_PROXY_HOPS ?? (e.NODE_ENV === 'production' ? 1 : 0),
    replaySeed: e.REPLAY_SEED,
  };
}

/** Live needs a key. Without one (or when forced) we simulate, so the server still boots and demos. */
export function resolveFeedMode(settings: ProxySettings, apiKey: string | undefined): FeedMode {
  return settings.feedMode === 'replay' || !apiKey ? 'replay' : 'live';
}
