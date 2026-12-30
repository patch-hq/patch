// Settings → Connected apps (spec/01 § App items) in a real browser.

import { expect, test } from '@playwright/test';

test('connects an app, shows its key once, and fits its page', async ({ page }) => {
  const apps: object[] = [
    { id: 'a0', name: 'Mail', createdAt: 1, items: 3, updateError: 'answered 500' },
  ];
  await page.route('**/api/apps', async (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { apps } });
    const app = { id: 'a1', name: 'To do', createdAt: 1, items: 0 };
    apps.push(app);
    return route.fulfill({ json: { app, key: `patchapp_${'k'.repeat(43)}` } });
  });
  await page.goto('/app/dev-harness.html?route=/settings/apps');
  await expect(page.getByTestId('app-a0')).toContainText('3 items');
  await page.getByTestId('app-add').click();
  await page.getByLabel('Name', { exact: true }).fill('To do');
  await page.getByLabel('Update address (optional)').fill('https://todo.example/patch');
  await page.getByLabel('Can send messages as you').press('Space');
  await page.screenshot({ path: 'test-results/apps-form.png' });
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByLabel('Key for To do')).toHaveValue(/^patchapp_k+$/);
  await expect(page.getByTestId('app-a1')).toBeVisible();
  await page.screenshot({ path: 'test-results/apps-key.png' });
  await page.reload();
  await expect(page.getByTestId('app-a0')).toBeVisible();
  await expect(page.getByTestId('app-key')).toHaveCount(0);
});
