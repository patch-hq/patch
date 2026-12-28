import { test, expect, type Page } from '@playwright/test';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';

// A page whose app script did not arrive. Offline it says it is waiting and opens by itself when the browser
// reports the link back; any other failure gets no `online` event, so it says Patch could not be loaded and
// offers Reload. A script that fails later, with the app up, is not the boot screen's business.

function b64url(o: unknown): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}
const CREDENTIAL = `${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-e2e' })}.sig`;
const SCRIPT = /\/src\/main\.tsx|\/assets\/index-[^/]*\.js/;

async function prepare(page: Page, offline: boolean): Promise<void> {
  await page.addInitScript(
    ([credential, settings, off]) => {
      window.localStorage.setItem('patch.credential.v1', credential!);
      window.localStorage.setItem('patch.settings.last.v1', settings!);
      // The browser's own word on the link, which an emulated failure of one script does not change.
      if (off === 'yes') Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false });
    },
    [
      CREDENTIAL,
      JSON.stringify({ preferences: DEFAULT_SHARED_SETTINGS, shared: null }),
      offline ? 'yes' : 'no',
    ],
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.abort('connectionrefused'),
  );
}

test('offline, a page says it is waiting and opens by itself when the link returns', async ({
  page,
  context,
}) => {
  await prepare(page, true);
  await page.route(SCRIPT, (route) => route.abort('connectionrefused'));
  await page.goto('/app/');
  await expect(page.locator('#boot')).toContainText("Opens when you're back online");
  await expect(page.getByTestId('boot-reload')).toBeVisible();
  await expect(page.getByTestId('app-shell')).toHaveCount(0);

  await page.unroute(SCRIPT);
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page.getByTestId('app-shell')).toBeVisible();
});

test('online, a refused script says Patch could not be loaded, and Reload opens it', async ({
  page,
}) => {
  await prepare(page, false);
  await page.route(SCRIPT, (route) => route.fulfill({ status: 500, body: 'deploying' }));
  await page.goto('/app/');
  await expect(page.locator('#boot')).toContainText('Patch could not be loaded');
  await expect(page.locator('#boot')).not.toContainText('back online');

  await page.unroute(SCRIPT);
  await page.getByTestId('boot-reload').click();
  await expect(page.getByTestId('app-shell')).toBeVisible();
});

test('a script that fails once the app is up arms no reload', async ({ page, context }) => {
  await prepare(page, false);
  await page.goto('/app/');
  await expect(page.getByTestId('app-shell')).toBeVisible();

  let loads = 0;
  page.on('load', () => loads++);
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const s = document.createElement('script');
        s.src = '/app/assets/does-not-exist.js';
        s.onerror = () => done();
        document.head.appendChild(s);
      }),
  );
  await context.setOffline(true);
  await context.setOffline(false);
  await page.waitForTimeout(500);
  expect(loads).toBe(0);
  await expect(page.getByTestId('app-shell')).toBeVisible();
});
