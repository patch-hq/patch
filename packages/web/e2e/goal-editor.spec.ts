import { test, expect, type Page } from '@playwright/test';
import { FOLDER, cronJob, editJob, stubEditor } from './support/jobEditor.js';

// The one goal editor (spec/04 § Goals) from each way in, in a real browser: the
// header menu, the goal row, the sidebar menu, `/goal <text>`
// and the job editor. Screenshots go to screenshots-goals/.
const chat = (id: string): string => `/app/dev-harness.html?chat=${id}`;
const SHOTS = 'screenshots-goals';

async function captureGoalPosts(page: Page): Promise<unknown[]> {
  const posted: unknown[] = [];
  await page.route('**/api/chats/*/goal', async (r) => {
    posted.push(r.request().postDataJSON());
    await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  return posted;
}

/** The chat bar's goal item, in its ⋯ menu. */
async function openGoalFromHeader(page: Page): Promise<void> {
  await page.getByTestId('action-more').click();
  await page.getByTestId('head-menu-goal').click();
}

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 780 }],
] as const) {
  test.describe(`goal editor — ${name}`, () => {
    test.use({ viewport });

    test('one card with a title, the judge’s instructions and no checklist; Confirm sends them', async ({
      page,
    }) => {
      const posted = await captureGoalPosts(page);
      await page.goto(chat('chat_goal_none'));
      await openGoalFromHeader(page);
      await expect(page.getByTestId('goal-card')).toHaveCount(1);
      await expect(page.getByTestId('goal-item')).toHaveCount(0);
      await expect(page.getByTestId('goal-confirm')).toBeDisabled();
      await page.getByTestId('goal-text').fill('Ship the release');
      await page.getByTestId('goal-instructions').fill('Be strict about the changelog');
      const card = (await page.getByTestId('goal-edit-modal').boundingBox())!;
      for (const id of ['goal-text', 'goal-instructions', 'goal-confirm']) {
        const box = (await page.getByTestId(id).boundingBox())!;
        expect(box.x, id).toBeGreaterThanOrEqual(card.x);
        expect(box.x + box.width, id).toBeLessThanOrEqual(card.x + card.width);
      }
      await page.screenshot({ path: `${SHOTS}/${name}-editor-simple.png` });
      await page.getByTestId('goal-confirm').click();
      await expect(page.getByTestId('goal-edit-modal')).toHaveCount(0);
      await expect.poll(() => posted.length).toBe(1);
      expect(posted[0]).toMatchObject({
        goals: {
          goals: [{ title: 'Ship the release', instructions: 'Be strict about the changelog' }],
        },
      });
    });

    test('numbered cards, checklist rows, + Add goal', async ({ page }) => {
      const posted = await captureGoalPosts(page);
      await page.goto(chat('chat_goal_sequence'));
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-edit-link').click();
      const cards = page.getByTestId('goal-card');
      await expect(cards).toHaveCount(2);
      await expect(cards.nth(0).getByTestId('goal-item')).toHaveCount(3);
      await page.getByTestId('goal-add').click();
      await expect(cards).toHaveCount(3);
      await cards.nth(2).getByTestId('goal-text').fill('Release');
      await cards.nth(2).getByTestId('goal-add-item').click();
      await cards.nth(2).getByTestId('goal-item').fill('Notes written');
      await page.screenshot({ path: `${SHOTS}/${name}-editor-advanced.png` });
      await page.getByTestId('goal-confirm').click();
      await expect.poll(() => posted.length).toBe(1);
      const goals = (posted[0] as { goals: { goals: { title: string; items: unknown[] }[] } }).goals
        .goals;
      expect(goals.map((g) => g.items.length)).toEqual([3, 2, 1]);
      expect(goals[2]!.title).toBe('Release');
    });

    test('the goal chip opens the editor; a refused save says so', async ({ page }) => {
      await page.route('**/api/chats/*/goal', (r) =>
        r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"nope"}' }),
      );
      await page.goto(chat('chat_goal_open'));
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-edit-link').click();
      await expect(page.getByTestId('goal-text')).toHaveValue(
        'Get the search index rebuilding nightly',
      );
      await expect(page.getByTestId('goal-confirm')).toHaveText('Save');
      await page.getByTestId('goal-confirm').click();
      await expect(page.getByTestId('toast').first()).toBeVisible();
      await expect(page.getByTestId('goal-chip')).toBeVisible();
    });

    test('Escape and Cancel close it without posting', async ({ page }) => {
      const posted = await captureGoalPosts(page);
      await page.goto(chat('chat_goal_open'));
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-edit-link').click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('goal-edit-modal')).toHaveCount(0);
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-edit-link').click();
      await page.getByTestId('goal-cancel').click();
      await expect(page.getByTestId('goal-edit-modal')).toHaveCount(0);
      expect(posted).toEqual([]);
    });
  });
}

test('sidebar menu opens the editor in place of the one-line prompt', async ({ page }) => {
  const posted = await captureGoalPosts(page);
  await page.goto(chat('chat_goal_none'));
  // Open the row menu and pick the item as one retried step: a right-click that
  // lands while the page is still settling opens nothing.
  await expect(async () => {
    await page.getByTestId('chat-row-chat_goal_none').click({ button: 'right' });
    await page.getByTestId('chat-context-menu-chat_goal_none-set-goal').click({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByTestId('goal-editor')).toBeVisible();
  await page.getByTestId('goal-text').fill('From the sidebar');
  await page.getByTestId('goal-confirm').click();
  await expect.poll(() => posted.length).toBe(1);
});

test('/goal <text> opens the editor prefilled; Confirm sets the goal', async ({ page }) => {
  const posted = await captureGoalPosts(page);
  await page.goto(chat('chat_goal_none'));
  await page.getByTestId('composer-input').fill('/goal Get Cadence calls built');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('goal-text')).toHaveValue('Get Cadence calls built');
  await expect(page.getByTestId('goal-confirm')).toHaveText('Confirm');
  await page.screenshot({ path: `${SHOTS}/desktop-editor-slash.png` });
  await page.getByTestId('goal-confirm').click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]).toMatchObject({ goals: { goals: [{ title: 'Get Cadence calls built' }] } });
});

test('a bare /goal clears the goal and opens nothing', async ({ page }) => {
  const posted = await captureGoalPosts(page);
  await page.goto(chat('chat_goal_open'));
  await page.getByTestId('composer-input').fill('/goal clear');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('goal-chip')).toHaveCount(0);
  await expect.poll(() => posted).toEqual([{ goals: null }]);
  await expect(page.getByTestId('goal-edit-modal')).toHaveCount(0);
});

test('archiving a chat with an open goal warns that it stops the goal', async ({ page }) => {
  let archived = 0;
  await page.route('**/api/chats/*/archive', async (r) => {
    archived += 1;
    await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.goto(chat('chat_goal_open'));
  await page.getByTestId('action-archive').click();
  await expect(page.getByTestId('confirm-modal')).toContainText('stops the goal and its watches');
  await page.screenshot({ path: `${SHOTS}/desktop-archive-warning.png` });
  await page.getByTestId('confirm-cancel').click();
  expect(archived).toBe(0);
  await page.getByTestId('action-archive').click();
  await page.getByTestId('confirm-ok').click();
  await expect.poll(() => archived).toBe(1);
});

test('archiving a chat with no goal does not ask', async ({ page }) => {
  let archived = 0;
  await page.route('**/api/chats/*/archive', async (r) => {
    archived += 1;
    await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.goto(chat('chat_goal_none'));
  await page.getByTestId('action-archive').click();
  await expect.poll(() => archived).toBe(1);
  await expect(page.getByTestId('confirm-modal')).toHaveCount(0);
});

test.describe('job editor', () => {
  const SPAWN = cronJob({
    id: 'j_goal',
    name: 'Nightly',
    action: {
      type: 'spawn',
      hostId: 'd1',
      folder: FOLDER,
      prompt: 'sweep',
      notifyOnComplete: true,
      permissionMode: 'auto',
    },
  });

  test('the editor sits under More options and an untouched one saves no goals', async ({
    page,
  }) => {
    const writes = await stubEditor(page, { jobs: [{ ...SPAWN }] });
    await page.goto(editJob('j_goal'));
    await page.getByTestId('job-more-toggle').click();
    await expect(page.getByTestId('job-spawn-goal').getByTestId('goal-editor')).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
    await page.getByTestId('job-name').fill('Nightly sweep');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches.length).toBe(1);
    expect(JSON.stringify(writes.patches[0])).not.toContain('goals');
  });

  test('typing a goal saves goals on the action and marks the form unsaved', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [{ ...SPAWN }] });
    await page.goto(editJob('j_goal'));
    await page.getByTestId('job-more-toggle').click();
    await page.getByTestId('job-spawn-goal').getByTestId('goal-text').fill('Keep the index fresh');
    await expect(page.getByTestId('job-editor-unsaved')).toBeVisible();
    await expect(page.getByTestId('job-more-toggle')).toContainText('Goal');
    await page.screenshot({ path: `${SHOTS}/desktop-job-goal.png` });
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches.length).toBe(1);
    expect(
      (writes.patches[0]!['action'] as { goals: { goals: { title: string }[] } }).goals.goals[0]!
        .title,
    ).toBe('Keep the index fresh');
  });
});
