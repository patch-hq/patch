import { test, expect } from '@playwright/test';
import { SERVER_INFO, settingsUrl, stubSettingsApi } from './settingsHarness.js';

// spec/14 § Server: Settings → Server names the machine holding the chats, the
// server's version and the size of its records; Move is not yet available.

test.describe('Settings → Server', () => {
  test.beforeEach(async ({ page }) => {
    await stubSettingsApi(page);
  });

  test('shows the machine, version, chat records and a disabled Move', async ({ page }) => {
    await page.goto(settingsUrl('server'));
    await expect(page.getByTestId('server-machine')).toContainText('Mac mini');
    await expect(page.getByTestId('server-version')).toContainText(SERVER_INFO.version);
    await expect(page.getByTestId('server-data')).toContainText('1.2 GB');
    await expect(page.getByTestId('server-data')).toContainText(SERVER_INFO.dataDir);
    await expect(page.getByRole('button', { name: 'Move' })).toBeDisabled();
  });

  test('states the version, the same at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(settingsUrl('server'));
    await expect(page.getByTestId('server-version')).toContainText(SERVER_INFO.version);
  });

  test('says so when the server is too old', async ({ page }) => {
    await page.route('**/api/server', (r) =>
      r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not found"}' }),
    );
    await page.goto(settingsUrl('server'));
    await expect(page.getByRole('alert')).toHaveText('This server is too old to show this.');
  });
});
