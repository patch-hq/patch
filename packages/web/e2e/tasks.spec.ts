import { test, expect, type Page } from '@playwright/test';
import { chooseListOption } from './sidebarView';

// spec/14 § Tasks view — the Tasks grouping, in a real browser, against the dev
// harness (real Sidebar + real CSS). The harness plays the server's part: it
// answers every `tasks.op` and `tasks.place` with a fresh `tasks.state`, and records each op on
// `__wsSent`.
const HARNESS = '/app/dev-harness.html?chat=thread_manager';

async function ops(page: Page): Promise<Array<{ kind: string; [k: string]: unknown }>> {
  return page.evaluate(() =>
    (window as unknown as { __wsSent: Array<{ type: string; op?: never }> }).__wsSent
      .filter((e) => e.type === 'tasks.op' || e.type === 'tasks.place')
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
    await expect(page.getByTestId('task-row-task-timesheet')).toBeVisible();
    await expect(page.getByTestId('task-empty-task-timesheet')).toHaveCount(0);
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

  test('Move to task… from the row menu opens a modal, with the current task ticked', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    // Let the scroll event from bringing the row into view land before the
    // right-click: a scroll that moves the opener closes its context menu.
    await page.getByTestId('chat-row-chat_furniture').scrollIntoViewIfNeeded();
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
    await page.getByTestId('chat-row-chat_furniture').click({ button: 'right' });
    await page.getByTestId('chat-context-menu-chat_furniture-move-to-task').click();
    const modal = page.getByTestId('choice-modal');
    await expect(modal).toContainText('Work');
    await modal.getByTestId('choice-task-timesheet').click();
    await expect
      .poll(() => ops(page))
      .toEqual([{ kind: 'chat.assign', chatId: 'chat_furniture', taskId: 'task-timesheet' }]);
    await expect(modal).toHaveCount(0);
    // Now under that task: the modal ticks it and offers Take out of task.
    await chooseListOption(page, 'grouping', 'tasks');
    const row = page.getByTestId('task-task-timesheet').getByTestId('chat-row-chat_furniture');
    await expect(row).toBeVisible();
    const moveToTask = page.getByTestId('chat-context-menu-chat_furniture-move-to-task');
    await expect(async () => {
      await row.click({ button: 'right' });
      await moveToTask.click({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByTestId('choice-task-timesheet')).toHaveClass(/is-current/);
    await expect(page.getByTestId('choice-action-take-out')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('choice-modal')).toHaveCount(0);
  });

  test('a task dragged above another moves there, and an area above another', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1800 });
    await openTasks(page);
    const head = await page.getByTestId('task-row-task-veg').boundingBox();
    if (!head) throw new Error('no task row');
    await page
      .getByTestId('task-row-task-timesheet')
      .dragTo(page.getByTestId('task-row-task-veg'), {
        targetPosition: { x: 40, y: 2 },
      });
    await expect
      .poll(() => ops(page))
      .toEqual([
        { kind: 'task.place', id: 'task-timesheet', areaId: 'area-home', beforeId: 'task-veg' },
      ]);
    const homeTasks = page.getByTestId('task-area-area-home').locator('[data-task-id]');
    await expect(homeTasks.first()).toHaveAttribute('data-task-id', 'task-timesheet');

    await page.getByTestId('area-head-area-patch').dragTo(page.getByTestId('area-head-area-home'), {
      targetPosition: { x: 60, y: 2 },
    });
    await expect
      .poll(async () => (await ops(page)).at(-1))
      .toEqual({ kind: 'area.place', id: 'area-patch', beforeId: 'area-home' });
    await expect(page.locator('.task-area[data-area-id]').first()).toHaveAttribute(
      'data-area-id',
      'area-patch',
    );
  });

  test('dragging near the top of the list scrolls it up, with a band at that edge', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await openTasks(page);
    const scroll = page.getByTestId('sb-scroll');
    await scroll.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const start = await scroll.evaluate((el) => el.scrollTop);
    expect(start).toBeGreaterThan(0);
    // A real drag fires dragover again and again while the pointer is held;
    // Playwright's mouse drag fires one, so the test holds it there itself.
    const hold = async (dy: number): Promise<void> => {
      await scroll.evaluate((el, d) => {
        const r = el.getBoundingClientRect();
        const y = d < 0 ? r.top - d : r.bottom - d;
        const w = window as unknown as { __hold?: number };
        w.__hold = window.setInterval(() => {
          el.dispatchEvent(
            new DragEvent('dragover', { bubbles: true, clientX: r.left + 40, clientY: y }),
          );
        }, 30);
      }, dy);
    };
    const release = (): Promise<void> =>
      page.evaluate(() => {
        window.clearInterval((window as unknown as { __hold?: number }).__hold);
        document.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
      });
    await hold(-6);
    await expect(page.getByTestId('sb-autoscroll-up')).toBeVisible();
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeLessThan(start);
    await release();
    await expect(page.getByTestId('sb-autoscroll-up')).toHaveCount(0);
    // Away from the edges nothing scrolls.
    const mid = await scroll.evaluate((el) => el.scrollTop);
    await scroll.evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new DragEvent('dragover', {
          bubbles: true,
          clientX: r.left + 40,
          clientY: r.top + r.height / 2,
        }),
      );
    });
    await page.waitForTimeout(200);
    expect(await scroll.evaluate((el) => el.scrollTop)).toBe(mid);
    await expect(page.getByTestId('sb-autoscroll-up')).toHaveCount(0);
  });

  test('dragging a chat row onto a task row moves it there', async ({ page }) => {
    // Tall enough that the source row and the task row are on screen together
    // (the Chats/Files switch above + New chat takes a row of its own).
    await page.setViewportSize({ width: 1280, height: 2200 });
    await openTasks(page);
    await page
      .getByTestId('chat-row-chat_furniture')
      .dragTo(page.getByTestId('task-row-task-timesheet'));
    await expect(
      page.getByTestId('task-task-timesheet').getByTestId('chat-row-chat_furniture'),
    ).toBeVisible();
  });

  test('the drag grips sit inside the sidebar column, not clipped at its left edge', async ({
    page,
  }) => {
    await openTasks(page);
    const column = await page.getByTestId('sb-scroll').boundingBox();
    for (const target of [
      page.getByTestId('task-row-task-veg'),
      page.getByTestId('area-head-area-home'),
    ]) {
      await target.hover();
      const grip = target.locator('.drag-grip');
      await expect(grip).toBeVisible();
      const box = (await grip.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(column!.x);
    }
  });

  test('a task can be dragged to the very top, and its slot does not flicker on the way', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1800 });
    await openTasks(page);
    const row = (await page.getByTestId('task-row-task-timesheet').boundingBox())!;
    const first = (await page.getByTestId('area-head-area-home').boundingBox())!;
    await page.mouse.move(row.x + 60, row.y + row.height / 2);
    await page.mouse.down();
    // Up the list in small steps, through the gaps between blocks and the margin above the first.
    const top = first.y - 8;
    const steps = 40;
    let slotSeen = false;
    let flickered = false;
    for (let i = 1; i <= steps; i++) {
      const y = row.y + ((top - row.y) * i) / steps;
      await page.mouse.move(row.x + 60, y);
      const n = await page.getByTestId('drop-slot-task').count();
      if (n > 1) flickered = true;
      if (n === 1) slotSeen = true;
      else if (slotSeen && y < first.y - 2) flickered = true;
    }
    expect(flickered).toBe(false);
    await expect(page.getByTestId('drop-slot-task')).toHaveCount(1);
    await page.mouse.up();
    const placed = (await ops(page)).filter((o) => o.kind === 'task.place');
    expect(placed.at(-1)).toMatchObject({ id: 'task-timesheet', areaId: 'area-home' });
  });

  test('holding a drag on a task keeps the slot where it opened', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1800 });
    await openTasks(page);
    const row = (await page.getByTestId('task-row-task-timesheet').boundingBox())!;
    const veg = (await page.getByTestId('task-row-task-veg').boundingBox())!;
    await page.mouse.move(row.x + 60, row.y + row.height / 2);
    await page.mouse.down();
    const x = row.x + 60;
    const y = veg.y + 6;
    for (let i = 1; i <= 20; i++) {
      await page.mouse.move(x, row.y + ((y - row.y) * i) / 20);
    }
    const slot = page.getByTestId('drop-slot-task');
    await expect(slot).toHaveCount(1);
    // The pointer is now over the slot it opened; the slot must not move for as long as it stays.
    const positions: number[] = [];
    for (let i = 0; i < 10; i++) {
      await page.mouse.move(x, y + (i % 2));
      await page.waitForTimeout(50);
      positions.push(Math.round((await slot.boundingBox())!.y));
    }
    expect(new Set(positions).size).toBe(1);
    await page.mouse.up();
    const placed = (await ops(page)).filter((o) => o.kind === 'task.place');
    expect(placed.at(-1)).toMatchObject({
      id: 'task-timesheet',
      areaId: 'area-home',
      beforeId: 'task-veg',
    });
  });

  test('a task with no chats has its + reachable by keyboard', async ({ page }) => {
    await openTasks(page);
    // :focus-within only matches in a page the browser counts as focused; CI runs shards headless,
    // where bringToFront alone is not enough, so make Chrome treat the page as focused.
    await page.bringToFront();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const tick = page.getByTestId('task-tick-task-timesheet');
    const add = page.getByTestId('task-new-chat-task-timesheet');
    // A late re-render can drop focus again after the + took it, so the whole sequence is retried
    // until focus, visibility and the (fading-in) tools' opacity all hold at once.
    await expect(async () => {
      await tick.focus();
      await expect(tick).toBeFocused({ timeout: 1000 });
      await page.keyboard.press('Tab');
      await expect(add).toBeFocused({ timeout: 1000 });
      await expect(add).toBeVisible();
      await expect
        .poll(() => add.evaluate((el) => getComputedStyle(el.closest('.row-tools')!).opacity), {
          timeout: 2000,
        })
        .toBe('1');
    }).toPass({ timeout: 20000 });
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
    // Bring the row into view and let the scroll event it fires land first: a
    // scroll that moves the opener closes a context menu, and Playwright's own
    // scroll-into-view can deliver that event after the right-click.
    await page.getByTestId('chat-row-chat_furniture').scrollIntoViewIfNeeded();
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
    await page.getByTestId('chat-row-chat_furniture').click({ button: 'right' });
    await expect(page.getByTestId('chat-context-menu-chat_furniture-rename')).toBeVisible();
    await expect(page.getByTestId('chat-context-menu-chat_furniture-move-to-task')).toHaveCount(0);
  });
});
