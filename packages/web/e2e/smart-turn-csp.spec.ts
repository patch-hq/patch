import { test, expect } from '@playwright/test';
import { APP_CSP, cspHeader } from '@patch/wire/app-csp';

// Smart Turn on the page (spec/07 § Direct calls) under the policy the server
// serves the app with. The harness's dev server sends no policy, so every
// response here, the worker's script included, gets the production one.
test('Smart Turn runs under the app CSP', async ({ context, page }) => {
  await context.route('**/app/**', async (route) => {
    const url = new URL(route.request().url());
    const response =
      url.pathname === '/app/smart-turn-probe.html'
        ? {
            status: 200,
            headers: { 'content-type': 'text/html' },
            body: '<!doctype html><script type="module" src="/app/e2e/support/smartTurnProbe.ts"></script>',
          }
        : { response: await route.fetch() };
    await route.fulfill({
      ...response,
      headers: {
        ...('response' in response ? response.response.headers() : response.headers),
        'content-security-policy': cspHeader(APP_CSP),
      },
    });
  });
  await page.goto('/app/smart-turn-probe.html');
  await expect
    .poll(() => page.evaluate(() => (window as { __smartTurn?: unknown }).__smartTurn), {
      timeout: 30_000,
    })
    .toEqual({ p: expect.any(Number) });
});
