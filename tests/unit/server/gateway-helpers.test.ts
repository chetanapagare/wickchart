import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { clientIp, isOriginAllowed } from '../../../server/gateway';

describe('isOriginAllowed', () => {
  it('allows a missing Origin (curl, scripts and other non-browser clients)', () => {
    expect(isOriginAllowed(undefined, 'wick.example', [])).toBe(true);
  });

  it('allows the same host (any scheme or port is part of the host comparison)', () => {
    expect(isOriginAllowed('https://wick.example', 'wick.example', [])).toBe(true);
    expect(isOriginAllowed('http://localhost:8080', 'localhost:8080', [])).toBe(true);
  });

  it('rejects other hosts unless they are on the ALLOWED_ORIGINS list', () => {
    expect(isOriginAllowed('https://evil.example', 'wick.example', [])).toBe(false);
    expect(isOriginAllowed('https://evil.example', 'wick.example', ['https://friend.example'])).toBe(false);
    expect(isOriginAllowed('https://friend.example', 'wick.example', ['https://friend.example'])).toBe(true);
    expect(isOriginAllowed('https://friend.example:443', 'wick.example', ['https://friend.example'])).toBe(true);
  });

  it('rejects the opaque and malformed origins browsers can send', () => {
    for (const origin of ['null', 'not a url', '', 'file://']) expect(isOriginAllowed(origin, 'wick.example', ['null'])).toBe(false);
  });

  it('does not treat a lookalike host as the same host', () => {
    expect(isOriginAllowed('https://wick.example.evil.com', 'wick.example', [])).toBe(false);
  });
});

describe('clientIp', () => {
  const req = (xff: string | undefined, remote = '10.0.0.9'): IncomingMessage =>
    ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: remote } }) as unknown as IncomingMessage;

  it('uses the socket address when no proxy is trusted, ignoring a spoofable header', () => {
    expect(clientIp(req('1.2.3.4'), 0)).toBe('10.0.0.9');
  });

  it('with one trusted hop it takes the LAST forwarded address (the one our proxy appended)', () => {
    expect(clientIp(req('6.6.6.6, 1.2.3.4'), 1)).toBe('1.2.3.4');
    expect(clientIp(req('1.2.3.4'), 1)).toBe('1.2.3.4');
  });

  it('falls back to the socket address when the header is missing or too short', () => {
    expect(clientIp(req(undefined), 1)).toBe('10.0.0.9');
    expect(clientIp(req('1.2.3.4'), 2)).toBe('10.0.0.9');
  });
});
