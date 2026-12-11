import { test, expect } from '@playwright/test';
import { tabs } from './support/layout';

// The chat bar's Browser button opens the chat's browser tab beside the chat's own;
// pressed again while that tab is open but hidden, it focuses it rather than opening another.

test('the Browser button opens the chat’s browser tab and focuses it again', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_bus');
  const button = page.getByTestId('chat-tool-browser');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(tabs(page)).toHaveCount(1);

  await button.click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(page.locator('.pane-tab.active')).toContainText('Browser');

  await tabs(page).first().click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await button.click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(page.locator('.pane-tab.active')).toContainText('Browser');
});
