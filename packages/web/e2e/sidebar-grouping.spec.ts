import { test, expect } from '@playwright/test';
import { chooseListOption } from './sidebarView';

// The sidebar groups chats by project (default) or by status, from the list
// options menu; the choice sticks across reloads.
const HARNESS = '/app/dev-harness.html';

test('grouping menu regroups the list under status headings and persists', async ({ page }) => {
  await page.goto(HARNESS);
  await expect(page.getByTestId('list-options-trigger')).toContainText('Project');
  await chooseListOption(page, 'grouping', 'status');
  await expect(page.locator('[data-testid^="status-section-status:"]').first()).toBeVisible();
  await expect(page.locator('[data-testid^="folder-collapse-"]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="row-project-"]').first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('list-options-trigger')).toContainText('Status');
  await chooseListOption(page, 'grouping', 'project');
  await expect(page.locator('[data-testid^="folder-collapse-"]').first()).toBeVisible();
});
