interface Entry<V> {
  value: V;
  expiresAt: number;
}

/**
 * Least-recently-used cache with a per-entry TTL. Expired entries are NOT removed on read:
 * they are returned with `fresh: false` so callers can serve them as "stale" when upstream is down.
 * Only the LRU limit evicts. A Map keeps insertion order, so re-inserting on read makes it the LRU order.
 */
export class LruCache<V> {
  private readonly entries = new Map<string, Entry<V>>();

  constructor(
    private readonly maxEntries: number,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string): { value: V; fresh: boolean } | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry); // mark as most recently used
    return { value: entry.value, fresh: this.now() < entry.expiresAt };
  }

  set(key: string, value: V, ttlMs: number): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.now() + ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
  }
}
