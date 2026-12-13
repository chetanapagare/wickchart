import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HistoryError, normalizeTimeSeries, parseTdDatetime } from '../../../server/history-normalize';

const fixture = JSON.parse(readFileSync(new URL('../../fixtures/time_series_btcusd_1min.json', import.meta.url), 'utf8')) as {
  values: Array<Record<string, string>>;
};

const row = (datetime: string, extra: Record<string, string> = {}) => ({ datetime, open: '10', high: '12', low: '9', close: '11', ...extra });

describe('parseTdDatetime', () => {
  it('parses both documented formats as UTC epoch seconds', () => {
    expect(parseTdDatetime('2026-12-13 09:05:00')).toBe(Date.UTC(2026, 11, 13, 9, 5, 0) / 1000);
    expect(parseTdDatetime('2026-12-13')).toBe(Date.UTC(2026, 11, 13) / 1000);
  });

  it('rejects anything else, including impossible dates', () => {
    for (const bad of ['', 'garbage', '2026-13-01', '2026-02-30', '2026-12-13T09:05:00Z', '2026-12-13 25:00:00', '12/13/2026', '2026-12-13 09:05']) {
      expect(parseTdDatetime(bad)).toBeUndefined();
    }
  });
});

describe('normalizeTimeSeries', () => {
  it('turns the real newest-first fixture into oldest-first columns with matching lengths', () => {
    const cols = normalizeTimeSeries({ status: 'ok', values: fixture.values }, 500);
    expect(cols.t).toHaveLength(200);
    expect([cols.o, cols.h, cols.l, cols.c].every((a) => a.length === 200)).toBe(true);
    expect(cols.t[0]).toBe(parseTdDatetime(fixture.values.at(-1)!.datetime));
    expect(cols.t.at(-1)).toBe(parseTdDatetime(fixture.values[0]!.datetime));
    expect(cols.t.every((t, i) => i === 0 || t - cols.t[i - 1]! === 60)).toBe(true);
    expect(cols.o[0]).toBe(Number(fixture.values.at(-1)!.open)); // string -> number, oldest first
    expect(cols.c.at(-1)).toBe(Number(fixture.values[0]!.close));
  });

  it('has no volume column when the upstream bars carry none (crypto, forex)', () => {
    const cols = normalizeTimeSeries({ values: fixture.values }, 500);
    expect('v' in cols).toBe(false);
  });

  it('has a volume column, in the same order, when the upstream bars carry volume (stocks)', () => {
    const cols = normalizeTimeSeries({ values: [row('2026-12-12', { volume: '300' }), row('2026-12-11', { volume: '200' })] }, 500);
    expect(cols.t).toEqual([Date.UTC(2026, 11, 11) / 1000, Date.UTC(2026, 11, 12) / 1000]);
    expect(cols.v).toEqual([200, 300]);
  });

  it('flags more=true only when exactly `limit` bars came back', () => {
    const rows = [row('2026-12-13 09:03:00'), row('2026-12-13 09:02:00'), row('2026-12-13 09:01:00')];
    expect(normalizeTimeSeries({ values: rows }, 3).more).toBe(true);
    expect(normalizeTimeSeries({ values: rows }, 4).more).toBe(false);
    expect(normalizeTimeSeries({ values: rows }, 2).more).toBe(false); // never more than asked for, but not "exactly limit"
  });

  it('sorts and de-duplicates regardless of the order the upstream used', () => {
    const rows = [row('2026-12-13 09:01:00'), row('2026-12-13 09:03:00'), row('2026-12-13 09:02:00'), row('2026-12-13 09:02:00')];
    const cols = normalizeTimeSeries({ values: rows }, 10);
    expect(cols.t).toEqual([1, 2, 3].map((m) => Date.UTC(2026, 11, 13, 9, m) / 1000));
  });

  it('skips malformed rows instead of poisoning the chart', () => {
    const rows = [
      row('2026-12-13 09:03:00'),
      row('not a date'),
      { ...row('2026-12-13 09:02:00'), open: 'abc' },
      { ...row('2026-12-13 09:01:00'), close: '0' },
      row('2026-12-13 09:00:00'),
    ];
    expect(normalizeTimeSeries({ values: rows }, 10).t).toHaveLength(2);
  });

  it('returns empty columns for an empty result', () => {
    expect(normalizeTimeSeries({ values: [] }, 10)).toEqual({ t: [], o: [], h: [], l: [], c: [], more: false });
  });

  describe('errors reported inside an HTTP 200 body', () => {
    const errorBody = (code: number, message = 'upstream text apikey=SECRET') => ({ code, message, status: 'error' });
    const catchError = (body: unknown): HistoryError => {
      try {
        normalizeTimeSeries(body, 10);
      } catch (err) {
        return err as HistoryError;
      }
      throw new Error('did not throw');
    };

    it('maps 429 to our 503 with a Retry-After', () => {
      const err = catchError(errorBody(429));
      expect(err).toBeInstanceOf(HistoryError);
      expect([err.status, err.code]).toEqual([503, 'upstream_rate_limited']);
      expect(err.retryAfterSec).toBeGreaterThan(0);
      expect(err.serveStale).toBe(true);
    });

    it('maps 400 and 404 to the same status on our side, and everything else to 502', () => {
      expect(catchError(errorBody(400)).status).toBe(400);
      expect(catchError(errorBody(404)).status).toBe(404);
      expect(catchError(errorBody(401)).status).toBe(502);
      expect(catchError(errorBody(403)).status).toBe(502);
      expect(catchError(errorBody(500)).status).toBe(502);
      expect(catchError(errorBody(999)).status).toBe(502);
    });

    it('never forwards upstream text', () => {
      for (const code of [400, 401, 404, 429, 500]) {
        const err = catchError(errorBody(code));
        expect(err.message).not.toContain('SECRET');
        expect(err.message).not.toContain('upstream text');
      }
    });

    it('treats a body without values, or a non-object, as an upstream error', () => {
      expect(catchError({ status: 'ok' }).status).toBe(502);
      expect(catchError('nope').status).toBe(502);
      expect(catchError(null).status).toBe(502);
    });
  });
});
