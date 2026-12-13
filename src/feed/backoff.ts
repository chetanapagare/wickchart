/** Full-jitter exponential backoff: a random delay in [0, min(cap, base * 2^attempt)]. */
export function backoffDelayMs(attempt: number, baseMs: number, capMs: number, random: () => number): number {
  const exponent = Number.isFinite(attempt) ? Math.min(Math.max(0, Math.floor(attempt)), 30) : 0;
  const ceiling = Math.min(capMs, baseMs * 2 ** exponent);
  const jitter = Math.min(1, Math.max(0, random()));
  return Math.max(0, Math.min(capMs, ceiling * jitter));
}

/**
 * Estimates the server clock offset from ping/pong round trips, keeping the sample with the lowest
 * round trip among the most recent ones (the least delayed one is the most accurate).
 * offsetMs = server clock - client clock, so serverTime = clientTime + offsetMs.
 */
export class ClockSync {
  private readonly samples: Array<{ rtt: number; offset: number }> = [];
  private readonly keep: number;

  constructor(keep = 8) {
    this.keep = Math.max(1, keep);
  }

  /** `sentAt` and `receivedAt` are client times (ms), `serverNow` the server's clock when it replied. */
  addSample(sentAt: number, receivedAt: number, serverNow: number): void {
    if (![sentAt, receivedAt, serverNow].every(Number.isFinite) || receivedAt < sentAt) return;
    const rtt = receivedAt - sentAt;
    this.samples.push({ rtt, offset: serverNow - (sentAt + receivedAt) / 2 });
    if (this.samples.length > this.keep) this.samples.shift();
  }

  private best(): { rtt: number; offset: number } | null {
    let best: { rtt: number; offset: number } | null = null;
    for (const sample of this.samples) if (best === null || sample.rtt < best.rtt) best = sample;
    return best;
  }

  get offsetMs(): number {
    return this.best()?.offset ?? 0;
  }

  get rttMs(): number | null {
    return this.best()?.rtt ?? null;
  }
}
