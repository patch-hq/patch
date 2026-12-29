import { test, expect } from '@playwright/test';
import {
  groups,
  newGroup,
  openInNewTab,
  openRowMenu,
  settleInitialFocus,
  shownByGroup,
  panes,
  shownByPane,
  splitRight,
  tabIds,
  tabNamed,
  tabs,
} from './support/layout';

// spec/14 § Panes and tabs — real-browser e2e for what needs actual pointer,
// DataTransfer and localStorage behaviour: opening with each intent, dragging
// tabs (reorder, to another group, onto an edge), dragging a divider, persistence
// across a reload, and the keyboard.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test.describe('opening', () => {
  test('a sidebar click swaps the group to that chat; middle-click adds a tab', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await expect(tabs(page)).toHaveCount(1);
    await expect(groups(page)).toHaveCount(1);

    await page.getByTestId('chat-row-chat_md').click();
    await expect(tabs(page)).toHaveCount(1);
    await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
    await expect(page.getByTestId('chat-row-chat_md')).toHaveClass(/active/);

    await page.getByTestId('chat-row-chat_table').click({ button: 'middle' });
    await expect(tabs(page)).toHaveCount(2);
    await expect(groups(page)).toHaveCount(1);
  });

  test('a page shown in another group is focused rather than shown twice', async ({ page }) => {
    await page.goto(HARNESS);
    await settleInitialFocus(page);
    await page.getByTestId('nav-jobs').click();
    await newGroup(page);
    await expect(groups(page).last()).toHaveAttribute('data-focused', 'true');

    await page.getByTestId('nav-jobs').click();
    await expect(groups(page)).toHaveCount(2);
    await expect(groups(page).first()).toHaveAttribute('data-focused', 'true');
    expect(await shownByGroup(page)).toEqual(['jobs', 'newChat']);
  });

  test('right-click → Open in new group shows the chat in a group beside the focused one', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await settleInitialFocus(page);
    await openRowMenu(page, 'chat-row-chat_md');
    await page.getByText('Open in new group').click();
    await expect(groups(page)).toHaveCount(2);
    await expect(page.locator('.group-view[data-focused="true"]').locator('.pane-tab')).toHaveText(
      /July Seasonal Food/,
    );
  });

  test('right-click → Open in new tab adds a tab after the active one', async ({ page }) => {
    await page.goto(HARNESS);
    await openRowMenu(page, 'chat-row-chat_md');
    await page.getByText('Open in new tab').click();
    await expect(tabs(page)).toHaveCount(2);
    await expect(groups(page)).toHaveCount(1);
  });

  test('right-click → Open in new window pops a real window of that chat', async ({ page }) => {
    await page.goto(HARNESS);
    await openRowMenu(page, 'chat-row-chat_md');
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByText('Open in new window').click(),
    ]);
    const url = new URL(popup.url());
    expect(url.pathname).toBe('/app/chats/chat_md');
    expect(url.searchParams.get('tabWindow')).toBe('1');
    await popup.close();
  });
});

test.describe('drag and drop', () => {
  test('dragging a tab reorders it within the row', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await openInNewTab(page, 'nav-pads');
    const before = await tabIds(page);

    await tabs(page)
      .nth(2)
      .dragTo(tabs(page).nth(1), { targetPosition: { x: 2, y: 10 } });

    expect(await tabIds(page)).toEqual([before[0], before[2], before[1]]);
  });

  test('dragging forward onto the right half of the next tab lands after it', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await openInNewTab(page, 'nav-pads');
    const ids = await tabIds(page);

    const last = (await tabs(page).nth(2).boundingBox())!;
    await tabs(page)
      .nth(1)
      .dragTo(tabs(page).nth(2), { targetPosition: { x: last.width - 4, y: 10 } });

    expect(await tabIds(page)).toEqual([ids[0], ids[2], ids[1]]);
  });

  test('dragging a tab onto a group’s edge splits the group', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');

    const content = page.locator('.group-content').first();
    const box = (await content.boundingBox())!;
    await tabs(page)
      .last()
      .dragTo(content, { targetPosition: { x: box.width - 10, y: box.height / 2 } });

    await expect(panes(page)).toHaveCount(2);
    await expect(groups(page)).toHaveCount(1);
    await expect(tabs(page)).toHaveCount(2);
    expect(await shownByPane(page)).toEqual(['chat:chat_bus', 'jobs']);
  });

  test('dragging a tab into another group’s row moves it there', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await newGroup(page);
    await expect(tabs(page)).toHaveCount(3);

    const row = page.locator('[data-testid^="tab-row-"]').last();
    await tabs(page)
      .nth(1)
      .dragTo(row, { targetPosition: { x: 300, y: 10 } });

    await expect(groups(page).first().locator('.pane-tab')).toHaveCount(1);
    await expect(groups(page).last().locator('.pane-tab')).toHaveCount(2);
  });

  test('the first tab of a workspace does not drag out of it', async ({ page }) => {
    await page.goto(HARNESS);
    await newGroup(page);
    const row = page.locator('[data-testid^="tab-row-"]').last();
    await tabs(page)
      .first()
      .dragTo(row, { targetPosition: { x: 300, y: 10 } });

    await expect(groups(page).first().locator('.pane-tab')).toHaveCount(1);
    await expect(groups(page).last().locator('.pane-tab')).toHaveCount(1);
  });

  test('a sidebar chat row can be dropped on a group’s edge', async ({ page }) => {
    await page.goto(HARNESS);
    const content = page.locator('.group-content').first();
    const box = (await content.boundingBox())!;
    await page
      .getByTestId('chat-row-chat_md')
      .dragTo(content, { targetPosition: { x: box.width - 10, y: box.height / 2 } });

    await expect(panes(page)).toHaveCount(2);
    await expect(groups(page)).toHaveCount(1);
    await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
    expect(await shownByPane(page)).toEqual(['chat:chat_bus', 'chat:chat_md']);
  });

  test('a sidebar chat row can be dropped on a tab row', async ({ page }) => {
    await page.goto(HARNESS);
    const row = page.locator('[data-testid^="tab-row-"]').first();
    await page.getByTestId('chat-row-chat_md').dragTo(row, { targetPosition: { x: 400, y: 10 } });

    await expect(tabs(page)).toHaveCount(2);
    await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
  });

  test('a divider drag resizes the two sides of a split', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await splitRight(page);

    const before = (await panes(page).first().boundingBox())!;
    const divider = page.locator('.pane-divider').first();
    const d = (await divider.boundingBox())!;
    await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2);
    await page.mouse.down();
    await page.mouse.move(d.x + 150, d.y + d.height / 2);
    await page.mouse.up();

    const after = (await panes(page).first().boundingBox())!;
    expect(after.width).toBeGreaterThan(before.width + 50);
  });
});

test.describe('persistence', () => {
  test('the whole layout survives a reload', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await splitRight(page);
    await openInNewTab(page, 'nav-pads');
    const count = await tabs(page).count();
    const paneCount = await panes(page).count();

    await page.reload();

    await expect(panes(page)).toHaveCount(paneCount);
    await expect(tabs(page)).toHaveCount(count);
  });
});

test.describe('keyboard', () => {
  test('⌘W closes the active tab; closing the first tab closes the group', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await page.keyboard.press('ControlOrMeta+w');
    await expect(tabs(page)).toHaveCount(1);
    await page.keyboard.press('ControlOrMeta+w');
    await expect(tabs(page)).toHaveCount(1);
    expect(await shownByGroup(page)).toEqual(['newChat']);
  });

  test('⌘⌥→ switches to the next tab', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await tabs(page).first().click();
    await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight');
    await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true');
  });

  test('⌘2 picks the second tab, ⌘1 the first and ⌘9 the last', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await openInNewTab(page, 'nav-pads');
    await expect(tabs(page)).toHaveCount(3);

    await page.keyboard.press('ControlOrMeta+2');
    await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ControlOrMeta+1');
    await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ControlOrMeta+9');
    await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true');
  });

  test('⌘\\ puts a new chat beside the tab on screen, in the same group', async ({ page }) => {
    await page.goto(HARNESS);
    await splitRight(page);
    await expect(groups(page)).toHaveCount(1);
    expect(await shownByPane(page)).toEqual(['chat:chat_bus', 'newChat']);

    await openInNewTab(page, 'nav-jobs');
    expect(await shownByPane(page)).toEqual(['jobs']);
    await tabs(page).first().click();
    expect(await shownByPane(page)).toEqual(['chat:chat_bus', 'newChat']);
  });

  test('⌘W on the first side of a split leaves the other with the whole group', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await tabs(page).first().click();
    await tabs(page).last().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Split right' }).click();
    await expect(panes(page)).toHaveCount(2);
    await tabs(page).first().click();
    await page.keyboard.press('ControlOrMeta+w');
    await expect(panes(page)).toHaveCount(1);
    await expect(groups(page)).toHaveCount(1);
    expect(await shownByPane(page)).toEqual(['jobs']);
  });
});
