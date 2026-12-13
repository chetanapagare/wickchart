import { describe, expect, it } from 'vitest';
import { TokenBucket } from '../../../server/util/token-bucket';
import { FakeClock } from './fake-clock';

describe('TokenBucket', () => {
  it('starts full, drains, then refuses', () => {
    const clock = new FakeClock();
    const bucket = new TokenBucket(3, 1, () => clock.now());
    expect([bucket.tryTake(), bucket.tryTake(), bucket.tryTake(), bucket.tryTake()]).toEqual([true, true, true, false]);
  });

  it('refills over time but never beyond capacity', () => {
    const clock = new FakeClock();
    const bucket = new TokenBucket(3, 2, () => clock.now()); // 2 tokens per second
    bucket.tryTake(3);
    clock.advance(500);
    expect(bucket.tryTake()).toBe(true); // 1 token back
    expect(bucket.tryTake()).toBe(false);
    clock.advance(60_000);
    expect(bucket.available).toBe(3);
  });

  it('reports how long until n tokens are available', () => {
    const clock = new FakeClock();
    const bucket = new TokenBucket(10, 4, () => clock.now());
    bucket.tryTake(10);
    expect(bucket.msUntilAvailable(2)).toBe(500);
    clock.advance(250);
    expect(bucket.msUntilAvailable(2)).toBe(250);
    expect(bucket.msUntilAvailable(0)).toBe(0);
  });

  it('refuses a request larger than the capacity', () => {
    const bucket = new TokenBucket(2, 1);
    expect(bucket.tryTake(3)).toBe(false);
  });
});
