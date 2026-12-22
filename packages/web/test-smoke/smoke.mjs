// Standalone Playwright smoke for group 17. Runs against the docker-compose
// test stack (`docker compose -f docker-compose.test.yml up -d`).
//
// Usage:  node packages/web/test-smoke/smoke.mjs
//
// Definition-of-done: load /app/, screenshot, assert the sign-in screen (no
// credential, which is expected) or the app painted with its title.

import { chromium } from 'playwright';

const URL = process.env.PATCH_SMOKE_URL ?? 'http://localhost:13000/app/';
const SCREENSHOT = process.env.PATCH_SMOKE_SCREENSHOT ?? '/tmp/patch-group17-smoke.png';

const browser = await chromium.launch();
const ctx = await browser.newContext();
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
});

await page.goto(URL, { waitUntil: 'networkidle' });
await page.screenshot({ path: SCREENSHOT, fullPage: true });

// SPA mounted? The sign-in screen or the app.
await page.waitForSelector('[data-testid="pairing-screen"], [data-testid="app-shell"]', {
  timeout: 5000,
});
// Painted, not blank: the sign-in screen's title, or the app's wordmark.
const heading = await page
  .locator('[data-testid="pairing-title"], .brand-mark')
  .first()
  .textContent();
if (!heading || heading.trim() === '') {
  throw new Error(`no title painted — saw ${JSON.stringify(heading)}`);
}

if (errors.length > 0) {
  console.error('runtime errors:\n' + errors.join('\n'));
  await browser.close();
  process.exit(1);
}

console.log(`smoke OK — ${URL} loaded, screenshot saved to ${SCREENSHOT}`);
await browser.close();
