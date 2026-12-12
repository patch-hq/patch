import { test, expect } from '@playwright/test';

// A Patch tool's description is edited in Settings → Prompts: the Tools panel links to the tool's
// entry, and says when it has been edited.

const HARNESS = '/app/dev-harness.html?chat=chat_md';

test('the Tools panel links a Patch tool to its entry in Prompts', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('action-more').click();
  await page.getByTestId('head-menu-tools').click();

  await expect(page.getByTestId('tool-prompt-input-patch_peek')).toHaveCount(0);
  await expect(page.getByTestId('tool-prompt-edited-patch_peek')).toHaveCount(0);
  await page.getByTestId('tool-prompt-edit-patch_peek').click();

  await expect(page.getByTestId('settings-prompts-page')).toBeVisible();
  const row = page.getByTestId('prompt-tool.patch_peek');
  await expect(row).toHaveAttribute('aria-current', 'location');
  await expect(row).toBeInViewport();
});
