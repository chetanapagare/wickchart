import { describe, expect, it } from 'vitest';
import { LruCache } from '../../../server/util/lru-cache';
import { FakeClock } from './fake-clock';

describe('LruCache', () => {
  it('evicts the least recently used entry when full', () => {
    const cache = new LruCache<number>(2, () => 0);
    cache.set('a', 1, 1000);
    cache.set('b', 2, 1000);
    cache.get('a'); // a is now the most recent
    cache.set('c', 3, 1000);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')?.value).toBe(1);
    expect(cache.get('c')?.value).toBe(3);
    expect(cache.size).toBe(2);
  });

  it('marks entries stale after their TTL but still returns them', () => {
    const clock = new FakeClock();
    const cache = new LruCache<string>(10, () => clock.now());
    cache.set('k', 'v', 1000);
    expect(cache.get('k')).toEqual({ value: 'v', fresh: true });
    clock.advance(999);
    expect(cache.get('k')?.fresh).toBe(true);
    clock.advance(1);
    expect(cache.get('k')).toEqual({ value: 'v', fresh: false });
  });

  it('overwriting a key resets its TTL and keeps the size', () => {
    const clock = new FakeClock();
    const cache = new LruCache<string>(10, () => clock.now());
    cache.set('k', 'old', 1000);
    clock.advance(2000);
    cache.set('k', 'new', 1000);
    expect(cache.get('k')).toEqual({ value: 'new', fresh: true });
    expect(cache.size).toBe(1);
  });
});
