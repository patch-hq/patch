import { test, expect } from '@playwright/test';

// Zen mode: one chat, nothing else. ⌘. enters it from an open chat; the sidebar,
// the tab row, the chat bar and the composer pickers are gone; the transcript and
// the composer text box stay. Leaving brings it all back.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test.describe('zen mode', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('hides everything but the chat and the box to answer it', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();
    await expect(page.getByTestId('chat-head-actions')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(1);
    await page.screenshot({ path: test.info().outputPath('normal.png') });

    await page.keyboard.press('ControlOrMeta+.');
    await expect(page.getByTestId('sidebar')).toHaveCount(0);
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.getByTestId('chat-head-actions')).toBeHidden();
    await expect(page.getByTestId('permission-mode')).toBeHidden();
    await expect(page.getByTestId('composer-input')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('zen.png') });

    await page.keyboard.press('ControlOrMeta+.');
    await expect(page.getByTestId('sidebar')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(1);
    await expect(page.getByTestId('permission-mode')).toBeVisible();
  });

  test('Escape leaves it too', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('chat-head-actions')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+.');
    await expect(page.getByTestId('sidebar')).toHaveCount(0);
    // The cursor is in the message box of a chat that is running: Escape leaves zen, not the turn.
    await expect(page.getByTestId('composer-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sidebar')).toBeVisible();
  });
});
