import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/** The debug hook the demo exposes with ?debug=1. */
export interface DebugHook {
  chart: {
    getSeries(): { length: number; lastBar(): { open: number; high: number; low: number; close: number; time: number } | undefined; timeAt(i: number): number; flagsAt(i: number): number };
    getVisibleRange(): { first: number; last: number; fromTime: number; toTime: number } | null;
    getTimeframe(): string;
    getSymbol(): string | null;
    stats(): { frames: number; bars: number; avgDrawMs: number; maxDrawMs: number; drawErrors: number; latency: { samples: number; p50Ms: number | null }; core: Record<string, number> };
    pushTick(tick: { symbol: string; time: number; price: number; seq?: number }): { status: string };
    on(event: string, handler: (payload: unknown) => void): void;
  };
  client: { simulateDrop(): void; getStatus(): string; rttMs: number | null };
  chaos: { mode: string };
  integrity: { bands(nowMs: number): Array<{ kind: string; fromTime: number; toTime: number }> };
}

declare global {
  interface Window {
    __wc: DebugHook;
  }
}

/** Opens the demo with the debug hook and waits until history is on screen. */
export async function openDemo(page: Page, query = ''): Promise<void> {
  await page.goto(`/?debug=1${query}`);
  await page.waitForFunction(() => window.__wc !== undefined && window.__wc.chart.stats().bars > 50);
}

export async function chartBox(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.locator('#chart').boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** Drags across the plot by dx pixels (positive: reveals older bars). */
export async function drag(page: Page, dx: number, dy = 0): Promise<void> {
  const box = await chartBox(page);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  await page.mouse.up();
}
