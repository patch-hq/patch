import { test, expect } from '@playwright/test';
import {
  groups,
  openRowMenu,
  settleInitialFocus,
  shownByGroup,
  tabNamed,
  tabs,
} from './support/layout';

// docs/plans/tabs-workspaces.md: each subject has one workspace, shown by at most one group.
// A click swaps and parks, a click on a chat another group shows focuses that group, archiving
// swaps and discards, a reload restores, and a v3 payload boots as v4.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test('clicking a chat swaps the group and parks what it showed, tabs and all', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('nav-jobs').click({ button: 'middle' });
  await expect(tabs(page)).toHaveCount(2);

  await page.getByTestId('chat-row-chat_md').click();
  await expect(tabs(page)).toHaveCount(1);
  expect(await shownByGroup(page)).toEqual(['chat:chat_md']);

  await page.getByTestId('chat-row-chat_bus').click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true');
});

test('clicking a chat another group shows focuses that group', async ({ page }) => {
  await page.goto(HARNESS);
  await settleInitialFocus(page);
  await openRowMenu(page, 'chat-row-chat_md');
  await page.getByText('Open in new group').click();
  await expect(groups(page)).toHaveCount(2);
  await expect(groups(page).last()).toHaveAttribute('data-focused', 'true');

  await page.getByTestId('chat-row-chat_bus').click();
  await expect(groups(page)).toHaveCount(2);
  await expect(groups(page).first()).toHaveAttribute('data-focused', 'true');
  expect(await shownByGroup(page)).toEqual(['chat:chat_bus', 'chat:chat_md']);
});

test('a chat shown twice is impossible: Open in new group on a shown chat focuses it', async ({
  page,
}) => {
  await page.goto(HARNESS);
  await openRowMenu(page, 'chat-row-chat_bus');
  await page.getByText('Open in new group').click();
  await expect(groups(page)).toHaveCount(1);
});

test('archiving the shown chat swaps the group to the next chat and discards its workspace', async ({
  page,
}) => {
  await page.goto(HARNESS);
  await settleInitialFocus(page);
  await page.getByTestId('nav-jobs').click({ button: 'middle' });
  await openRowMenu(page, 'chat-row-chat_bus');
  await page.getByRole('menuitem', { name: /archive/i }).click();

  await expect(groups(page)).toHaveCount(1);
  expect(await shownByGroup(page)).not.toContain('chat:chat_bus');
  const ids = await page.evaluate(() =>
    Object.values(
      (
        window as unknown as {
          __layoutStore: {
            getState(): { workspaces: Record<string, { subject: { chatId?: string } }> };
          };
        }
      ).__layoutStore.getState().workspaces,
    ).map((w) => w.subject.chatId),
  );
  expect(ids).not.toContain('chat_bus');
});

test('the layout survives a reload with its parked tabs', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('nav-jobs').click({ button: 'middle' });
  await page.getByTestId('chat-row-chat_md').click();
  await expect(tabs(page)).toHaveCount(1);
  await page.reload();
  await expect(tabs(page)).toHaveCount(2);
});
