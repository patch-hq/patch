import { test, expect } from '@playwright/test';
import { groups, newGroup, tabs } from './support/layout';

// spec/14 § Groups and § Panes and tabs — the look: every group is a card with a
// Chrome-shaped tab row above its content, and a chat's content starts with the chat bar (tools that
// collapse to icons when the group is narrow).

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test('a lone chat is a tab row over the chat bar', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(HARNESS);
  await expect(groups(page)).toHaveCount(1);
  await expect(tabs(page)).toHaveCount(1);
  const content = page.locator('.group-content').first();
  await expect(content.getByTestId('chat-head')).toHaveCount(1);
  // Where the chat runs is the tab's tooltip, not text in the bar.
  await expect(tabs(page).first().locator('.pane-tab-title')).toHaveAttribute('title', /.+\n.+/);
  // The tab names the chat; the bar does not repeat it.
  await expect(tabs(page).first()).toHaveText(/\S/);
  await expect(page.getByTestId('chat-title')).toHaveCount(0);
});

test('New group ends only the top-right group’s tab row', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(HARNESS);
  await newGroup(page);
  await newGroup(page);
  await expect(page.getByTestId('new-group')).toHaveCount(1);
  const button = (await page.getByTestId('new-group').boundingBox())!;
  const last = (await groups(page).last().boundingBox())!;
  expect(button.x + button.width).toBeLessThanOrEqual(last.x + last.width);
  expect(button.x).toBeGreaterThan(last.x + last.width / 2);
});

test('at phone width the nav slot keeps the sidebar chevron, Back / Forward, the tab and + clear of each other', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(HARNESS);
  const box = async (loc: ReturnType<typeof page.locator>) => (await loc.first().boundingBox())!;
  const expand = await box(page.getByTestId('sidebar-expand'));
  const back = await box(page.getByTestId('nav-back'));
  const forward = await box(page.getByTestId('nav-forward'));
  const tab = await box(tabs(page));
  const plus = await box(page.locator('.tab-row .tab-plus'));
  expect(back.x).toBeGreaterThanOrEqual(expand.x + expand.width);
  expect(forward.x).toBeGreaterThanOrEqual(back.x + back.width);
  expect(tab.x).toBeGreaterThanOrEqual(forward.x + forward.width);
  expect(plus.x).toBeGreaterThanOrEqual(tab.x + tab.width);
  expect(plus.x + plus.width).toBeLessThanOrEqual(390);
  await expect(page.getByTestId('new-group')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
