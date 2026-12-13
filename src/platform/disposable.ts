/** Collects cleanup functions so `destroy()` can undo everything a chart set up. Disposal is idempotent. */
export class DisposableBag {
  private items: Array<() => void> = [];
  private disposed = false;

  /** Number of cleanups still waiting. Used by the leak tests. */
  get size(): number {
    return this.items.length;
  }

  /** Registers a cleanup. Returns a function that unregisters it. After disposal the cleanup runs at once. */
  add(dispose: () => void): () => void {
    if (this.disposed) {
      this.run(dispose);
      return () => undefined;
    }
    this.items.push(dispose);
    return () => {
      const index = this.items.indexOf(dispose);
      if (index >= 0) this.items.splice(index, 1);
    };
  }

  /** Runs every cleanup, newest first. A throwing cleanup does not stop the others. */
  dispose(): void {
    this.disposed = true;
    const items = this.items;
    this.items = [];
    for (let i = items.length - 1; i >= 0; i--) this.run(items[i]!);
  }

  private run(dispose: () => void): void {
    try {
      dispose();
    } catch {
      // keep going: one failing cleanup must not leave the rest behind
    }
  }
}
