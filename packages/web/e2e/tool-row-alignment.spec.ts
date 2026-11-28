import { test, expect } from '@playwright/test';

// Todoist: "patch alignment has broken". A tool row is the one white box, and its
// left edge sits on the prose edge above and below it.
test('tool box aligns with the prose edge', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_tools');
  const prose = page.locator('.msg-assistant .content').first();
  const summary = page.locator('.tool-call').first();
  await expect(prose).toBeVisible();
  await expect(summary).toBeVisible();
  const [p, s] = await Promise.all([prose.boundingBox(), summary.boundingBox()]);
  expect(Math.abs(s!.x - p!.x)).toBeLessThanOrEqual(1);
});
