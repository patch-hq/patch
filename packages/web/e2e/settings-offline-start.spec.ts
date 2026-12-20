import { test, expect, type Page } from '@playwright/test';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';

// The real boot path with no server to answer: a device that has had the account's settings starts
// on the copy it kept and says the refresh failed; one that has never had them stops at the gate
// with the reason and a Retry, and carries on once the server answers.

function b64url(o: unknown): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}
const CREDENTIAL = `${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-e2e' })}.sig`;

async function start(page: Page, kept: boolean): Promise<void> {
  await page.addInitScript(
    ([credential, settings]) => {
      window.localStorage.setItem('patch.credential.v1', credential!);
      if (settings !== null) window.localStorage.setItem('patch.settings.last.v1', settings!);
    },
    [
      CREDENTIAL,
      kept ? JSON.stringify({ preferences: DEFAULT_SHARED_SETTINGS, shared: null }) : null,
    ],
  );
}

test('a start with no server opens on the settings it kept, and says the refresh failed', async ({
  page,
}) => {
  await start(page, true);
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 503, json: { error: 'offline' } }),
  );
  await page.goto('/app/');
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await expect(page.getByTestId('error-toasts')).toContainText('Couldn’t load settings');
});

test('a first start with no server stops at the gate, and carries on after Retry', async ({
  page,
}) => {
  await start(page, false);
  let up = false;
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) =>
      route.request().url().includes('/api/settings') && up
        ? route.fulfill({
            json: {
              account: null,
              devices: [],
              push: { tokenCount: 0 },
              daemon: { registered: false, status: 'offline', lastConnectedAt: null },
              projectFolders: [],
              preferences: DEFAULT_SHARED_SETTINGS,
            },
          })
        : route.fulfill({ status: 503, json: { error: 'offline' } }),
  );
  await page.goto('/app/');
  await expect(page.getByTestId('settings-error')).toContainText('Failed to load settings');
  await expect(page.getByTestId('app-shell')).toHaveCount(0);
  up = true;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByTestId('app-shell')).toBeVisible();
});
