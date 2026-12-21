import { test, expect } from '@playwright/test';
import { startRealStack, type RealStack } from './support/realStack.js';

// spec/12 § Surface connection state model: opening the app while its server is
// down says so with the ordinary connection banner, against a real server.

let stack: RealStack;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  stack = await startRealStack();
});

test.afterAll(async () => {
  await stack?.close();
});

test('opening the app with the server down shows the banner', async ({ browser }) => {
  const jwt = await stack.credential('cold-start-down');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((token) => {
    if (location.protocol === 'http:') window.localStorage.setItem('patch.credential.v1', token);
  }, jwt);
  const page = await ctx.newPage();

  await page.goto(`${stack.appUrl}/app/`);
  await expect(page.getByTestId('offline-banner')).toHaveCount(0);

  await stack.harness.close();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('offline-banner')).toContainText('Reconnecting…', {
    timeout: 15_000,
  });
  await expect(page.getByTestId('offline-diagnose')).toBeVisible();
  await ctx.close();
});
