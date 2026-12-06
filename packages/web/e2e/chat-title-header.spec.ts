import { test, expect } from '@playwright/test';

// The header owns the chat title; the pane's tab strip only appears once the
// pane holds more than one tab, and then the chat tab reads "Chat".

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('one tab: no strip, title and both title-row buttons in the header', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('chat-title')).toBeVisible();
    await expect(page.locator('.pane-tab-bar')).toHaveCount(0);
    await expect(page.getByTestId('action-open-window')).toBeVisible();
    await expect(page.getByTestId('action-zen')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('desktop-one-tab.png') });
  });

  test('a second tab brings the strip back, the chat tab reads "Chat"', async ({ page }) => {
    await page.goto(HARNESS);
    await page.getByTestId('nav-jobs').click({ button: 'middle' });
    const tabs = page.locator('.pane-tab');
    await expect(tabs).toHaveCount(2);
    await expect(tabs.first()).toHaveText('Chat');
    await page.screenshot({ path: test.info().outputPath('desktop-two-tabs.png') });
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the title gets the width; open-in-window and zen live in the menu', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('chat-title')).toBeVisible();
    await expect(page.locator('.pane-tab-bar')).toHaveCount(0);
    await expect(page.getByTestId('action-open-window')).toBeHidden();
    await expect(page.getByTestId('action-zen')).toBeHidden();
    const clipped = await page
      .getByTestId('chat-title')
      .evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(clipped).toBe(false);
    await page.screenshot({ path: test.info().outputPath('phone-one-tab.png') });

    await page.getByTestId('action-hamburger').click();
    await expect(page.getByTestId('hamburger-open-window')).toBeVisible();
    await page.getByTestId('hamburger-new-tab').click();
    await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
    await expect(page.locator('.pane-tab')).toHaveCount(2);
    await page.getByTestId('action-hamburger').click();
    await page.getByTestId('hamburger-zen').click();
    await expect(page.getByTestId('action-zen')).toBeVisible();
    await page.getByTestId('action-zen').click();
    await expect(page.getByTestId('chat-head-actions')).toBeVisible();
  });
});
