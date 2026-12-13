import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../../../server/util/circuit-breaker';
import { FakeClock } from './fake-clock';

function make() {
  const clock = new FakeClock();
  return { clock, breaker: new CircuitBreaker({ failureThreshold: 5, openMs: 30_000 }, () => clock.now()) };
}

describe('CircuitBreaker', () => {
  it('stays closed below the failure threshold and a success resets the count', () => {
    const { breaker } = make();
    for (let i = 0; i < 4; i++) breaker.onFailure();
    expect(breaker.state).toBe('closed');
    breaker.onSuccess();
    for (let i = 0; i < 4; i++) breaker.onFailure();
    expect(breaker.state).toBe('closed');
    expect(breaker.canRequest()).toBe(true);
  });

  it('opens after 5 consecutive failures and refuses requests for 30 s', () => {
    const { breaker, clock } = make();
    for (let i = 0; i < 5; i++) breaker.onFailure();
    expect(breaker.state).toBe('open');
    expect(breaker.canRequest()).toBe(false);
    expect(breaker.retryAfterMs()).toBe(30_000);
    clock.advance(29_999);
    expect(breaker.canRequest()).toBe(false);
  });

  it('goes half-open after the timeout and lets exactly one probe through', () => {
    const { breaker, clock } = make();
    for (let i = 0; i < 5; i++) breaker.onFailure();
    clock.advance(30_000);
    expect(breaker.state).toBe('half-open');
    expect(breaker.canRequest()).toBe(true); // the probe
    expect(breaker.canRequest()).toBe(false); // everyone else waits for it
  });

  it('closes again when the probe succeeds', () => {
    const { breaker, clock } = make();
    for (let i = 0; i < 5; i++) breaker.onFailure();
    clock.advance(30_000);
    breaker.canRequest();
    breaker.onSuccess();
    expect(breaker.state).toBe('closed');
    expect(breaker.canRequest()).toBe(true);
  });

  it('re-opens for a full period when the probe fails', () => {
    const { breaker, clock } = make();
    for (let i = 0; i < 5; i++) breaker.onFailure();
    clock.advance(30_000);
    breaker.canRequest();
    breaker.onFailure();
    expect(breaker.state).toBe('open');
    expect(breaker.retryAfterMs()).toBe(30_000);
  });
});
