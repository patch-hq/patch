import { test, expect } from '@playwright/test';
import { stubSettingsApi } from './settingsHarness.js';

// Settings → Bug reports: automatic GitHub issue filing (off by default), and the
// way to Report a problem, in a real browser.

test('bug reports: off by default, switch on, and on to Report a problem', async ({ page }) => {
  await stubSettingsApi(page, {});
  let enabled = false;
  await page.route('**/api/issue-reporting', async (r) => {
    if (r.request().method() === 'PUT') {
      enabled = (r.request().postDataJSON() as { enabled: boolean }).enabled;
    }
    await r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        enabled,
        repo: 'patch-hq/patch',
        tokenConfigured: true,
        pending: 0,
        filed: 3,
        lastError: null,
      }),
    });
  });
  await page.goto('/app/dev-harness.html?route=/settings/bugs');
  const toggle = page.getByTestId('issue-reporting-toggle');
  await expect(toggle).not.toBeChecked();
  if (process.env['PATCH_SHOT']) {
    await page.screenshot({ path: `${process.env['PATCH_SHOT']}/bug-reports-off.png` });
  }
  await toggle.click({ force: true });
  await expect(toggle).toBeChecked();
  expect(enabled).toBe(true);

  await page.getByTestId('bug-open').click();
  await expect(page.getByTestId('settings-report')).toBeVisible();
});
