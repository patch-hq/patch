import { expect, type Locator, type Page } from '@playwright/test';

/** Every tab button of every group (the sidebar's own Chats/Batch switch is also a tab, so scope to tab rows). */
export const tabs = (page: Page): Locator => page.locator('[data-testid^="tab-row-"] .pane-tab');

/** The groups of the layout, in reading order. */
export const groups = (page: Page): Locator => page.locator('.group-view');

/** The tab whose title contains `name`. */
export const tabNamed = (page: Page, name: string | RegExp): Locator =>
  page.locator('.pane-tab', { hasText: name });

/** The data-testid of each tab, in order: tab ids are opaque, so this is how a spec tracks identity. */
export const tabIds = (page: Page): Promise<(string | null)[]> =>
  tabs(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));

/** Open a page in a tab of its own from the sidebar: middle-click is the "new tab" gesture. */
export async function openInNewTab(page: Page, navTestId: string): Promise<void> {
  const before = await tabs(page).count();
  await page.getByTestId(navTestId).click({ button: 'middle' });
  await expect(tabs(page)).toHaveCount(before + 1);
}

/** Right-click a sidebar row and wait for its context menu (scrolled into view first, so the menu is not closed by a late scroll). */
export async function openRowMenu(page: Page, testId: string): Promise<void> {
  const row = page.getByTestId(testId);
  await row.scrollIntoViewIfNeeded();
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  await row.click({ button: 'right' });
  await page.locator('[role="menu"]').waitFor({ state: 'visible' });
}

/** Split the focused tab to the right with ⌘\ and wait for the second group. */
export async function splitRight(page: Page): Promise<void> {
  const before = await groups(page).count();
  await page.keyboard.press('Meta+Backslash');
  await expect(groups(page)).toHaveCount(before + 1);
}
