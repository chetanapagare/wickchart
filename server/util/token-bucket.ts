/** Classic token bucket: starts full, refills continuously, never holds more than `capacity`. */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
    private readonly now: () => number = Date.now,
  ) {
    this.tokens = capacity;
    this.last = now();
  }

  private refill(): void {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.refillPerSec);
    this.last = t;
  }

  get available(): number {
    this.refill();
    return this.tokens;
  }

  tryTake(n = 1): boolean {
    this.refill();
    if (n > this.tokens) return false;
    this.tokens -= n;
    return true;
  }

  /** Milliseconds until n tokens could be taken (0 if they already can). */
  msUntilAvailable(n = 1): number {
    this.refill();
    if (n <= this.tokens) return 0;
    return Math.ceil(((n - this.tokens) / this.refillPerSec) * 1000);
  }
}
