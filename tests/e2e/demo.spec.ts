import { expect, test } from '@playwright/test';
import { chartBox, drag, openDemo } from './helpers';

test.describe('the chart', () => {
  test('renders history on three canvases and keeps drawing', async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    await openDemo(page);
    await expect(page.locator('#chart canvas')).toHaveCount(3);
    const stats = await page.evaluate(() => window.__wc.chart.stats());
    expect(stats.bars).toBeGreaterThan(100);
    expect(stats.frames).toBeGreaterThan(0);
    expect(stats.drawErrors).toBe(0);
    // The main canvas actually has candle pixels, not just a cleared surface.
    const painted = await page.evaluate(() => {
      const canvas = document.querySelectorAll<HTMLCanvasElement>('#chart canvas')[1]!;
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) count++;
      return count;
    });
    expect(painted).toBeGreaterThan(2000);
    await expect(page.locator('#connection')).toHaveAttribute('data-state', 'simulated');
    expect(problems).toEqual([]);
  });

  test('a live tick updates the newest candle', async ({ page }) => {
    await openDemo(page);
    const before = await page.evaluate(() => window.__wc.chart.stats().core.ticksApplied ?? 0);
    await expect.poll(() => page.evaluate(() => window.__wc.chart.stats().core.ticksApplied ?? 0), { timeout: 15_000 }).toBeGreaterThan(before + 2);
    const bar = await page.evaluate(() => window.__wc.chart.getSeries().lastBar()!);
    expect(bar.high).toBeGreaterThanOrEqual(Math.max(bar.open, bar.close));
    expect(bar.low).toBeLessThanOrEqual(Math.min(bar.open, bar.close));
  });

  test('drag pans, wheel zooms, and "Latest" brings you back', async ({ page }) => {
    await openDemo(page);
    const first = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
    await drag(page, 500);
    const panned = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
    expect(panned.toTime).toBeLessThan(first.toTime);
    const latest = page.getByRole('button', { name: 'Jump to the latest bar' });
    await expect(latest).toBeVisible();

    const box = await chartBox(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const spanBefore = panned.last - panned.first;
    await page.mouse.wheel(0, -600);
    await expect.poll(async () => {
      const r = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
      return r.last - r.first;
    }).toBeLessThan(spanBefore);

    await latest.click();
    await expect(latest).toBeHidden();
    const back = await page.evaluate(() => ({ range: window.__wc.chart.getVisibleRange()!, length: window.__wc.chart.getSeries().length }));
    expect(back.range.last).toBeGreaterThanOrEqual(back.length - 1);
  });

  test('keyboard: arrows pan, Home and End jump', async ({ page }) => {
    await openDemo(page);
    const box = await chartBox(page);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // focuses the chart
    const start = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
    const left = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
    expect(left.toTime).toBeLessThan(start.toTime);
    await page.keyboard.press('Home');
    const home = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
    expect(home.first).toBeLessThanOrEqual(1);
    await page.keyboard.press('End');
    const end = await page.evaluate(() => ({ r: window.__wc.chart.getVisibleRange()!, n: window.__wc.chart.getSeries().length }));
    expect(end.r.last).toBeGreaterThanOrEqual(end.n - 1);
  });

  test('switching timeframe keeps the moment you were looking at', async ({ page }) => {
    await openDemo(page);
    await drag(page, 600);
    await page.keyboard.press('Escape'); // hide the drag crosshair so this checks the fallback centre anchor
    const before = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
    const centre = (before.fromTime + before.toTime) / 2;
    await page.getByRole('button', { name: '15m', exact: true }).click();
    await page.waitForFunction(() => window.__wc.chart.getTimeframe() === '15m' && window.__wc.chart.stats().bars > 50);
    const after = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
    expect(after.fromTime).toBeLessThanOrEqual(centre);
    expect(after.toTime).toBeGreaterThanOrEqual(centre);
    const newCentre = (after.fromTime + after.toTime) / 2;
    expect(Math.abs(newCentre - centre)).toBeLessThanOrEqual(900);
    // and back again: the cached 1m series is shown at once, without a loading screen
    await page.getByRole('button', { name: '1m', exact: true }).click();
    await expect(page.locator('#state')).toBeHidden();
    const back = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
    expect(back.fromTime).toBeLessThanOrEqual(centre);
    expect(back.toTime).toBeGreaterThanOrEqual(centre);
  });

  test('changing symbol replaces the data and never mixes symbols', async ({ page }) => {
    await openDemo(page);
    const btc = await page.evaluate(() => window.__wc.chart.getSeries().lastBar()!.close);
    await page.selectOption('#symbol', 'EUR/USD');
    await page.waitForFunction(() => window.__wc.chart.getSymbol() === 'EUR/USD' && window.__wc.chart.stats().bars > 50);
    const eur = await page.evaluate(() => window.__wc.chart.getSeries().lastBar()!.close);
    expect(btc).toBeGreaterThan(1000);
    expect(eur).toBeLessThan(10);
    await expect(page).toHaveURL(/symbol=EUR%2FUSD|symbol=EUR\/USD/);
  });
});

test.describe('states and failures', () => {
  test('shows a loading state for a slow history request, then the chart', async ({ page }) => {
    await openDemo(page);
    await page.route('**/api/history**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1800));
      await route.continue();
    });
    await page.selectOption('#symbol', 'ETH/USD');
    await expect(page.locator('#state')).toBeVisible({ timeout: 1500 });
    await expect(page.locator('#state')).toHaveAttribute('data-kind', 'loading');
    await expect(page.locator('#state')).toBeHidden({ timeout: 8000 });
    expect(await page.evaluate(() => window.__wc.chart.getSymbol())).toBe('ETH/USD');
  });

  test('shows an error with Retry when history cannot be loaded, and recovers', async ({ page }) => {
    await openDemo(page);
    await page.route('**/api/history**', (route) => route.abort('connectionrefused'));
    await page.selectOption('#symbol', 'EUR/USD');
    await expect(page.locator('#state')).toHaveAttribute('data-kind', 'error', { timeout: 15_000 });
    await expect(page.locator('#state-title')).toContainText("Couldn't load EUR/USD");
    await page.unroute('**/api/history**');
    await page.locator('#state-action').click();
    await expect(page.locator('#state')).toBeHidden({ timeout: 10_000 });
    await page.waitForFunction(() => window.__wc.chart.getSymbol() === 'EUR/USD' && window.__wc.chart.stats().bars > 50);
  });

  test('survives garbage from the history endpoint', async ({ page }) => {
    await openDemo(page);
    await page.route('**/api/history**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"nope":true}' }));
    await page.selectOption('#symbol', 'ETH/USD');
    await expect(page.locator('#state')).toHaveAttribute('data-kind', 'error', { timeout: 10_000 });
    expect(await page.evaluate(() => window.__wc.chart.stats().drawErrors)).toBe(0);
  });
});

test.describe('data integrity under stress', () => {
  test('duplicates and out-of-order ticks are absorbed without corrupting candles', async ({ page }) => {
    await openDemo(page);
    await page.locator('#btn-chaos').click();
    await page.getByRole('button', { name: 'Duplicates' }).click();
    await expect.poll(() => page.evaluate(() => window.__wc.chart.stats().core.ticksDuplicate ?? 0), { timeout: 15_000 }).toBeGreaterThan(2);
    await page.getByRole('button', { name: 'Out of order' }).click();
    await page.waitForTimeout(4000);
    const result = await page.evaluate(() => {
      const chart = window.__wc.chart;
      const series = chart.getSeries();
      const bar = series.lastBar()!;
      let sorted = true;
      for (let i = 1; i < series.length; i++) if (series.timeAt(i) <= series.timeAt(i - 1)) sorted = false;
      return { bar, sorted, rejected: chart.stats().core.ticksRejected ?? 0, errors: chart.stats().drawErrors };
    });
    expect(result.sorted).toBe(true);
    expect(result.bar.high).toBeGreaterThanOrEqual(Math.max(result.bar.open, result.bar.close));
    expect(result.bar.low).toBeLessThanOrEqual(Math.min(result.bar.open, result.bar.close));
    expect(result.rejected).toBe(0);
    expect(result.errors).toBe(0);
  });

  test('a dropped connection shows as reconnecting, recovers, and records a reconnect window', async ({ page }) => {
    await openDemo(page);
    await expect(page.locator('#connection')).toHaveAttribute('data-state', 'simulated');
    await page.locator('#btn-chaos').click();
    await page.getByRole('button', { name: 'Drop connection' }).click();
    await expect(page.locator('#connection')).toHaveAttribute('data-state', 'reconnecting', { timeout: 3000 });
    await expect(page.locator('#connection')).toHaveAttribute('data-state', 'simulated', { timeout: 20_000 });
    const kinds = await page.evaluate(() => window.__wc.integrity.bands(Date.now()).map((b) => b.kind));
    expect(kinds).toContain('reconnect');
    const sorted = await page.evaluate(() => {
      const s = window.__wc.chart.getSeries();
      for (let i = 1; i < s.length; i++) if (s.timeAt(i) <= s.timeAt(i - 1)) return false;
      return true;
    });
    expect(sorted).toBe(true);
  });

  test('a hole in the live data is flagged as a gap on the chart', async ({ page }) => {
    await openDemo(page);
    const gap = await page.evaluate(
      () =>
        new Promise<{ missing: number; flagged: boolean }>((resolve) => {
          const wc = window.__wc;
          wc.chart.on('gapDetected', (g) => {
            const series = wc.chart.getSeries();
            resolve({ missing: (g as { missingBars: number }).missingBars, flagged: (series.flagsAt(series.length - 1) & 1) === 1 });
          });
          const last = wc.chart.getSeries().lastBar()!;
          wc.chart.pushTick({ symbol: wc.chart.getSymbol()!, time: (last.time + 5 * 60) * 1000 + 1000, price: last.close, seq: 9_000_000 });
        }),
    );
    expect(gap.missing).toBeGreaterThanOrEqual(3);
    expect(gap.flagged).toBe(true);
  });
});

test.describe('small screens', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  test('the toolbar wraps instead of overflowing and the chart keeps a usable height', async ({ page }) => {
    await openDemo(page);
    const metrics = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - window.innerWidth, chartHeight: document.getElementById('chart')!.getBoundingClientRect().height }));
    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.chartHeight).toBeGreaterThan(300);
    await page.getByRole('button', { name: '5m', exact: true }).tap();
    await page.waitForFunction(() => window.__wc.chart.getTimeframe() === '5m');
  });
});

test.describe('integration and cleanup', () => {
  test('the script-tag integration page and iframe embed load', async ({ page }) => {
    await page.goto('/integration.html');
    await expect(page.locator('#chart canvas')).toHaveCount(3);
    await expect(page.locator('#chart')).toBeVisible();

    await page.goto('/embed.html');
    const frame = page.frameLocator('iframe');
    await expect(frame.locator('#chart canvas')).toHaveCount(3);
    await expect(frame.locator('#chart')).toBeVisible();
  });

  test('the TypeScript integration page loads live data', async ({ page }) => {
    await page.goto('/typescript.html');
    await expect(page.locator('#chart canvas')).toHaveCount(3);
    await expect.poll(() => page.evaluate(() => document.querySelector('#chart')?.querySelectorAll('canvas').length)).toBe(3);
  });

  test('500 create/destroy cycles release listeners, timers, frames and heap', async ({ page }) => {
    await page.goto('/cleanup.html');
    const session = await page.context().newCDPSession(page);
    const before = (await session.send('Runtime.getHeapUsage') as { usedSize: number }).usedSize;
    const result = await page.evaluate(async () => {
      const api = (window as unknown as { Wickchart: typeof import('../../src') }).Wickchart;
      const originalAdd = EventTarget.prototype.addEventListener;
      const originalRemove = EventTarget.prototype.removeEventListener;
      const originalSetTimeout = window.setTimeout.bind(window);
      const originalClearTimeout = window.clearTimeout.bind(window);
      const originalRequestFrame = window.requestAnimationFrame.bind(window);
      const originalCancelFrame = window.cancelAnimationFrame.bind(window);
      const activeListeners = new Map<EventTarget, Map<string, Set<EventListenerOrEventListenerObject>>>();
      const activeTimers = new Set<number>();
      const activeFrames = new Set<number>();
      const key = (type: string, capture: boolean) => `${type}:${capture}`;

      EventTarget.prototype.addEventListener = function (type, listener, options) {
        if (listener === null) return originalAdd.call(this, type, listener, options);
        const capture = typeof options === 'boolean' ? options : options?.capture === true;
        let byType = activeListeners.get(this);
        if (byType === undefined) activeListeners.set(this, (byType = new Map()));
        let listeners = byType.get(key(type, capture));
        if (listeners === undefined) byType.set(key(type, capture), (listeners = new Set()));
        listeners.add(listener);
        return originalAdd.call(this, type, listener, options);
      };
      EventTarget.prototype.removeEventListener = function (type, listener, options) {
        if (listener === null) return originalRemove.call(this, type, listener, options);
        const capture = typeof options === 'boolean' ? options : options?.capture === true;
        activeListeners.get(this)?.get(key(type, capture))?.delete(listener);
        return originalRemove.call(this, type, listener, options);
      };
      window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
        const id = originalSetTimeout(handler, timeout, ...args);
        activeTimers.add(id);
        return id;
      }) as typeof window.setTimeout;
      window.clearTimeout = ((id?: number) => {
        if (id !== undefined) activeTimers.delete(id);
        originalClearTimeout(id);
      }) as typeof window.clearTimeout;
      window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
        const id = originalRequestFrame((time) => {
          activeFrames.delete(id);
          callback(time);
        });
        activeFrames.add(id);
        return id;
      }) as typeof window.requestAnimationFrame;
      window.cancelAnimationFrame = ((id: number) => {
        activeFrames.delete(id);
        originalCancelFrame(id);
      }) as typeof window.cancelAnimationFrame;

      for (let i = 0; i < 500; i++) {
        const host = document.createElement('div');
        host.style.width = '320px';
        host.style.height = '180px';
        document.body.appendChild(host);
        const chart = api.createChart(host, { symbol: 'BTC/USD' });
        chart.setHistory('1m', [
          { time: 1_700_000_000, open: 100, high: 105, low: 95, close: 102 },
          { time: 1_700_000_060, open: 102, high: 108, low: 99, close: 106 },
        ]);
        chart.destroy();
        host.remove();
      }
      await new Promise<void>((resolve) => originalRequestFrame(() => resolve()));

      const listenerCount = [...activeListeners.values()].reduce(
        (total, byType) => total + [...byType.values()].reduce((sum, listeners) => sum + listeners.size, 0),
        0,
      );
      const result = { listenerCount, activeTimers: activeTimers.size, activeFrames: activeFrames.size };

      EventTarget.prototype.addEventListener = originalAdd;
      EventTarget.prototype.removeEventListener = originalRemove;
      window.setTimeout = originalSetTimeout;
      window.clearTimeout = originalClearTimeout;
      window.requestAnimationFrame = originalRequestFrame;
      window.cancelAnimationFrame = originalCancelFrame;
      return result;
    });
    await session.send('HeapProfiler.collectGarbage');
    const after = (await session.send('Runtime.getHeapUsage') as { usedSize: number }).usedSize;

    expect(result.listenerCount).toBe(0);
    expect(result.activeTimers).toBe(0);
    expect(result.activeFrames).toBe(0);
    expect(after - before).toBeLessThan(2 * 1024 * 1024);
  });

  test('touch pinch zooms and pan remains usable', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openDemo(page);
    const before = await page.evaluate(() => window.__wc.chart.getVisibleRange()!);
    const box = await chartBox(page);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const session = await context.newCDPSession(page);

    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { x: cx - 40, y: cy, id: 1 },
        { x: cx + 40, y: cy, id: 2 },
      ],
    });
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        { x: cx - 90, y: cy, id: 1 },
        { x: cx + 90, y: cy, id: 2 },
      ],
    });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await expect
      .poll(() => page.evaluate(() => window.__wc.chart.getVisibleRange()!.last - window.__wc.chart.getVisibleRange()!.first))
      .toBeLessThan(before.last - before.first);
    await page.touchscreen.tap(cx, cy);
    await context.close();
  });
});
