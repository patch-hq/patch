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
    // The new name is drawn from the outbox only until the request is answered; after that it has to
    // come from the chat's row, which the harness has no server to update. So the answer is held, and
    // the row is updated as the server's update would, before it is given.
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route('**/api/chats/chat_bus/rename', async (route) => {
      await held;
      await page.evaluate(
        (name) => {
          const { __store } = window as unknown as {
            __store: { getState(): { patchRow(id: string, patch: { name: string }): void } };
          };
          __store.getState().patchRow('chat_bus', { name });
        },
        (route.request().postDataJSON() as { name: string }).name,
      );
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });
    await page.goto(HARNESS);
    const tab = tabs(page).first();
    await tab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await page.getByTestId('prompt-input').fill('Bed Planner Rework');
    await page.keyboard.press('Enter');
    // Shown at once, while the request is still out.
    await expect(tab).toHaveText('Bed Planner Rework');
    answer();
    await page.waitForFunction(
      () => (window as unknown as { __outbox: { list(): unknown[] } }).__outbox.list().length === 0,
    );
    await expect(tab).toHaveText('Bed Planner Rework');
  });
});
