import { test, expect } from '@playwright/test';
import { serverAppliesPersonChanges } from './support/personChanges.js';

// spec/04 § Lifecycle — archiving the chat you are reading takes it off the
// active list AND moves you on to the next row; archiving from the row chip
// removes the row at once, with no held row and no Undo chip. Real browser, real Sidebar +
// ChatRoute (dev harness, no backend), so this proves the list the user sees is
// the list the navigation walks. The archive POST is stubbed at the network
// edge, and the row change the server would broadcast is applied to the harness store.
const HARNESS = '/app/dev-harness.html';

test.describe('archiving the open chat', () => {
  test.beforeEach(async ({ page }) => {
    await serverAppliesPersonChanges(page);
  });

  test('drops the row and opens the next chat in the list', async ({ page }) => {
    await page.goto(HARNESS);
    // The drawn order of the active list, top to bottom.
    const ids = await page
      .locator('.sb-folder [data-testid^="chat-row-"]')
      .evaluateAll((els) =>
        els.map((el) => el.getAttribute('data-testid')!.replace('chat-row-', '')),
      );
    expect(ids.length).toBeGreaterThan(1);
    const [open, next] = ids as [string, string];

    await page.goto(`${HARNESS}?chat=${open}`);
    await expect(page.getByTestId(`chat-row-${open}`)).toHaveClass(/active/);

    await page.getByTestId('action-archive').click();

    // Gone from the active list…
    await expect(page.getByTestId(`chat-row-${open}`)).toHaveCount(0);
    // …and the next row down is the one now open.
    await expect(page.getByTestId(`chat-row-${next}`)).toHaveClass(/active/);
  });

  test('the row chip removes the row at once, with no undo chip', async ({ page }) => {
    await page.goto(HARNESS);
    const ids = await page
      .locator('.sb-folder [data-testid^="chat-row-"]')
      .evaluateAll((els) =>
        els.map((el) => el.getAttribute('data-testid')!.replace('chat-row-', '')),
      );
    expect(ids.length).toBeGreaterThan(0);
    const chatId = ids[0] as string;

    const row = page.locator(`.sb-folder [data-testid="chat-row-${chatId}"]`);
    await row.hover();
    await page.getByTestId(`archive-btn-${chatId}`).click();

    await expect(row).toHaveCount(0);
    await expect(page.getByTestId(`undo-archive-btn-${chatId}`)).toHaveCount(0);
  });
});
