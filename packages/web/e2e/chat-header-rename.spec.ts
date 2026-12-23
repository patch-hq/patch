import { test, expect } from '@playwright/test';
import { tabs } from './support/layout';

// spec/14 § Panes and tabs: a chat is renamed from its tab's right-click menu,
// and the tab's title follows. The rename POST is stubbed at the network edge,
// and the stub plays the rest of the server's part too: the renamed row it
// sends once the host has taken the name. Without that row the name is only
// on screen while the change waits to be sent, which is a matter of milliseconds.
const HARNESS = '/app/dev-harness.html?chat=chat_bus';

/** Each rename the server has answered, with the name it carried. */
let renames: Array<{ name: string | null }>;

test.describe('rename a chat from its tab', () => {
  test.beforeEach(async ({ page }) => {
    renames = [];
    await page.route('**/api/chats/*/rename', async (route) => {
      const chatId = new URL(route.request().url()).pathname.split('/')[3]!;
      const body = route.request().postDataJSON() as { name: string | null };
      await page.evaluate(
        ({ id, name }) =>
          (
            window as unknown as {
              __store: { getState(): { patchRow(id: string, patch: object): void } };
            }
          ).__store
            .getState()
            .patchRow(id, { name }),
        { id: chatId, name: body.name },
      );
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
      renames.push(body);
    });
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
    expect(renames).toEqual([]);
  });

  test('a new name renames the tab', async ({ page }) => {
    await page.goto(HARNESS);
    const tab = tabs(page).first();
    await tab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await page.getByTestId('prompt-input').fill('Bed Planner Rework');
    await page.keyboard.press('Enter');
    // The change has landed, so what shows is the server's row, not the change waiting to be sent.
    await expect.poll(() => renames).toEqual([{ name: 'Bed Planner Rework' }]);
    await expect(tab).toHaveText('Bed Planner Rework');
  });
});
