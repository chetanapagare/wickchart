import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../server/config';

// A fake, well-formed key, built at runtime so no key-shaped literal sits in the source tree.
const KEY = 'ab'.repeat(16);

describe('loadConfig', () => {
  it('applies defaults when nothing is set', () => {
    expect(loadConfig({})).toEqual({ NODE_ENV: 'development', HOST: '0.0.0.0', PORT: 8080, LOG_LEVEL: 'info' });
  });

  it('coerces PORT from a string', () => {
    expect(loadConfig({ PORT: '10000' }).PORT).toBe(10000);
  });

  it('rejects an invalid PORT and names the field', () => {
    for (const port of ['0', '70000', 'abc', '80.5']) {
      expect(() => loadConfig({ PORT: port })).toThrow(ConfigError);
      expect(() => loadConfig({ PORT: port })).toThrow(/PORT/);
    }
  });

  it('treats empty strings as unset (a copied .env.example)', () => {
    const config = loadConfig({ TWELVE_DATA_API_KEY: '', PORT: '' });
    expect(config.TWELVE_DATA_API_KEY).toBeUndefined();
    expect(config.PORT).toBe(8080);
  });

  it('accepts a well-formed key', () => {
    expect(loadConfig({ TWELVE_DATA_API_KEY: KEY }).TWELVE_DATA_API_KEY).toBe(KEY);
  });

  it('rejects a malformed key without ever echoing it', () => {
    const secret = 'not-a-valid-key-SECRET-123';
    let message = '';
    try {
      loadConfig({ TWELVE_DATA_API_KEY: secret });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('TWELVE_DATA_API_KEY');
    expect(message).not.toContain(secret);
  });

  it('rejects an unknown NODE_ENV or LOG_LEVEL', () => {
    expect(() => loadConfig({ NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
    expect(() => loadConfig({ LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('ignores unrelated environment variables', () => {
    expect(loadConfig({ PATH: '/usr/bin', HOME: '/root' })).toEqual({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 8080,
      LOG_LEVEL: 'info',
    });
  });
});
