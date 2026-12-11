import { test, expect } from '@playwright/test';
import { groups, openInNewTab, splitRight, tabNamed, tabs } from './support/layout';

// Each tab has its own history: opening in a tab pushes, Back and Forward in the top bar
// step through it, and opening after Back drops what was forward.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test('back and forward step through one tab’s history', async ({ page }) => {
  await page.goto(HARNESS);
  await expect(tabs(page)).toHaveCount(1);
  const first = await tabs(page).first().innerText();
  await expect(page.getByTestId('nav-back')).toBeDisabled();

  await page.getByTestId('chat-row-chat_md').click();
  await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
  await expect(tabs(page)).toHaveCount(1);

  await page.getByTestId('nav-back').click();
  await expect(tabs(page).first()).toHaveText(first);
  await expect(page.getByTestId('nav-back')).toBeDisabled();

  await page.getByTestId('nav-forward').click();
  await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
  await expect(page.getByTestId('nav-forward')).toBeDisabled();
});

test('opening after Back drops the forward history', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('chat-row-chat_md').click();
  await page.getByTestId('nav-back').click();
  await expect(page.getByTestId('nav-forward')).toBeEnabled();

  await page.getByTestId('chat-row-chat_table').click();
  await expect(tabNamed(page, 'Tea prices')).toHaveCount(1);
  await expect(page.getByTestId('nav-forward')).toBeDisabled();
});

test('tabs keep separate histories', async ({ page }) => {
  await page.goto(HARNESS);
  await page.getByTestId('chat-row-chat_md').click();
  await expect(page.getByTestId('nav-back')).toBeEnabled();

  await openInNewTab(page, 'nav-jobs');
  await expect(page.getByTestId('nav-back')).toBeDisabled();

  await tabs(page).first().click();
  await expect(page.getByTestId('nav-back')).toBeEnabled();
});

test('Back pressed in the first group’s row steps the focused group, not the first', async ({
  page,
}) => {
  await page.goto(HARNESS);
  await splitRight(page);
  await page.getByTestId('chat-row-chat_md').click();
  const second = groups(page).nth(1);
  await expect(second.locator('.pane-tab.active')).toContainText('July Seasonal Food');

  await page.getByTestId('nav-back').click();
  await expect(second.locator('.pane-tab.active')).not.toContainText('July Seasonal Food');
  await expect(second).toHaveAttribute('data-focused', 'true');
});
