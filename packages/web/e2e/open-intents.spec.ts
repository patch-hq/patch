import { test, expect } from '@playwright/test';
import { groups, tabNamed, tabs } from './support/layout';

// How a click decides where something opens: plain → this tab, middle → a new tab,
// ⌘/Ctrl → a window; something already open is focused, never duplicated.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test('a plain click replaces the active tab’s page', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('chat-row-chat_md').click();
  await expect(tabs(page)).toHaveCount(1);
  await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
});

test('a middle click opens a new tab after the active one', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('chat-row-chat_md').click({ button: 'middle' });
  await expect(tabs(page)).toHaveCount(2);
  await expect(groups(page)).toHaveCount(1);
});

test('⌘-click opens a window of its own', async ({ page }) => {
  await page.goto(HARNESS);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByTestId('chat-row-chat_md').click({ modifiers: ['Meta'] }),
  ]);
  expect(new URL(popup.url()).pathname).toBe('/app/chats/chat_md');
  await expect(tabs(page)).toHaveCount(1);
  await popup.close();
});

test('opening a chat that is already open focuses its tab', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('chat-row-chat_md').click({ button: 'middle' });
  await tabs(page).first().click();
  await page.getByTestId('chat-row-chat_md').click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(tabNamed(page, 'July Seasonal Food')).toHaveAttribute('aria-selected', 'true');
});

test('opening to the side again from the left group reuses the group beside', async ({ page }) => {
  await page.goto(HARNESS);
  const side = async (row: string): Promise<void> => {
    await page.getByTestId(row).scrollIntoViewIfNeeded();
    await page.getByTestId(row).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open to the side' }).click();
  };
  await side('chat-row-chat_md');
  await expect(groups(page)).toHaveCount(2);

  await tabs(page).first().click();
  await side('chat-row-chat_table');
  await expect(groups(page)).toHaveCount(2);
  await expect(groups(page).last().locator('.pane-tab')).toHaveText(/Tea prices/);
});
