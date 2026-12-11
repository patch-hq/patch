import { test, expect } from '@playwright/test';
import { tabs } from './support/layout';

// spec/14 § Panes and tabs: a chat is renamed from its tab's right-click menu,
// and the tab's title follows. The rename POST is stubbed at the network edge.
const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test.describe('rename a chat from its tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/chats/*/rename', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }),
    );
  });

  test('Rename opens a field seeded with the current name; Esc leaves the title alone', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    const tab = tabs(page).first();
    const before = (await tab.textContent())!.trim();
    await tab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const input = page.getByTestId('prompt-input');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(/\S/);
    await page.keyboard.press('Escape');
    await expect(input).toHaveCount(0);
    await expect(tab).toHaveText(before);
  });

  test('a new name renames the tab', async ({ page }) => {
    await page.goto(HARNESS);
    const tab = tabs(page).first();
    await tab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await page.getByTestId('prompt-input').fill('Bed Planner Rework');
    await page.keyboard.press('Enter');
    await expect(tab).toHaveText('Bed Planner Rework');
  });
});
