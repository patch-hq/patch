import { test, expect } from '@playwright/test';

// The Manager chat (spec/06 § Auto manager): the chat always works; one toggle,
// Auto manager, turns its sweeps off; it sits with the Manager's other options
// on Settings → Manager, behind the cog in the chat bar.

test.describe('Manager chat — Auto manager', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/manager/finished', (r) =>
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ waiting: 0, sending: 0, lastSent: null }),
      }),
    );
  });

  test('the cog opens the settings with Auto manager; off disables it', async ({ page }) => {
    const sent: unknown[] = [];
    await page.route('**/api/chats/thread_manager/disable', (r) => {
      sent.push(r.request().postDataJSON());
      return r.fulfill({ contentType: 'application/json', body: '{}' });
    });
    await page.goto('/app/dev-harness.html?chat=thread_manager');
    await expect(page.getByTestId('manager-bar')).toHaveCount(0);

    await page.getByTestId('action-manager-settings').click();
    const auto = page.getByTestId('manager-auto');
    await expect(auto).toBeChecked();
    await page.screenshot({ path: 'test-results/manager-settings.png' });
    await auto.uncheck({ force: true });
    await expect.poll(() => sent).toEqual([{ disabled: true }]);
    await expect(auto).not.toBeChecked();
  });

  test('the header menu no longer carries Disable for the Manager', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=thread_manager');
    await page.getByTestId('action-more').click();
    await expect(page.getByTestId('head-menu-disable')).toHaveCount(0);
  });
});
