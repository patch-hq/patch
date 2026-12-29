import { test, expect, type Page } from '@playwright/test';
import { groups, openInNewTab, openRowMenu, panes, tabNamed, tabs } from './support/layout';

// spec/14 § Panes and tabs — the drop zones shown while dragging a tab (a tab dropped at an
// edge splits the group, joins a row between tabs), and the right-click and + menus, in a real browser (native drag-and-drop,
// hit testing, focus).

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

// Wide enough that three groups sit side by side.
test.use({ viewport: { width: 1800, height: 900 } });

/** Move the held pointer to (x, y) and nudge it once more: Chromium only
 *  delivers `dragover` to the element under a pointer that is moving. */
async function dragTo(page: Page, x: number, y: number): Promise<void> {
  await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.move(x + 1, y + 1);
  await page.mouse.move(x, y);
}

/** Press on `locator` and move off it, so the browser has started a drag. */
async function startDrag(page: Page, locator: ReturnType<Page['locator']>): Promise<void> {
  const b = (await locator.boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 40, b.y + b.height + 60, { steps: 4 });
}

test.describe('dragging a tab', () => {
  test('shows the edge zone under the pointer and splits the group on release', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await expect(page.locator('[data-testid^="drop-zones-"]')).toHaveCount(0);

    await startDrag(page, tabs(page).last());
    await expect(page.locator('[data-testid^="drop-zones-"]')).toHaveCount(1);

    const box = (await page.locator('.group-content').first().boundingBox())!;
    await dragTo(page, box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator('.drop-zone')).toHaveCount(0);
    await dragTo(page, box.x + box.width - 20, box.y + box.height / 2);
    await expect(page.getByTestId('drop-zone-right')).toHaveText('Split right');
    await page.mouse.up();

    await expect(panes(page)).toHaveCount(2);
    await expect(groups(page)).toHaveCount(1);
    await expect(page.locator('[data-testid^="drop-zones-"]')).toHaveCount(0);
    await expect(page.locator('.tab-pair .pane-tab')).toHaveCount(2);
    await expect(page.locator('.tab-pair .pane-tab').last()).toHaveText('Jobs');
  });

  test('a tab for a chat visited before splits the group on the right edge', async ({ page }) => {
    await page.goto(HARNESS);
    await page.getByTestId('chat-row-chat_md').click();
    await page.getByTestId('chat-row-chat_bus').click();
    await page.getByTestId('chat-row-chat_md').click({ button: 'middle' });
    await expect(tabs(page)).toHaveCount(2);

    await startDrag(page, tabs(page).last());
    const box = (await page.locator('.group-content').first().boundingBox())!;
    await dragTo(page, box.x + box.width - 20, box.y + box.height / 2);
    await page.mouse.up();

    await expect(panes(page)).toHaveCount(2);
    await expect(groups(page)).toHaveCount(1);
    await expect(page.locator('.tab-pair .pane-tab').last()).toHaveText('July Seasonal Food');
  });

  test('a sidebar page link dragged onto the right edge splits the group', async ({ page }) => {
    await page.goto(HARNESS);
    await startDrag(page, page.getByTestId('nav-jobs'));
    const box = (await page.locator('.group-content').first().boundingBox())!;
    await dragTo(page, box.x + box.width - 20, box.y + box.height / 2);
    await expect(page.getByTestId('drop-zone-right')).toHaveText('Split right');
    await page.mouse.up();

    await expect(panes(page)).toHaveCount(2);
    await expect(groups(page)).toHaveCount(1);
    await expect(page.locator('.tab-pair .pane-tab').last()).toHaveText('Jobs');
  });

  test('shows an insertion marker in the tab row', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await openInNewTab(page, 'nav-pads');
    await startDrag(page, tabs(page).last());
    const first = (await tabs(page).first().boundingBox())!;
    await dragTo(page, first.x + 40, first.y + first.height / 2);
    await expect(page.locator('.tab-drop-marker')).toHaveCount(1);
    await page.mouse.up();
    await expect(page.locator('.tab-drop-marker')).toHaveCount(0);
  });
});

test.describe('menus', () => {
  test('a sidebar row menu offers Open, Open in new tab, Open in new group and Open in new window', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await openRowMenu(page, 'chat-row-chat_md');
    const items = await page.getByRole('menu').getByRole('menuitem').allTextContents();
    expect(items.slice(0, 4)).toEqual([
      'Open',
      'Open in new tab',
      'Open in new group',
      'Open in new window',
    ]);
    await page.getByRole('menuitem', { name: 'Open', exact: true }).click();
    await expect(groups(page)).toHaveCount(1);
    await expect(tabs(page)).toHaveCount(1);
    await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
  });

  test('a tab’s menu renames a chat, opens it in a window and closes others', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await openInNewTab(page, 'nav-pads');
    await tabs(page).first().click({ button: 'right' });
    expect(await page.getByRole('menu').getByRole('menuitem').allTextContents()).toEqual([
      'Rename',
      'Split right',
      'Split down',
      'Open in new window',
      'Close group',
      'Close other tabs',
    ]);
    await page.keyboard.press('Escape');

    await tabs(page).last().click({ button: 'right' });
    expect(await page.getByRole('menu').getByRole('menuitem').allTextContents()).toEqual([
      'Split right',
      'Split down',
      'Move to new group',
      'Open in new window',
      'Close tab',
      'Close other tabs',
    ]);
    await page.getByRole('menuitem', { name: 'Close other tabs' }).click();
    // The subject tab is permanent: it stays beside the tab the menu was opened on.
    await expect(tabs(page)).toHaveCount(2);
    await expect(tabNamed(page, 'Pads')).toHaveCount(1);
  });

  test('the + menu is searchable and groups this chat’s things and pages', async ({ page }) => {
    await page.goto(HARNESS);
    await page.locator('[data-testid^="tab-new-"]').first().click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('searchbox')).toBeFocused();
    await expect(menu.locator('.context-menu-section').last()).toHaveText('Pages');
    await expect(menu.locator('.context-menu-section')).toHaveCount(2);
    for (const label of ['Browser', 'Pads', 'Jobs', 'Settings'])
      await expect(menu.getByRole('menuitem', { name: label, exact: true })).toBeVisible();

    await page.keyboard.type('brow');
    const names = await menu.getByRole('menuitem').allTextContents();
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((n) => /brow/i.test(n))).toBe(true);

    await menu.getByRole('menuitem').first().click();
    await expect(tabs(page)).toHaveCount(2);
  });

  test('the + menu opens a new chat as a tab of the group', async ({ page }) => {
    await page.goto(HARNESS);
    await page.locator('[data-testid^="tab-new-"]').first().click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem').first()).toHaveText('New chat');
    await menu.getByRole('menuitem', { name: 'New chat', exact: true }).click();
    await expect(tabs(page)).toHaveCount(2);
    await expect(tabNamed(page, 'New chat')).toHaveCount(1);
    await expect(groups(page)).toHaveCount(1);
  });
});
