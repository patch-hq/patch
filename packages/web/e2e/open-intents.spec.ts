import { test, expect } from '@playwright/test';
import { groups, openRowMenu, tabNamed, tabs } from './support/layout';

// How a click decides where something opens (spec/14 § Opening things): plain → the
// subject's workspace in the focused group, middle → Add to this group, ⌘/Ctrl → a
// window; a subject some group already shows is focused, never shown twice.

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

test('opening a chat that a group already shows focuses that group', async ({ page }) => {
  await page.goto(HARNESS);
  await openRowMenu(page, 'chat-row-chat_md');
  await page.getByRole('menuitem', { name: 'Open in new group' }).click();
  await expect(groups(page)).toHaveCount(2);

  await tabs(page).first().click();
  await expect(groups(page).first()).toHaveAttribute('data-focused', 'true');
  await page.getByTestId('chat-row-chat_md').click();
  await expect(groups(page)).toHaveCount(2);
  await expect(groups(page).last()).toHaveAttribute('data-focused', 'true');
  await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
});

test('open in new group from the left group puts the new group right beside it', async ({
  page,
}) => {
  await page.goto(HARNESS);
  const inNewGroup = async (row: string): Promise<void> => {
    await openRowMenu(page, row);
    await page.getByRole('menuitem', { name: 'Open in new group' }).click();
  };
  await inNewGroup('chat-row-chat_md');
  await expect(groups(page)).toHaveCount(2);

  await tabs(page).first().click();
  await inNewGroup('chat-row-chat_table');
  await expect(groups(page)).toHaveCount(3);
  await expect(groups(page).nth(1).locator('.pane-tab')).toHaveText(/Tea prices/);
  await expect(groups(page).last().locator('.pane-tab')).toHaveText(/July Seasonal Food/);
});
