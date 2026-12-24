import { test, expect } from '@playwright/test';
import { APP_CSP, cspHeader } from '@patch/wire/app-csp';

// Smart Turn on the page (spec/07 § Direct calls) under the policy the server
// serves the app with. The tests' server sends no policy, so every
// response here, the worker's script included, gets the production one.
test('Smart Turn runs under the app CSP', async ({ context, page }) => {
  await context.route('**/app/**', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), 'content-security-policy': cspHeader(APP_CSP) },
    });
  });
  await page.goto('/app/e2e/support/smart-turn-probe.html');
  await expect
    .poll(() => page.evaluate(() => (window as { __smartTurn?: unknown }).__smartTurn), {
      timeout: 30_000,
    })
    .toEqual({ p: expect.any(Number) });
});
