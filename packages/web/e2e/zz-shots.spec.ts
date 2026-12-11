import { test, expect } from '@playwright/test';
import { groups, openRowMenu, settleInitialFocus } from './support/layout';
const OUT =
  '/Users/Thomas.Chambers/projects/portfolio/projects/patch/design/tabs-one-selection/built';
test.use({ viewport: { width: 1600, height: 900 } });
test('shots', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/app/dev-harness.html?chat=chat_bus');
  await settleInitialFocus(page);
  await page.locator('[data-testid^="tab-new-"]').first().click();
  await page.getByRole('menuitem', { name: 'Files', exact: true }).click();
  await page.mouse.move(800, 5);
  await page.screenshot({ path: `${OUT}/a-one-group.png` });

  await openRowMenu(page, 'chat-row-chat_md');
  await page.getByText('Open in new group').click();
  await openRowMenu(page, 'chat-row-chat_table');
  await page.getByText('Open in new group').click();
  await expect(groups(page)).toHaveCount(3);
  await page.mouse.move(800, 5);
  await page.screenshot({ path: `${OUT}/b-three-groups.png` });

  await page.getByTestId('nav-jobs').click();
  await page.mouse.move(800, 5);
  await page.screenshot({ path: `${OUT}/c-click-jobs.png` });

  await openRowMenu(page, 'nav-jobs');
  await page.screenshot({ path: `${OUT}/d-context-menu.png` });
  await page.keyboard.press('Escape');

  await page.goto('/app/dev-harness.html?chat=chat_bus');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/app/dev-harness.html?chat=chat_bus');
  await settleInitialFocus(page);
  await page.locator('[data-testid^="tab-new-"]').first().click();
  await page.getByRole('menuitem', { name: 'Files', exact: true }).click();
  await page.getByTestId('chat-row-chat_md').click();
  await expect(page.getByTestId('nav-back')).toBeEnabled();
  await page.getByTestId('nav-back').click();
  await page.mouse.move(800, 5);
  await page.screenshot({ path: `${OUT}/e-after-back.png` });
});
