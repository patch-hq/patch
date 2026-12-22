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
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect(groups(page)).toHaveCount(before + 1);
}

interface LayoutNode {
  type: 'group' | 'split';
  workspaceId?: string;
  children?: { node: LayoutNode }[];
}

interface Workspace {
  tabs: { id: string; ref: { kind: string; chatId?: string } }[];
  activeId: string;
}

/** What each group shows, in reading order: its active tab's ref as `kind`, or `chat:<id>` for a chat. */
export const shownByGroup = (page: Page): Promise<(string | null)[]> =>
  page.evaluate(() => {
    const store = (
      window as unknown as {
        __layoutStore: {
          getState(): { root: LayoutNode; workspaces: Record<string, Workspace> };
        };
      }
    ).__layoutStore;
    const { root, workspaces } = store.getState();
    const leaves = (n: LayoutNode): LayoutNode[] =>
      n.type === 'group' ? [n] : n.children!.flatMap((c) => leaves(c.node));
    return leaves(root).map((g) => {
      const w = workspaces[g.workspaceId!]!;
      const ref = w.tabs.find((t) => t.id === w.activeId)!.ref;
      return ref.kind === 'chat' ? `chat:${ref.chatId}` : ref.kind;
    });
  });

/** Add an empty new-chat group to the right with the New group button. */
export async function newGroup(page: Page): Promise<void> {
  const before = await groups(page).count();
  await page.getByTestId('new-group').click();
  await expect(groups(page)).toHaveCount(before + 1);
}

/** The tab on screen in the focused group; its text is what the chat or page is called. */
export const activeTab = (page: Page): Locator => page.locator('.tab-row-focused .pane-tab.active');

/**
 * Wait until the opened chat's composer has taken its automatic focus. It does so a
 * moment after the harness loads, and a spec that moves focus or the focused group
 * before then has it pulled back (to the composer, and to the chat's group).
 */
export const settleInitialFocus = (page: Page): Promise<void> =>
  expect(page.getByTestId('composer-input')).toBeFocused();
