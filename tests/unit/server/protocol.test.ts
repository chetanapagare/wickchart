import { describe, expect, it } from 'vitest';
import { MAX_MESSAGE_BYTES, parseClientMessage } from '../../../server/protocol';

const ok = (value: unknown) => parseClientMessage(JSON.stringify(value));

describe('parseClientMessage: valid messages', () => {
  it('accepts every documented client message', () => {
    expect(ok({ type: 'subscribe', symbols: ['BTC/USD', 'ETH/USD'] })).toEqual({ ok: true, message: { type: 'subscribe', symbols: ['BTC/USD', 'ETH/USD'] } });
    expect(ok({ type: 'unsubscribe', symbols: ['BTC/USD'] }).ok).toBe(true);
    expect(ok({ type: 'resync', symbol: 'BTC/USD', sid: 'abc123', sinceSeq: 0 }).ok).toBe(true);
    expect(ok({ type: 'ping', t0: 1234.5 }).ok).toBe(true);
    expect(ok({ type: 'chaos', mode: 'duplicates' }).ok).toBe(true);
  });
});

describe('parseClientMessage: rejections', () => {
  const invalid: Array<[string, unknown]> = [
    ['unknown type', { type: 'explode' }],
    ['missing type', { symbols: ['A'] }],
    ['type is not a string', { type: 5 }],
    ['not an object (array)', ['subscribe']],
    ['not an object (null)', null],
    ['not an object (string)', 'hi'],
    ['subscribe without symbols', { type: 'subscribe' }],
    ['subscribe with empty list', { type: 'subscribe', symbols: [] }],
    ['subscribe with a huge list', { type: 'subscribe', symbols: Array.from({ length: 51 }, (_, i) => `S${i}`) }],
    ['subscribe with non-string symbols', { type: 'subscribe', symbols: [1, 2] }],
    ['subscribe with an empty symbol', { type: 'subscribe', symbols: [''] }],
    ['subscribe with a very long symbol', { type: 'subscribe', symbols: ['A'.repeat(33)] }],
    ['subscribe with an extra field', { type: 'subscribe', symbols: ['A'], extra: 1 }],
    ['unsubscribe with symbols as a string', { type: 'unsubscribe', symbols: 'A' }],
    ['resync without sid', { type: 'resync', symbol: 'A', sinceSeq: 1 }],
    ['resync with a negative sinceSeq', { type: 'resync', symbol: 'A', sid: 'x', sinceSeq: -1 }],
    ['resync with a fractional sinceSeq', { type: 'resync', symbol: 'A', sid: 'x', sinceSeq: 1.5 }],
    ['resync with a string sinceSeq', { type: 'resync', symbol: 'A', sid: 'x', sinceSeq: '1' }],
    ['resync with an oversized sid', { type: 'resync', symbol: 'A', sid: 'x'.repeat(65), sinceSeq: 1 }],
    ['resync with an extra field', { type: 'resync', symbol: 'A', sid: 'x', sinceSeq: 1, more: true }],
    ['ping without t0', { type: 'ping' }],
    ['ping with a string t0', { type: 'ping', t0: 'now' }],
    ['ping with an extra field', { type: 'ping', t0: 1, x: 1 }],
    ['chaos with an unknown mode', { type: 'chaos', mode: 'meteor' }],
    ['chaos with an extra field', { type: 'chaos', mode: 'off', minutes: 1 }],
  ];

  it.each(invalid)('rejects: %s', (_name, value) => {
    expect(ok(value)).toEqual({ ok: false, code: 'invalid_message' });
  });

  it('rejects malformed JSON', () => {
    expect(parseClientMessage('{not json')).toEqual({ ok: false, code: 'invalid_json' });
    expect(parseClientMessage('')).toEqual({ ok: false, code: 'invalid_json' });
  });

  it('rejects an oversize message before parsing it', () => {
    const big = JSON.stringify({ type: 'subscribe', symbols: ['A'], pad: 'x'.repeat(MAX_MESSAGE_BYTES) });
    expect(parseClientMessage(big)).toEqual({ ok: false, code: 'too_large' });
  });

  it('measures the limit in bytes, not characters', () => {
    const multibyte = JSON.stringify({ type: 'ping', t0: 1, pad: 'é'.repeat(MAX_MESSAGE_BYTES / 2) });
    expect(multibyte.length).toBeLessThan(MAX_MESSAGE_BYTES);
    expect(parseClientMessage(multibyte)).toEqual({ ok: false, code: 'too_large' });
  });

  it('does not allow __proto__ tricks to slip fields through', () => {
    expect(parseClientMessage('{"type":"ping","t0":1,"__proto__":{"admin":true}}').ok).toBe(false);
  });
});
