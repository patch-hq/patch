import { test, expect, type Page } from '@playwright/test';

// The goal row in the chat header, its panel, and the goal lines of the timeline (spec/04 § Goals)
// in a real browser: real ChatRoute and CSS via the dev harness, no backend. Screenshots go to
// screenshots-goals/.
const chat = (id: string): string => `/app/dev-harness.html?chat=${id}`;
const SHOTS = 'screenshots-goals';

async function noOverflow(page: Page): Promise<void> {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 780 }],
] as const) {
  test.describe(`goal row — ${name}`, () => {
    test.use({ viewport });

    test('the row shows position and title, and does not collapse or overflow', async ({
      page,
    }) => {
      await page.goto(chat('chat_goal_ember'));
      const row = page.getByTestId('goal-chip');
      await expect(row).toContainText('3/4');
      if (viewport.width > 600) await expect(row).toContainText('Android part done');
      else await expect(row.locator('.goal-title')).toBeHidden();
      await expect(page.getByTestId('goal-state')).toHaveCount(0);
      const box = (await row.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.width).toBeGreaterThan(40);
      expect(box.height).toBeLessThan(48);
      await noOverflow(page);
      await page.screenshot({ path: `${SHOTS}/${name}-row-working.png` });
    });

    test('the panel: goals in order, the current checklist with notes, the last check, Open', async ({
      page,
    }) => {
      await page.goto(chat('chat_goal_ember'));
      await page.getByTestId('goal-chip').click();
      await expect(page.getByTestId('goal-list-goal')).toHaveCount(4);
      const marks = page.locator('[data-testid="goal-controls"] [data-mark]');
      await expect(marks).toHaveCount(4);
      await expect(marks.nth(0)).toHaveAttribute('data-mark', 'done');
      await expect(page.getByTestId('goal-controls')).toContainText(
        'Retry timer left in WidgetSync',
      );
      await expect(page.getByTestId('goal-last-check')).toContainText('Not complete');
      await expect(
        page.getByTestId('goal-last-check').getByTestId('goal-judge-open'),
      ).toBeVisible();
      await expect(page.getByTestId('goal-edit-link')).toBeInViewport();
      await page.screenshot({ path: `${SHOTS}/${name}-panel.png` });
    });

    test('clearing removes the row; a refused clear puts it back and says so', async ({ page }) => {
      await page.route('**/api/chats/*/goal', (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }),
      );
      await page.goto(chat('chat_goal_all'));
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-clear-btn').click();
      await expect(page.getByTestId('goal-chip')).toHaveCount(0);
      await page.unroute('**/api/chats/*/goal');
      await page.route('**/api/chats/*/goal', (r) =>
        r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"nope"}' }),
      );
      await page.goto(chat('chat_goal_open'));
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-clear-btn').click();
      await expect(page.getByTestId('goal-chip')).toBeVisible();
      await expect(page.getByTestId('toast').first()).toBeVisible();
    });

    test('timeline: start line, checks with their message, completion cards', async ({ page }) => {
      await page.goto(chat('chat_goal_ember'));
      await expect(page.getByTestId('goal-start')).toContainText('Goal 3 of 4');
      const checks = page.getByTestId('goal-check');
      await expect(checks).toHaveCount(3);
      await expect(checks.nth(0)).toContainText('Not complete');
      await expect(checks.nth(0)).toContainText('Widgets.kt is still one file');
      await expect(checks.nth(1)).toContainText('Waiting');
      await expect(checks.nth(2)).toContainText('Check failed');
      await expect(checks.nth(2)).toContainText(
        'The judge stopped before deciding. It runs again at the next stop.',
      );
      await expect(checks.nth(0).getByTestId('goal-judge-open')).toBeVisible();
      const done = page.getByTestId('goal-complete');
      await expect(done).toContainText('Goal 2 of 4 complete');
      await expect(done.locator('li')).toHaveCount(3);
      await page.screenshot({ path: `${SHOTS}/${name}-timeline.png` });
    });

    test('all goals complete: a card with the count and the time', async ({ page }) => {
      await page.goto(chat('chat_goal_all'));
      await expect(page.getByTestId('goal-complete')).toContainText('Goal 4 of 4 complete');
      await expect(page.getByTestId('goal-all-complete')).toContainText('4 goals · 6 h 12 m');
      await page.screenshot({ path: `${SHOTS}/${name}-all-complete.png` });
    });
  });
}

test('needs you: the chat leads the list, its goal mark drops the working orange, and View check answers the pointer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const dot = page.locator('.goal-dot');
  const colour = (): Promise<string> => dot.evaluate((el) => getComputedStyle(el).borderTopColor);
  await page.goto(chat('chat_goal_ember'));
  await expect(dot).toBeVisible();
  const working = await colour();
  const open = page.getByTestId('goal-judge-open').last();
  await expect(open).toHaveText('View check');
  const rest = await open.evaluate((el) => getComputedStyle(el).backgroundColor);
  await open.hover();
  await expect
    .poll(() => open.evaluate((el) => getComputedStyle(el).backgroundColor))
    .not.toBe(rest);

  await page.goto(chat('chat_goal_sequence'));
  await expect(page.getByTestId('goal-state')).toHaveText('Needs you');
  expect(await colour()).not.toBe(working);
  const section = page.getByTestId('status-section-needs-you');
  await expect(section.getByTestId('chat-row-chat_goal_sequence')).toBeVisible();
  await expect(page.getByTestId('chat-row-chat_goal_sequence')).toHaveCount(1);
});
