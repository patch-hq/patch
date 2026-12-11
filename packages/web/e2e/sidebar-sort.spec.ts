import { test, expect } from '@playwright/test';

// Sidebar ordering is chosen from the list options menu above the chat list,
// project ordering from Settings → Chats, and both stick across reloads.
const HARNESS = '/app/dev-harness.html';

test('sort menu shows the current order and persists a pick', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('list-options-trigger').click();
  await expect(page.getByTestId('sidebar-chat-sort-recent')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(page.getByTestId('sidebar-chat-sort-name')).toBeVisible();
  await page.getByTestId('sidebar-chat-sort-name').click();
  await page.reload();
  await expect(page.getByTestId('list-options-trigger')).toContainText('Name');
  await page.getByTestId('list-options-trigger').click();
  await expect(page.getByTestId('sidebar-chat-sort-name')).toHaveAttribute('aria-checked', 'true');
});
