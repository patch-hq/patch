import { test, expect, type Locator, type Page } from '@playwright/test';
import { FOLDER, cronJob, editJob, stubEditor } from './support/jobEditor.js';

// The chat's goal (spec/14 § Goal): the header's button, the outline it opens and its lines in the
// timeline, in a real browser on the real ChatRoute and CSS via the dev harness. Screenshots go to
// screenshots-goals/.
const chat = (id: string): string => `/app/dev-harness.html?chat=${id}`;
const SHOTS = 'screenshots-goals';

interface Posted {
  goals: { goals: { title: string; done?: boolean; items: { text: string; depth?: number }[] }[] };
}

async function captureGoalPosts(page: Page): Promise<Posted[]> {
  const posted: Posted[] = [];
  await page.route('**/api/chats/*/goal', async (r) => {
    posted.push(r.request().postDataJSON() as Posted);
    await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  return posted;
}

const fields = (page: Page): Locator => page.getByTestId('goal-text');
const open = async (page: Page, id: string): Promise<void> => {
  await page.goto(chat(id));
  await page.getByTestId('goal-chip').click();
  await expect(page.getByTestId('goal-popover')).toBeVisible();
};
/** Presses away from the goal, which closes it. */
const close = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('goal-popover')).toHaveCount(0);
};
/** The outline as drawn: two spaces a level. */
const drawn = (page: Page): Promise<string[]> =>
  page
    .getByTestId('goal-line')
    .evaluateAll((rows) =>
      rows.map(
        (row) =>
          '  '.repeat(Number((row as HTMLElement).dataset['depth'])) +
          row.querySelector('textarea')!.value,
      ),
    );

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 780 }],
] as const) {
  test.describe(`goal — ${name}`, () => {
    test.use({ viewport });

    test('the button shows the steps done and the step it is on, and does not overflow', async ({
      page,
    }) => {
      await page.goto(chat('chat_goal_ember'));
      const row = page.getByTestId('goal-chip');
      await expect(row).toContainText('2/5');
      if (viewport.width > 600) await expect(row).toContainText('Android part');
      await expect(page.getByTestId('goal-state')).toHaveCount(0);
      const box = (await row.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.width).toBeGreaterThan(40);
      expect(box.height).toBeLessThan(48);
      await page.screenshot({ path: `${SHOTS}/${name}-button.png` });
    });

    test('opened, the button becomes the top of the box its steps are in', async ({ page }) => {
      await page.goto(chat('chat_goal_ember'));
      const before = (await page.getByTestId('goal-chip').boundingBox())!;
      await page.getByTestId('goal-chip').click();
      const box = (await page.getByTestId('goal-popover').boundingBox())!;
      expect(Math.abs(box.y - before.y)).toBeLessThanOrEqual(1);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      const states = page
        .getByTestId('goal-line')
        .evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset['state']));
      expect(await states).toEqual([
        'done',
        'done',
        'working',
        'done',
        'working',
        'todo',
        'todo',
        'todo',
        'todo',
        'todo',
      ]);
      await expect(page.getByTestId('goal-note')).toContainText(
        'Changes needed: WidgetSync still keeps a retry timer.',
      );
      await expect(page.getByTestId('goal-note').getByTestId('goal-judge-open')).toHaveText(
        'View review',
      );
      // Every line shows its whole text, wrapped and broken where it was typed.
      const cut = await fields(page).evaluateAll(
        (els) => els.filter((el) => el.scrollHeight > el.clientHeight + 1).length,
      );
      expect(cut).toBe(0);
      await page.screenshot({ path: `${SHOTS}/${name}-open.png` });
    });

    test('a long goal opens at the step being worked on', async ({ page }) => {
      await open(page, 'chat_goal_long');
      await expect(fields(page).nth(29 * 3)).toBeInViewport();
      await expect(fields(page).first()).not.toBeInViewport();
      await page.screenshot({ path: `${SHOTS}/${name}-long.png` });
    });

    test('timeline: a start line, what to change, what it waits for, and a step done', async ({
      page,
    }) => {
      await page.goto(chat('chat_goal_ember'));
      await expect(page.getByTestId('goal-start')).toContainText('Step 3 of 5');
      const checks = page.getByTestId('goal-check');
      await expect(checks).toHaveCount(2);
      await expect(checks.nth(0)).toContainText('Changes needed');
      await expect(checks.nth(0).getByTestId('goal-judge-open')).toHaveText('View review');
      await expect(checks.nth(1)).toContainText('Waiting');
      await expect(page.getByTestId('goal-complete')).toContainText('Step 2 of 5 done');
      await page.screenshot({ path: `${SHOTS}/${name}-timeline.png` });
    });

    test('a complete goal is one card with its steps and the time', async ({ page }) => {
      await page.goto(chat('chat_goal_all'));
      await expect(page.getByTestId('goal-all-complete')).toContainText('5 steps, 6 h 12 m');
      await expect(page.getByTestId('goal-complete')).toHaveCount(0);
      await expect(page.getByTestId('goal-state')).toHaveText('Complete');
      await page.screenshot({ path: `${SHOTS}/${name}-complete.png` });
    });
  });
}

test.describe('editing', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('typed from nothing as an outline, and sent once, when it closes', async ({ page }) => {
    const posted = await captureGoalPosts(page);
    await page.goto(chat('chat_goal_none'));
    await expect(page.getByTestId('goal-chip')).toHaveText('Goal');
    await page.getByTestId('goal-chip').click();
    await expect(fields(page)).toHaveAttribute('placeholder', 'What should get done?');
    await expect(fields(page)).toBeFocused();
    await page.keyboard.type('Ship it');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Write the tests');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('and the spec');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Unit');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.type('Tell everyone');
    expect(await drawn(page)).toEqual([
      'Ship it',
      '  Write the tests\nand the spec',
      '    Unit',
      'Tell everyone',
    ]);
    await page.screenshot({ path: `${SHOTS}/desktop-editing.png` });
    expect(posted).toEqual([]);
    await close(page);
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]).toMatchObject({
      goals: {
        goals: [
          {
            title: 'Ship it',
            items: [
              { text: 'Write the tests\nand the spec', depth: 1 },
              { text: 'Unit', depth: 2 },
            ],
          },
          { title: 'Tell everyone', items: [] },
        ],
      },
    });
  });

  test('Enter breaks a line, Backspace removes an empty one, and arrows move between lines', async ({
    page,
  }) => {
    await captureGoalPosts(page);
    await open(page, 'chat_goal_ember');
    await fields(page).nth(0).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    expect((await drawn(page)).slice(0, 3)).toEqual([
      'Plan the refactor in parts',
      '',
      'Server part: numbered states, one change rule',
    ]);
    await page.keyboard.press('Backspace');
    await expect(fields(page).nth(0)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(fields(page).nth(1)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(fields(page).nth(0)).toBeFocused();
  });

  test('a pasted list becomes lines', async ({ page }) => {
    await captureGoalPosts(page);
    await open(page, 'chat_goal_none');
    await fields(page).evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'One\nTwo\nThree\n');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    });
    expect(await drawn(page)).toEqual(['One', 'Two', 'Three']);
  });

  test('clicking a mark ticks the step; a close with nothing changed sends nothing', async ({
    page,
  }) => {
    const posted = await captureGoalPosts(page);
    await open(page, 'chat_goal_open');
    await close(page);
    await page.getByTestId('goal-chip').click();
    await page.getByTestId('goal-line').first().getByRole('button', { name: 'Working' }).click();
    await expect(page.getByTestId('goal-line').first()).toHaveAttribute('data-state', 'done');
    await page.mouse.click(900, 600);
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]!.goals.goals[0]!.done).toBe(true);
  });

  test('what was typed survives a reload and is sent', async ({ page }) => {
    const posted = await captureGoalPosts(page);
    await open(page, 'chat_goal_none');
    await page.keyboard.type('Half typed');
    await page.reload();
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]!.goals.goals[0]!.title).toBe('Half typed');
  });

  test('the bin clears the goal', async ({ page }) => {
    const posted = await captureGoalPosts(page);
    await open(page, 'chat_goal_open');
    await page.getByTestId('goal-clear-btn').click();
    await expect.poll(() => posted).toEqual([{ goals: null }]);
    await expect(page.getByTestId('goal-popover')).toHaveCount(0);
  });
});

test('the sidebar menu opens the chat at its goal', async ({ page }) => {
  await page.goto(chat('chat_goal_none'));
  // Open the row menu and pick the item as one retried step: a right-click that
  // lands while the page is still settling opens nothing.
  await expect(async () => {
    await page.getByTestId('chat-row-chat_goal_none').click({ button: 'right' });
    await page.getByTestId('chat-context-menu-chat_goal_none-set-goal').click({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByTestId('goal-popover')).toBeVisible();
});

test('a bare /goal clears the goal', async ({ page }) => {
  const posted = await captureGoalPosts(page);
  await page.goto(chat('chat_goal_open'));
  await page.getByTestId('composer-input').fill('/goal clear');
  await page.getByTestId('composer-input').press('Enter');
  await expect.poll(() => posted).toEqual([{ goals: null }]);
});

test('waiting for you is the same purple on the mark and the chip, and not the working orange', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const dot = page.locator('.goal-dot').first();
  const colour = (): Promise<string> => dot.evaluate((el) => getComputedStyle(el).borderTopColor);
  await page.goto(chat('chat_goal_ember'));
  await expect(dot).toBeVisible();
  const working = await colour();
  await page.goto(chat('chat_goal_ember_waiting'));
  const chip = page.getByTestId('goal-state');
  await expect(chip).toHaveText('Waiting for you');
  expect(await colour()).not.toBe(working);
  expect(await colour()).toBe(await chip.evaluate((el) => getComputedStyle(el).color));
  await page.goto(chat('chat_goal_ember_reviewing'));
  await expect(chip).toHaveText('Reviewing');
});

test('archiving a chat with an open goal warns that it stops the goal; one with none does not ask', async ({
  page,
}) => {
  let archived = 0;
  await page.route('**/api/chats/*/archive', async (r) => {
    archived += 1;
    await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.goto(chat('chat_goal_open'));
  await page.getByTestId('action-archive').click();
  await expect(page.getByTestId('confirm-modal')).toContainText('stops the goal and its watches');
  await page.getByTestId('confirm-cancel').click();
  expect(archived).toBe(0);
  await page.getByTestId('action-archive').click();
  await page.getByTestId('confirm-ok').click();
  await expect.poll(() => archived).toBe(1);
  await page.goto(chat('chat_goal_none'));
  await page.getByTestId('action-archive').click();
  await expect.poll(() => archived).toBe(2);
  await expect(page.getByTestId('confirm-modal')).toHaveCount(0);
});

test('a job’s goal the form does not draw is kept', async ({ page }) => {
  const goals = { goals: [{ id: 'g1', title: 'Keep the index fresh' }] };
  const action = {
    type: 'spawn',
    hostId: 'd1',
    folder: FOLDER,
    prompt: 'sweep',
    notifyOnComplete: true,
    permissionMode: 'auto',
    goals,
  };
  const writes = await stubEditor(page, {
    jobs: [cronJob({ id: 'j_goal', name: 'Nightly', action })],
  });
  await page.goto(editJob('j_goal'));
  await page.getByTestId('job-name').fill('Nightly sweep');
  await page.getByTestId('job-save').click();
  await expect.poll(() => writes.patches.length).toBe(1);
  expect(writes.patches[0]).toEqual({ name: 'Nightly sweep' });
});
