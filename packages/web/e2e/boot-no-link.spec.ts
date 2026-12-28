import { test, expect } from '@playwright/test';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';

// A page that opened while the link was down, so the app's own script never arrived: it says it is waiting
// (not "Loading" for ever), and opens by itself when the browser reports the link back, with no press.

function b64url(o: unknown): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}
const CREDENTIAL = `${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-e2e' })}.sig`;

test('a page opened with no link says it is waiting, and opens by itself when the link returns', async ({
  page,
  context,
}) => {
  await page.addInitScript(
    ([credential, settings]) => {
      window.localStorage.setItem('patch.credential.v1', credential!);
      window.localStorage.setItem('patch.settings.last.v1', settings!);
    },
    [CREDENTIAL, JSON.stringify({ preferences: DEFAULT_SHARED_SETTINGS, shared: null })],
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.abort('connectionrefused'),
  );
  const script = /\/src\/main\.tsx|\/assets\/index-[^/]*\.js/;
  await page.route(script, (route) => route.abort('connectionrefused'));

  await page.goto('/app/');
  await expect(page.locator('#boot')).toHaveText("Opens when you're back online");
  await expect(page.getByTestId('app-shell')).toHaveCount(0);

  await page.unroute(script);
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page.getByTestId('app-shell')).toBeVisible();
});
