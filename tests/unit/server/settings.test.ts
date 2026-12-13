import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../../server/config';
import { loadProxySettings, resolveFeedMode } from '../../../server/settings';

describe('loadProxySettings', () => {
  it('has the documented defaults', () => {
    expect(loadProxySettings({})).toEqual({
      feedMode: undefined,
      maxUpstreamSymbols: 50,
      maxSubscriptionsPerConnection: 20,
      maxConnectionsPerIp: 20,
      unsubscribeGraceMs: 30_000,
      rateLimitPerMin: 120,
      historyCacheMax: 200,
      symbolAllowlist: undefined,
      allowedOrigins: [],
      enableChaos: false,
      trustProxyHops: 0,
      replaySeed: 42,
    });
  });

  it('reads and coerces every variable, treating empty strings as unset', () => {
    const settings = loadProxySettings({
      FEED_MODE: 'replay',
      MAX_UPSTREAM_SYMBOLS: '10',
      MAX_SUBS_PER_CONNECTION: '5',
      MAX_WS_PER_IP: '3',
      UNSUBSCRIBE_GRACE_MS: '1000',
      RATE_LIMIT_PER_MIN: '60',
      HISTORY_CACHE_MAX: '50',
      SYMBOL_ALLOWLIST: 'btc/usd, eth/usd',
      ALLOWED_ORIGINS: 'https://a.example, https://b.example',
      ENABLE_CHAOS: '1',
      TRUST_PROXY_HOPS: '2',
      REPLAY_SEED: '7',
    });
    expect(settings).toMatchObject({
      feedMode: 'replay',
      maxUpstreamSymbols: 10,
      maxSubscriptionsPerConnection: 5,
      maxConnectionsPerIp: 3,
      unsubscribeGraceMs: 1000,
      rateLimitPerMin: 60,
      historyCacheMax: 50,
      symbolAllowlist: new Set(['BTC/USD', 'ETH/USD']),
      allowedOrigins: ['https://a.example', 'https://b.example'],
      enableChaos: true,
      trustProxyHops: 2,
      replaySeed: 7,
    });
    expect(loadProxySettings({ MAX_UPSTREAM_SYMBOLS: '', ENABLE_CHAOS: '' }).maxUpstreamSymbols).toBe(50);
  });

  it('trusts one proxy hop by default only in production (Render sits in front)', () => {
    expect(loadProxySettings({ NODE_ENV: 'production' }).trustProxyHops).toBe(1);
    expect(loadProxySettings({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '0' }).trustProxyHops).toBe(0);
  });

  it('rejects bad values and names the field without echoing the value', () => {
    for (const env of [{ FEED_MODE: 'turbo' }, { MAX_UPSTREAM_SYMBOLS: 'abc' }, { MAX_UPSTREAM_SYMBOLS: '0' }, { ENABLE_CHAOS: 'yes' }]) {
      expect(() => loadProxySettings(env)).toThrow(ConfigError);
    }
    let message = '';
    try {
      loadProxySettings({ FEED_MODE: 'SECRET-VALUE' });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('FEED_MODE');
    expect(message).not.toContain('SECRET-VALUE');
  });
});

describe('resolveFeedMode', () => {
  const settings = (feedMode?: 'live' | 'replay') => ({ ...loadProxySettings({}), feedMode });
  it('uses live only when there is a key and replay was not forced', () => {
    expect(resolveFeedMode(settings(), 'k')).toBe('live');
    expect(resolveFeedMode(settings('live'), 'k')).toBe('live');
    expect(resolveFeedMode(settings('replay'), 'k')).toBe('replay');
  });
  it('falls back to replay without a key, so the server still boots and demos', () => {
    expect(resolveFeedMode(settings(), undefined)).toBe('replay');
    expect(resolveFeedMode(settings('live'), undefined)).toBe('replay');
  });
});
