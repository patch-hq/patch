import { test, expect, type Page } from '@playwright/test';

// The one goal editor (spec/04 § Goals) from each way in, in a real browser: the
// header menu, the goal row, the sidebar menu, `/goal <text>`, snooze until done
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

/** The header's goal item: in the ⋯ menu on a wide window, in the hamburger on a narrow one. */
async function openGoalFromHeader(page: Page): Promise<void> {
  const hamburger = page.getByTestId('action-hamburger');
  if (await hamburger.isVisible()) {
    await hamburger.click();
    await page.getByTestId('hamburger-set-goal').click();
  } else {
    await page.getByTestId('action-more').click();
    await page.getByTestId('action-set-goal').click();
  }
}

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 780 }],
] as const) {
  test.describe(`goal editor — ${name}`, () => {
    test.use({ viewport });

    test('simple: one prose card, then Judge with its explanation, Check in, Remind agent', async ({
      page,
    }) => {
      const posted = await captureGoalPosts(page);
      await page.goto(chat('chat_goal_none'));
      await openGoalFromHeader(page);
      const editor = page.getByTestId('goal-editor');
      await expect(editor).toHaveAttribute('data-layout', 'simple');
      await expect(page.getByTestId('goal-card')).toHaveCount(1);
      await expect(page.getByTestId('goal-confirm')).toBeDisabled();
      await page.getByTestId('goal-text').fill('Ship the release');
      await expect(page.getByTestId('goal-strictness-detail')).toHaveText(
        'Investigates where in doubt',
      );
      await page.getByTestId('goal-strictness').selectOption('trust');
      await expect(page.getByTestId('goal-strictness-detail')).toHaveText(
        'Rules from the final message only',
      );
      await page.getByTestId('goal-checkin-unit').selectOption('minutes');
      await page.getByTestId('goal-checkin-n').fill('15');
      await page.getByTestId('goal-remind-unit').selectOption('turns');
      const card = (await page.getByTestId('goal-edit-modal').boundingBox())!;
      for (const id of ['goal-text', 'goal-strictness', 'goal-checkin-n', 'goal-confirm']) {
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
          goals: [{ kind: 'prose', text: 'Ship the release', items: [] }],
          strictness: 'trust',
          checkInEvery: { unit: 'minutes', n: 15 },
          remindEvery: { unit: 'turns', n: 5 },
        },
      });
    });

    test('advanced: numbered cards, Prose/Checklist toggle, checklist rows, + Add goal', async ({
      page,
    }) => {
      const posted = await captureGoalPosts(page);
      await page.goto(chat('chat_goal_sequence'));
      await page
        .getByTestId('goal-edit-link')
        .or(page.getByTestId('goal-row-text'))
        .first()
        .click();
      const editor = page.getByTestId('goal-editor');
      await expect(editor).toHaveAttribute('data-layout', 'advanced');
      const cards = page.getByTestId('goal-card');
      await expect(cards).toHaveCount(2);
      await expect(cards.nth(0)).toHaveAttribute('data-kind', 'checklist');
      await expect(cards.nth(0).getByTestId('goal-item')).toHaveCount(3);
      await expect(cards.nth(1)).toHaveAttribute('data-kind', 'prose');
      const size = (id: string, card = 0) =>
        cards
          .nth(card)
          .getByTestId(id)
          .first()
          .evaluate((n) => {
            const s = getComputedStyle(n);
            return { px: parseFloat(s.fontSize), weight: Number(s.fontWeight) };
          });
      const title = await size('goal-text');
      const checkItem = await size('goal-item');
      const proseText = await size('goal-text', 1);
      expect(title.px).toBeGreaterThanOrEqual(checkItem.px);
      expect(title.weight).toBe(500);
      expect(proseText.px).toBe(checkItem.px);
      await page.getByTestId('goal-add').click();
      await expect(cards).toHaveCount(3);
      await cards.nth(2).getByTestId('goal-kind-checklist').click();
      await cards.nth(2).getByTestId('goal-text').fill('Release');
      await cards.nth(2).getByTestId('goal-add-item').click();
      await cards.nth(2).getByTestId('goal-item').fill('Notes written');
      await page.screenshot({ path: `${SHOTS}/${name}-editor-advanced.png` });
      await page.getByTestId('goal-confirm').click();
      await expect.poll(() => posted.length).toBe(1);
      const goals = (posted[0] as { goals: { goals: { kind: string; items: unknown[] }[] } }).goals
        .goals;
      expect(goals.map((g) => g.kind)).toEqual(['checklist', 'prose', 'checklist']);
      expect(goals[2]!.items).toHaveLength(1);
    });

    test('the goal row opens the editor; a refused save says so', async ({ page }) => {
      await page.route('**/api/chats/*/goal', (r) =>
        r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"nope"}' }),
      );
      await page.goto(chat('chat_goal_open'));
      await page.getByTestId('goal-row-text').click();
      await expect(page.getByTestId('goal-text')).toHaveValue(
        'Get the search index rebuilding nightly',
      );
      await expect(page.getByTestId('goal-confirm')).toHaveText('Save');
      await page.getByTestId('goal-confirm').click();
      await expect(page.getByTestId('toast').first()).toBeVisible();
      await expect(page.getByTestId('goal-row')).toBeVisible();
    });

    test('Escape and Cancel close it without posting', async ({ page }) => {
      const posted = await captureGoalPosts(page);
      await page.goto(chat('chat_goal_open'));
      await page.getByTestId('goal-row-text').click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('goal-edit-modal')).toHaveCount(0);
      await page.getByTestId('goal-row-text').click();
      await page.getByTestId('goal-cancel').click();
      await expect(page.getByTestId('goal-edit-modal')).toHaveCount(0);
      expect(posted).toEqual([]);
    });
  });
}

test('sidebar menu opens the editor in place of the one-line prompt', async ({ page }) => {
  const posted = await captureGoalPosts(page);
  await page.goto(chat('chat_goal_none'));
  await page.getByTestId('chat-row-chat_goal_none').click({ button: 'right' });
  await page.getByTestId('chat-context-menu-chat_goal_none-set-goal').click();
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
  expect(posted[0]).toMatchObject({ goals: { goals: [{ text: 'Get Cadence calls built' }] } });
});

test('a bare /goal clears the goal and opens nothing', async ({ page }) => {
  const posted = await captureGoalPosts(page);
  await page.goto(chat('chat_goal_open'));
  await page.getByTestId('composer-input').fill('/goal clear');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('goal-row')).toHaveCount(0);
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
  const JOB = {
    id: 'j_goal',
    name: 'Nightly',
    enabled: true,
    filter: null,
    trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'Europe/London' },
    action: {
      type: 'spawn',
      hostId: 'd1',
      folder: '/home/tom/alpha',
      prompt: 'sweep',
      notifyOnComplete: true,
      permissionMode: 'auto',
    },
  };

  async function stub(page: Page, saved: unknown[]): Promise<void> {
    await page.route('**/api/folders', (r) =>
      r.fulfill({
        json: { hosts: [{ hostId: 'd1', roots: ['/home/tom/alpha'], recent: [] }] },
      }),
    );
    await page.route('**/api/skills**', (r) => r.fulfill({ json: { skills: [] } }));
    await page.route('**/api/models**', (r) => r.fulfill({ json: { models: [] } }));
    await page.route('**/api/jobs**', async (r) => {
      if (r.request().method() === 'POST') {
        saved.push(r.request().postDataJSON());
        return r.fulfill({ json: JOB });
      }
      return r.fulfill({ json: { jobs: [] } });
    });
  }

  test('the editor is inline and an untouched one saves no goals', async ({ page }) => {
    const saved: unknown[] = [];
    await stub(page, saved);
    await page.goto('/app/dev-harness.html?route=/jobs/new');
    await expect(page.getByTestId('job-spawn-goal').getByTestId('goal-editor')).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
    await page.getByTestId('job-name').fill('Nightly');
    await page.getByTestId('job-spawn-prompt').click();
    await page.keyboard.type('sweep');
    await page.getByTestId('job-save').click();
    await expect.poll(() => saved.length).toBe(1);
    expect((saved[0] as { action: object }).action).not.toHaveProperty('goals');
  });

  test('typing a goal saves goals on the action and marks the form unsaved', async ({ page }) => {
    const saved: unknown[] = [];
    await stub(page, saved);
    await page.goto('/app/dev-harness.html?route=/jobs/new');
    await page.getByTestId('job-spawn-goal').getByTestId('goal-text').fill('Keep the index fresh');
    await expect(page.getByTestId('job-editor-unsaved')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/desktop-job-goal.png` });
    await page.getByTestId('job-name').fill('Nightly');
    await page.getByTestId('job-spawn-prompt').click();
    await page.keyboard.type('sweep');
    await page.getByTestId('job-save').click();
    await expect.poll(() => saved.length).toBe(1);
    expect(
      (saved[0] as { action: { goals: { goals: { text: string }[] } } }).action.goals.goals[0]!
        .text,
    ).toBe('Keep the index fresh');
  });
});
