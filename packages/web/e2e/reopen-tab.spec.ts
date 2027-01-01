import { test, expect } from '@playwright/test';
import { groups, openInNewTab, tabs } from './support/layout';

// spec/14 § Panes and tabs, Keyboard: new tab, close and reopen, pressed for real with the
// cursor in the composer. Playwright's Chromium hands the page these chords, as the desktop app does.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test('a closed tab comes back in its place, and a closed group with its tabs', async ({ page }) => {
  await page.goto(HARNESS);
  await openInNewTab(page, 'nav-jobs');
  await expect(tabs(page)).toHaveCount(2);
  const row = await tabs(page).allTextContents();

  await page.keyboard.press('ControlOrMeta+w');
  await expect(tabs(page)).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+Shift+t');
  await expect(tabs(page)).toHaveText(row);

  await page.keyboard.press('ControlOrMeta+1');
  await page.keyboard.press('ControlOrMeta+w');
  await expect(tabs(page)).toHaveCount(1);
  await page.reload();
  await expect(tabs(page)).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+Shift+t');
  await expect(groups(page)).toHaveCount(1);
  await expect(tabs(page)).toHaveText(row);
});

test('the new tab chord adds a new chat to the row', async ({ page }) => {
  await page.goto(HARNESS);
  await expect(tabs(page)).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+t');
  await expect(tabs(page)).toHaveCount(2);
  await expect(groups(page)).toHaveCount(1);
});
