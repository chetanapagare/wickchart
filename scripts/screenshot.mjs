// Opens the demo in the installed Chrome, waits for the chart, saves a screenshot and prints console problems.
// Usage: node scripts/screenshot.mjs <url> <out.png> [width] [height] [settleMs] [mobile]
import { chromium } from '@playwright/test';

const [url, out, width = '1280', height = '760', settle = '4000', mobile = ''] = process.argv.slice(2);
if (!url || !out) {
  console.error('usage: node scripts/screenshot.mjs <url> <out.png> [width] [height] [settleMs] [mobile]');
  process.exit(2);
}
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
  viewport: { width: Number(width), height: Number(height) },
  deviceScaleFactor: mobile ? 3 : 2,
  hasTouch: Boolean(mobile),
  isMobile: Boolean(mobile),
});
const page = await context.newPage();
const problems = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
});
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
await page.goto(url, { waitUntil: 'load' });
await page.waitForTimeout(Number(settle));
await page.screenshot({ path: out });
console.log(problems.length === 0 ? 'no console problems' : problems.join('\n'));
await browser.close();
