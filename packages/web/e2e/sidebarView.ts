// The sidebar's one view switch (spec/14 § Sidebar 1b): a pill that opens a
// pop-up of exclusive options. It replaced the Chats/Batch tabs, the state
// filter and the Needs attention toggle.
import type { Locator, Page } from '@playwright/test';

export type SidebarViewOption = 'all' | 'unread' | 'working' | 'waiting' | 'failed' | 'batch';

/** Open the view pop-up and pick one option. */
export async function chooseSidebarView(page: Page, view: SidebarViewOption): Promise<void> {
  await page.getByTestId('sidebar-view-trigger').click();
  await page.getByTestId(`sidebar-view-option-${view}`).click();
}

/** Open the view pop-up and return the put-away entry for `kind` (Hidden, Archived, Snoozed, Deleted, Automations). */
export async function putAwayEntry(page: Page, kind: string): Promise<Locator> {
  if (!(await page.getByTestId('sidebar-view-popup').isVisible())) {
    await page.getByTestId('sidebar-view-trigger').click();
  }
  return page.getByTestId(`put-away-${kind}`);
}

/** Open the list options menu (grouping and sort) and pick one entry. */
export async function chooseListOption(
  page: Page,
  group: 'grouping' | 'chat-sort',
  value: string,
): Promise<void> {
  await page.getByTestId('list-options-trigger').click();
  await page.getByTestId(`sidebar-${group}-${value}`).click();
}

/** The sidebar's search field, opened from the New chat row if it is not already. */
export async function searchField(page: Page): Promise<Locator> {
  const field = page.getByTestId('chat-search');
  if (!(await field.isVisible())) await page.getByTestId('sb-search-open').click();
  return field;
}
