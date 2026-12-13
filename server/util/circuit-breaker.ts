export type BreakerState = 'closed' | 'open' | 'half-open';

/**
 * closed: everything flows. After `failureThreshold` consecutive failures it opens for `openMs`.
 * half-open (after the pause): exactly one probe request is let through. Success closes, failure re-opens.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | undefined;
  private probing = false;

  constructor(
    private readonly options: { failureThreshold: number; openMs: number },
    private readonly now: () => number = Date.now,
  ) {}

  get state(): BreakerState {
    if (this.openedAt === undefined) return 'closed';
    return this.now() - this.openedAt >= this.options.openMs ? 'half-open' : 'open';
  }

  canRequest(): boolean {
    const state = this.state;
    if (state === 'closed') return true;
    if (state === 'open' || this.probing) return false;
    this.probing = true;
    return true;
  }

  onSuccess(): void {
    this.failures = 0;
    this.openedAt = undefined;
    this.probing = false;
  }

  onFailure(): void {
    this.failures += 1;
    this.probing = false;
    if (this.openedAt !== undefined || this.failures >= this.options.failureThreshold) this.openedAt = this.now();
  }

  retryAfterMs(): number {
    return this.openedAt === undefined ? 0 : Math.max(0, this.options.openMs - (this.now() - this.openedAt));
  }
}
