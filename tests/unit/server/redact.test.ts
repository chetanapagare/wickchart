import { describe, expect, it } from 'vitest';
import { redactingLogger } from '../../../server/util/logger';
import { redactError, redactKey } from '../../../server/util/redact';

const KEY = 'cd'.repeat(16); // fake, built at runtime

describe('redactKey', () => {
  it('replaces apikey=... in URLs, whatever the key looks like', () => {
    expect(redactKey('GET https://x/y?symbol=A&apikey=whatever123&z=1')).toBe('GET https://x/y?symbol=A&apikey=***&z=1');
    expect(redactKey('wss://h/p?APIKEY=abc')).toBe('wss://h/p?apikey=***');
  });

  it('replaces the exact key even without the apikey= prefix', () => {
    expect(redactKey(`oops ${KEY} and ${KEY}`, KEY)).toBe('oops *** and ***');
  });

  it('leaves clean text alone', () => {
    expect(redactKey('nothing to see', KEY)).toBe('nothing to see');
  });
});

describe('redactError', () => {
  it('returns only a redacted message, never a stack', () => {
    const err = new Error(`connect failed for apikey=${KEY}`);
    const text = redactError(err, KEY);
    expect(text).toBe('connect failed for apikey=***');
    expect(text).not.toContain('at ');
  });

  it('copes with non-Error values', () => {
    expect(redactError('plain', KEY)).toBe('plain');
    expect(redactError(undefined, KEY)).toBe('unknown error');
  });
});

describe('redactingLogger', () => {
  const lines: string[] = [];
  const inner = {
    debug: () => undefined,
    info: (m: string, meta?: Record<string, unknown>) => lines.push(`${m} ${JSON.stringify(meta ?? {})}`),
    warn: () => undefined,
    error: () => undefined,
  };

  it('scrubs the key from the message and from every nested field', () => {
    const log = redactingLogger(inner, KEY);
    log.info(`url wss://x?apikey=${KEY}`, { a: `k=${KEY}`, nested: { url: `https://x?apikey=${KEY}&y=1` } });
    expect(lines.join('\n')).not.toContain(KEY);
    expect(lines[0]).toContain('apikey=***');
  });

  it('never throws, even for fields that cannot be serialised', () => {
    const log = redactingLogger(inner, KEY);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => log.info('boom', circular)).not.toThrow();
    expect(() => log.info('big', { n: 10n })).not.toThrow();
  });
});
