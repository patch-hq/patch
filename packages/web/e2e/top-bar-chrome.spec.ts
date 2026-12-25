import { test, expect } from '@playwright/test';
import { tabs } from './support/layout';

// The app's top row: Back / Forward in the sidebar brand row, and what they do. Which
// element holds which control is settled in jsdom (src/__tests__/topBarChrome.test.tsx).
const HARNESS = '/app/dev-harness.html?chat=thread_manager';

test.describe('Back / Forward', () => {
  test('sit in the sidebar brand row beside the bell, one set', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.locator('.sb-brand [data-testid="nav-history"]')).toHaveCount(1);
    await expect(page.getByTestId('nav-history')).toHaveCount(1);
    const bell = (await page.getByTestId('notif-bell').boundingBox())!;
    const nav = (await page.getByTestId('nav-history').boundingBox())!;
    expect(nav.x).toBeGreaterThanOrEqual(bell.x + bell.width);
  });

  test('Back returns to the previous selection, Forward undoes it', async ({ page }) => {
    await page.goto(HARNESS);
    const tab = tabs(page).first();
    await expect(tab).toContainText('Manager');
    await page.getByTestId('chat-row-chat_bus').click();
    await expect(tab).not.toContainText('Manager');
    await expect(page.getByTestId('nav-back')).toBeEnabled();
    await page.getByTestId('nav-back').click();
    await expect(tab).toContainText('Manager');
    await expect(page.getByTestId('nav-forward')).toBeEnabled();
    await page.getByTestId('nav-forward').click();
    await expect(tab).not.toContainText('Manager');
  });
});
