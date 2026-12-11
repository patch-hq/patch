import { test, expect, type Page } from '@playwright/test';
import { chooseListOption } from './sidebarView';

// spec/14 § Tasks view — the Tasks grouping, in a real browser, against the dev
// harness (real Sidebar + real CSS). The harness plays the server's part: it
// answers every `tasks.op` with a fresh `tasks.state`, and records each op on
// `__wsSent`.
const HARNESS = '/app/dev-harness.html?chat=thread_manager';

async function ops(page: Page): Promise<Array<{ kind: string; [k: string]: unknown }>> {
  return page.evaluate(() =>
    (window as unknown as { __wsSent: Array<{ type: string; op?: never }> }).__wsSent
      .filter((e) => e.type === 'tasks.op')
      .map((e) => e.op as unknown as { kind: string }),
  );
}

async function openTasks(page: Page, url = HARNESS): Promise<void> {
  await page.goto(url);
  await chooseListOption(page, 'grouping', 'tasks');
  await expect(page.getByTestId('tasks-list')).toBeVisible();
}

test.describe('Tasks grouping', () => {
  test('the menu offers Tasks and draws areas, tasks and unsorted chats', async ({ page }) => {
    await openTasks(page);
    await expect(page.getByTestId('list-options-trigger')).toContainText('Tasks');
    for (const name of ['Home', 'Work', 'Patch']) {
      await expect(page.locator('.task-area .folder-head-label', { hasText: name })).toBeVisible();
    }
    const veg = page.getByTestId('task-task-veg');
    await expect(veg.locator('.task-row .name')).toHaveText('Plan the veg patch');
    await expect(veg.getByTestId('task-count-task-veg')).toHaveText('2');
    await expect(veg.getByTestId('chat-row-chat_md')).toBeVisible();
    await expect(page.getByTestId('task-empty-task-timesheet')).toBeVisible();
    await expect(page.getByTestId('tasks-unsorted')).toBeVisible();
    await expect(
      page.getByTestId('tasks-unsorted').getByTestId('chat-row-chat_furniture'),
    ).toBeVisible();
    // The choice persists.
    await page.reload();
    await expect(page.getByTestId('tasks-list')).toBeVisible();
  });

  test('an area collapses like a project header, remembered across reload', async ({ page }) => {
    await openTasks(page);
    await page.getByTestId('area-collapse-area-home').click();
    await expect(page.getByTestId('task-task-veg')).toHaveCount(0);
    await expect(page.getByTestId('area-count-area-home')).toHaveText('3');
    await page.reload();
    await expect(page.getByTestId('task-task-veg')).toHaveCount(0);
  });

  test('creates an area and a task inline', async ({ page }) => {
    await openTasks(page);
    await page.getByTestId('new-area').click();
    await page.getByTestId('new-area-input').fill('Garden');
    await page.getByTestId('new-area-input').press('Enter');
    await expect(
      page.locator('.task-area .folder-head-label', { hasText: 'Garden' }),
    ).toBeVisible();

    const head = page.locator('.task-area', { hasText: 'Garden' }).first();
    await head.locator('.folder-head').hover();
    await head.locator('[data-testid^="area-add-task-"]').click();
    const input = head.locator('.task-input');
    await expect(input).toBeFocused();
    await input.fill('Prune the roses');
    await input.press('Enter');
    await expect(head.locator('.task-row .name', { hasText: 'Prune the roses' })).toBeVisible();
    expect((await ops(page)).map((o) => o.kind)).toEqual(['area.create', 'task.create']);
  });

  test('Esc and a blank ⏎ cancel an inline task', async ({ page }) => {
    await openTasks(page);
    await page.getByTestId('area-head-area-work').hover();
    await page.getByTestId('area-add-task-area-work').click();
    await page.getByTestId('area-new-task-input-area-work').press('Escape');
    await expect(page.getByTestId('area-new-task-input-area-work')).toHaveCount(0);
    await page.getByTestId('area-head-area-work').hover();
    await page.getByTestId('area-add-task-area-work').click();
    await page.getByTestId('area-new-task-input-area-work').press('Enter');
    await expect(page.getByTestId('area-new-task-input-area-work')).toHaveCount(0);
    expect(await ops(page)).toEqual([]);
  });

  test('ticking shows Undo; Undo sends nothing', async ({ page }) => {
    await openTasks(page);
    await page.getByTestId('task-tick-task-veg').click();
    await expect(page.getByTestId('task-task-veg')).toHaveClass(/is-done/);
    await expect(page.getByTestId('task-undo-task-veg')).toBeVisible();
    await page.getByTestId('task-undo-task-veg').click();
    await expect(page.getByTestId('task-task-veg')).not.toHaveClass(/is-done/);
    await page.waitForTimeout(5500);
    expect(await ops(page)).toEqual([]);
    await expect(page.getByTestId('task-task-veg')).toBeVisible();
  });

  test('an untouched tick sends task.complete after five seconds and the task leaves', async ({
    page,
  }) => {
    await openTasks(page);
    await page.getByTestId('task-tick-task-veg').click();
    // Navigating within the app does not cancel it.
    await page.getByTestId('chat-row-chat_bus').click();
    await expect
      .poll(() => ops(page), { timeout: 10_000 })
      .toEqual([{ kind: 'task.complete', id: 'task-veg' }]);
    await expect(page.getByTestId('task-task-veg')).toHaveCount(0);
  });

  test('Move to task from the row menu, with the current task ticked', async ({ page }) => {
    await page.goto(HARNESS);
    await page.getByTestId('chat-row-chat_furniture').click({ button: 'right' });
    await page.getByTestId('chat-context-menu-chat_furniture-move-to-task').click();
    await expect(page.getByTestId('chat-context-menu-chat_furniture-section-Work')).toBeVisible();
    await page.getByTestId('chat-context-menu-chat_furniture-task-task-timesheet').click();
    await expect
      .poll(() => ops(page))
      .toEqual([{ kind: 'chat.assign', chatId: 'chat_furniture', taskId: 'task-timesheet' }]);
    // Now under that task: its menu ticks it and offers Take out of task.
    await chooseListOption(page, 'grouping', 'tasks');
    const row = page.getByTestId('task-task-timesheet').getByTestId('chat-row-chat_furniture');
    await expect(row).toBeVisible();
    // The row re-renders and the sidebar can still scroll as the grouping settles; a
    // right-click then opens no menu, or the menu closes (it shuts on a scroll of its
    // row) before the click. Open it and click as one step, until it takes.
    const moveToTask = page.getByTestId('chat-context-menu-chat_furniture-move-to-task');
    await expect(async () => {
      await row.click({ button: 'right' });
      await moveToTask.click({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await expect(
      page.getByTestId('chat-context-menu-chat_furniture-task-task-timesheet'),
    ).toHaveClass(/is-current/);
    await page.getByTestId('chat-context-menu-chat_furniture-take-out').click();
    await expect(
      page.getByTestId('tasks-unsorted').getByTestId('chat-row-chat_furniture'),
    ).toBeVisible();
  });

  test('a new chat from a task carries it as a chip and files the chat in it', async ({ page }) => {
    let spawned = false;
    await page.route('**/api/chats', async (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      spawned = true;
      await r.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({
          chatId: 'c-new-in-task',
          folder: '/home/tom/projects/bus',
          status: 'pending',
        }),
      });
    });
    await openTasks(page);
    await page.getByTestId('task-row-task-timesheet').hover();
    await page.getByTestId('task-new-chat-task-timesheet').click();
    // The harness routes in memory, so the new-chat screen is checked by what it draws.
    await expect(page.getByTestId('new-chat-setup-grid')).toBeVisible();
    const chip = page.getByTestId('new-chat-task');
    await expect(chip).toContainText('Timesheet for November');
    await expect(
      page.getByTestId('new-chat-setup-grid').locator('.new-chat-setup-label').first(),
    ).toHaveText('Task');
    await page.getByTestId('composer-input').fill('start the timesheet');
    await page.getByTestId('composer-input').press('Meta+Enter');
    await expect.poll(() => spawned).toBe(true);
    await expect
      .poll(() => ops(page))
      .toEqual([{ kind: 'chat.assign', chatId: 'c-new-in-task', taskId: 'task-timesheet' }]);
  });

  test('× on the Task chip starts the chat outside any task', async ({ page }) => {
    await openTasks(page);
    await page.getByTestId('task-empty-task-timesheet').click();
    await expect(page.getByTestId('new-chat-task')).toBeVisible();
    await page.getByTestId('new-chat-task-clear').click();
    await expect(page.getByTestId('new-chat-task')).toHaveCount(0);
  });

  test('dragging a chat row onto a task row moves it there', async ({ page }) => {
    // Tall enough that the source row and the task row are on screen together.
    await page.setViewportSize({ width: 1280, height: 1800 });
    await openTasks(page);
    await page
      .getByTestId('chat-row-chat_furniture')
      .dragTo(page.getByTestId('task-row-task-timesheet'));
    await expect(
      page.getByTestId('task-task-timesheet').getByTestId('chat-row-chat_furniture'),
    ).toBeVisible();
  });

  test('with the experimental switch off nothing about tasks is drawn', async ({ page }) => {
    // A stored Tasks choice is kept but the project grouping is drawn.
    await page.addInitScript(() => localStorage.setItem('patch.sidebar.grouping', 'tasks'));
    await page.goto('/app/dev-harness.html?chat=thread_manager&experimentalFeatures=off');
    await page.getByTestId('list-options-trigger').click();
    await expect(page.getByTestId('sidebar-grouping-project')).toBeVisible();
    await expect(page.getByTestId('sidebar-grouping-tasks')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tasks-list')).toHaveCount(0);
    await expect(page.locator('[data-testid^="folder-collapse-"]').first()).toBeVisible();
    await page.getByTestId('chat-row-chat_furniture').click({ button: 'right' });
    await expect(page.getByTestId('chat-context-menu-chat_furniture-rename')).toBeVisible();
    await expect(page.getByTestId('chat-context-menu-chat_furniture-move-to-task')).toHaveCount(0);
  });
});
