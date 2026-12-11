import { test, expect } from '@playwright/test';
import {
  groups,
  openInNewTab,
  openRowMenu,
  settleInitialFocus,
  splitRight,
  tabIds,
  tabNamed,
  tabs,
} from './support/layout';

// spec/14 § Panes and tabs — real-browser e2e for what needs actual pointer,
// DataTransfer and localStorage behaviour: opening with the four intents, dragging
// tabs (reorder, to another group, onto an edge), dragging a divider, persistence
// across a reload, and the keyboard.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test.describe('opening', () => {
  test('a sidebar click navigates the active tab; middle-click opens a new one', async ({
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

  test('a page open anywhere is focused rather than duplicated', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await tabs(page).first().click();

    await page.getByTestId('nav-jobs').click();
    await expect(tabs(page)).toHaveCount(2);
    await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true');
  });

  test('right-click → Open to the side shows the chat in a group beside the focused one', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await settleInitialFocus(page);
    await openRowMenu(page, 'chat-row-chat_md');
    await page.getByText('Open to the side').click();
    await expect(groups(page)).toHaveCount(2);
    await expect(page.locator('.group-view[data-focused="true"]').locator('.pane-tab')).toHaveText(
      /July Seasonal Food/,
    );
  });

  test('right-click → Open in new tab adds a tab beside the active one', async ({ page }) => {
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
      .dragTo(tabs(page).nth(0), { targetPosition: { x: 2, y: 10 } });

    const after = await tabIds(page);
    expect(after[0]).toBe(before[2]);
  });

  test('dragging forward onto the right half of the next tab lands after it', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await openInNewTab(page, 'nav-pads');
    const ids = await tabIds(page);

    const second = (await tabs(page).nth(1).boundingBox())!;
    await tabs(page)
      .nth(0)
      .dragTo(tabs(page).nth(1), { targetPosition: { x: second.width - 4, y: 10 } });

    expect(await tabIds(page)).toEqual([ids[1], ids[0], ids[2]]);
  });

  test('dragging a tab onto a group’s edge splits it out', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');

    const content = page.locator('.group-content').first();
    const box = (await content.boundingBox())!;
    await tabs(page)
      .last()
      .dragTo(content, { targetPosition: { x: box.width - 10, y: box.height / 2 } });

    await expect(groups(page)).toHaveCount(2);
    await expect(tabs(page)).toHaveCount(2);
  });

  test('dragging the only tab of a group into another group closes the emptied group', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await splitRight(page);
    await expect(groups(page)).toHaveCount(2);

    const row = page.locator('[data-testid^="tab-row-"]').first();
    const source = groups(page).last().locator('.pane-tab').first();
    await source.dragTo(row, { targetPosition: { x: 20, y: 10 } });

    await expect(groups(page)).toHaveCount(1);
  });

  test('a sidebar chat row can be dropped on a group’s edge', async ({ page }) => {
    await page.goto(HARNESS);
    const content = page.locator('.group-content').first();
    const box = (await content.boundingBox())!;
    await page
      .getByTestId('chat-row-chat_md')
      .dragTo(content, { targetPosition: { x: box.width - 10, y: box.height / 2 } });

    await expect(groups(page)).toHaveCount(2);
    await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
  });

  test('a sidebar chat row can be dropped on a tab row', async ({ page }) => {
    await page.goto(HARNESS);
    const row = page.locator('[data-testid^="tab-row-"]').first();
    await page.getByTestId('chat-row-chat_md').dragTo(row, { targetPosition: { x: 400, y: 10 } });

    await expect(tabs(page)).toHaveCount(2);
    await expect(tabNamed(page, 'July Seasonal Food')).toHaveCount(1);
  });

  test('a divider drag resizes the two groups', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await splitRight(page);

    const before = (await groups(page).first().boundingBox())!;
    const divider = page.locator('.pane-divider').first();
    const d = (await divider.boundingBox())!;
    await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2);
    await page.mouse.down();
    await page.mouse.move(d.x + 150, d.y + d.height / 2);
    await page.mouse.up();

    const after = (await groups(page).first().boundingBox())!;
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
    const groupCount = await groups(page).count();

    await page.reload();

    await expect(groups(page)).toHaveCount(groupCount);
    await expect(tabs(page)).toHaveCount(count);
  });
});

test.describe('keyboard', () => {
  test('⌘W closes the active tab; the last tab leaves the empty group', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await page.keyboard.press('Meta+w');
    await expect(tabs(page)).toHaveCount(1);
    await page.keyboard.press('Meta+w');
    await expect(tabs(page)).toHaveCount(0);
    await expect(page.getByTestId('group-empty')).toBeVisible();
  });

  test('⌘⌥→ switches to the next tab', async ({ page }) => {
    await page.goto(HARNESS);
    await openInNewTab(page, 'nav-jobs');
    await tabs(page).first().click();
    await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Meta+Alt+ArrowRight');
    await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true');
  });

  test('⌘\\ splits the focused tab to the right', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(groups(page)).toHaveCount(1);
    await splitRight(page);
  });
});
