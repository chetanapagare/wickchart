import { describe, expect, it } from 'vitest';
import { IntegrityTracker } from '../../src/core/integrity';
import { deriveConnection } from '../../src/feed/connection';

const T0 = 1_700_000_000_000;

describe('IntegrityTracker: reconnect bands', () => {
  it('opens a band when the link drops and closes it when it returns', () => {
    const t = new IntegrityTracker();
    t.reset(T0);
    t.linkLive(false, T0 + 10_000);
    expect(t.bands(T0 + 15_000)).toEqual([{ fromTime: 1_700_000_010, toTime: 1_700_000_015, kind: 'reconnect' }]);
    t.linkLive(true, T0 + 20_000);
    expect(t.bands(T0 + 99_000)).toEqual([{ fromTime: 1_700_000_010, toTime: 1_700_000_020, kind: 'reconnect' }]);
  });

  it('ignores a repeated drop and a repeated return', () => {
    const t = new IntegrityTracker();
    t.reset(T0);
    t.linkLive(true, T0 + 1000);
    expect(t.bands(T0 + 2000)).toEqual([]);
    t.linkLive(false, T0 + 3000);
    t.linkLive(false, T0 + 4000);
    t.linkLive(true, T0 + 5000);
    t.linkLive(true, T0 + 6000);
    expect(t.bands(T0 + 9000)).toEqual([{ fromTime: 1_700_000_003, toTime: 1_700_000_005, kind: 'reconnect' }]);
  });
});

describe('IntegrityTracker: stale feed', () => {
  it('reports flowing, then stale once ticks stop, and records the silence from the last tick', () => {
    const t = new IntegrityTracker({ staleAfterMs: 30_000 });
    t.reset(T0);
    t.tick(T0 + 1000);
    expect(t.check(T0 + 20_000)).toBe('flowing');
    expect(t.check(T0 + 31_000)).toBe('flowing');
    expect(t.check(T0 + 31_001)).toBe('stale');
    expect(t.bands(T0 + 40_000)).toEqual([{ fromTime: 1_700_000_001, toTime: 1_700_000_040, kind: 'stale' }]);
  });

  it('closes the stale band when a tick arrives', () => {
    const t = new IntegrityTracker({ staleAfterMs: 10_000 });
    t.reset(T0);
    t.tick(T0);
    expect(t.check(T0 + 15_000)).toBe('stale');
    t.tick(T0 + 20_000);
    expect(t.check(T0 + 21_000)).toBe('flowing');
    expect(t.bands(T0 + 60_000)).toEqual([{ fromTime: 1_700_000_000, toTime: 1_700_000_020, kind: 'stale' }]);
  });

  it('calls a feed that never produced a tick idle, not stale (a closed market)', () => {
    const t = new IntegrityTracker({ staleAfterMs: 10_000 });
    t.reset(T0);
    expect(t.check(T0 + 5000)).toBe('flowing');
    expect(t.check(T0 + 11_000)).toBe('idle');
    expect(t.bands(T0 + 11_000)).toEqual([]);
  });

  it('does not call the feed stale while the link is down; the reconnect band covers that time', () => {
    const t = new IntegrityTracker({ staleAfterMs: 10_000 });
    t.reset(T0);
    t.tick(T0);
    t.linkLive(false, T0 + 2000);
    expect(t.check(T0 + 60_000)).toBe('flowing');
    expect(t.bands(T0 + 60_000).map((b) => b.kind)).toEqual(['reconnect']);
  });

  it('turns an open stale band into a reconnect band when the link drops', () => {
    const t = new IntegrityTracker({ staleAfterMs: 10_000 });
    t.reset(T0);
    t.tick(T0);
    expect(t.check(T0 + 20_000)).toBe('stale');
    t.linkLive(false, T0 + 25_000);
    expect(t.bands(T0 + 30_000)).toEqual([
      { fromTime: 1_700_000_000, toTime: 1_700_000_025, kind: 'stale' },
      { fromTime: 1_700_000_025, toTime: 1_700_000_030, kind: 'reconnect' },
    ]);
  });

  it('starts the staleness clock again after the link returns', () => {
    const t = new IntegrityTracker({ staleAfterMs: 10_000 });
    t.reset(T0);
    t.tick(T0);
    t.linkLive(false, T0 + 2000);
    t.linkLive(true, T0 + 50_000);
    expect(t.check(T0 + 51_000)).toBe('flowing');
    expect(t.check(T0 + 61_000)).toBe('stale');
  });
});

describe('IntegrityTracker: bookkeeping', () => {
  it('keeps only the newest bands', () => {
    const t = new IntegrityTracker({ maxBands: 3 });
    t.reset(T0);
    for (let i = 0; i < 6; i++) {
      t.linkLive(false, T0 + i * 10_000);
      t.linkLive(true, T0 + i * 10_000 + 1000);
    }
    const bands = t.bands(T0 + 100_000);
    expect(bands).toHaveLength(3);
    expect(bands[0]!.fromTime).toBe(1_700_000_030);
  });

  it('reset clears everything', () => {
    const t = new IntegrityTracker();
    t.reset(T0);
    t.tick(T0);
    t.linkLive(false, T0 + 1000);
    t.reset(T0 + 5000);
    expect(t.bands(T0 + 6000)).toEqual([]);
    expect(t.lastTickMs).toBeNull();
  });

  it('returns a copy, so callers cannot change the history', () => {
    const t = new IntegrityTracker();
    t.reset(T0);
    t.linkLive(false, T0);
    t.linkLive(true, T0 + 1000);
    t.bands(T0 + 2000).length = 0;
    expect(t.bands(T0 + 2000)).toHaveLength(1);
  });
});

describe('deriveConnection', () => {
  const base = { link: 'live', upstream: 'live', source: 'live', health: 'flowing' } as const;
  it.each([
    [{ ...base }, 'live'],
    [{ ...base, link: 'connecting' }, 'reconnecting'],
    [{ ...base, link: 'reconnecting' }, 'reconnecting'],
    [{ ...base, link: 'closed' }, 'down'],
    [{ ...base, upstream: 'down' }, 'down'],
    [{ ...base, upstream: 'reconnecting' }, 'reconnecting'],
    [{ ...base, source: 'replay' }, 'simulated'],
    [{ ...base, health: 'stale' }, 'stale'],
    [{ ...base, health: 'idle' }, 'idle'],
    [{ ...base, upstream: null }, 'live'],
    [{ ...base, link: 'reconnecting', source: 'replay' }, 'reconnecting'],
    [{ ...base, source: 'replay', health: 'stale' }, 'simulated'],
  ] as const)('%j -> %s', (input, expected) => {
    expect(deriveConnection(input)).toBe(expected);
  });
});
