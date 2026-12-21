import { test, expect } from '@playwright/test';

// The Manager chat (spec/06 § Auto manager): the chat always works; one toggle,
// Auto manager, turns its sweeps off; its options sit in a collapsed panel at
// the top, the same rows as Settings → Manager.

test.describe('Manager chat — Auto manager', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/manager/home', (r) =>
      r.fulfill({ contentType: 'application/json', body: JSON.stringify({ hostId: 'd1' }) }),
    );
    await page.route('**/api/manager/finished', (r) =>
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ waiting: 0, sending: 0, lastSent: null }),
      }),
    );
  });

  test('Auto manager off keeps the composer; the options panel is collapsed until opened', async ({
    page,
  }) => {
    const sent: unknown[] = [];
    await page.route('**/api/chats/thread_manager/disable', (r) => {
      sent.push(r.request().postDataJSON());
      return r.fulfill({ contentType: 'application/json', body: '{}' });
    });
    await page.goto('/app/dev-harness.html?chat=thread_manager');

    const auto = page.getByTestId('manager-auto');
    await expect(auto).toBeChecked();
    await expect(page.getByTestId('manager-options-panel')).toHaveCount(0);

    await auto.uncheck({ force: true });
    await expect.poll(() => sent).toEqual([{ disabled: true }]);
    await expect(auto).not.toBeChecked();
    await expect(page.getByTestId('composer')).toBeVisible();
    await expect(page.getByTestId('composer-readonly')).toHaveCount(0);

    await page.getByTestId('manager-options-toggle').click();
    const panel = page.getByTestId('manager-options-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('prompt-agent.manager-prompt')).toBeVisible();
    await expect(panel.getByTestId('special-thread-model')).toBeVisible();
    await page.screenshot({ path: 'test-results/manager-options-open.png' });

    await page.getByTestId('manager-options-toggle').click();
    await expect(panel).toHaveCount(0);
  });

  test('the header menu no longer carries Disable for the Manager', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=thread_manager');
    await page.getByTestId('action-more').click();
    await expect(page.getByTestId('head-menu-disable')).toHaveCount(0);
  });
});
