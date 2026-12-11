import { test, expect } from '@playwright/test';

// The goal chip, the Needs-you card and the goal rows of the timeline (spec/04 §
// Goals, spec/14 § Main chat panel) in a real browser: real ChatRoute and CSS via
// the dev harness, no backend. Screenshots go to screenshots-goals/.
const chat = (id: string): string => `/app/dev-harness.html?chat=${id}`;
const SHOTS = 'screenshots-goals';

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 780 }],
] as const) {
  test.describe(`goal chip — ${name}`, () => {
    test.use({ viewport });

    test('folded: phase, goal being worked on, place in the set', async ({ page }) => {
      await page.goto(chat('chat_goal_sequence'));
      const chip = page.getByTestId('goal-chip');
      await expect(chip).toContainText('Needs you');
      await expect(chip).toContainText(
        'Cadence in-chat calls designed, and I have approved the Pad',
      );
      await expect(chip).toContainText('1 of 2');
      await expect(page.getByTestId('goal-controls')).toHaveCount(0);
      const box = (await chip.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.height).toBeLessThan(48);
      await page.screenshot({ path: `${SHOTS}/${name}-row-folded.png` });
    });

    test('opened: goals in order with checklists, needs-you in the warning colour, totals, Edit goal', async ({
      page,
    }) => {
      await page.goto(chat('chat_goal_sequence'));
      await page.getByTestId('goal-chip').click();
      await expect(page.getByTestId('goal-list-goal')).toHaveCount(2);
      const marks = page.locator('[data-testid="goal-controls"] [data-mark]');
      await expect(marks).toHaveCount(5);
      await expect(marks.nth(0)).toHaveAttribute('data-mark', 'done');
      await expect(marks.nth(0).locator('.m')).toHaveText('✓');
      await expect(marks.nth(1)).toHaveAttribute('data-mark', 'needs_you');
      const warn = await marks.nth(1).evaluate((el) => getComputedStyle(el).color);
      const ink = await marks.nth(2).evaluate((el) => getComputedStyle(el).color);
      expect(warn).not.toBe(ink);
      await expect(page.getByTestId('goal-banner-meta')).toContainText('1 check · Review');
      await expect(page.getByTestId('goal-edit-link')).toBeVisible();
      for (const el of await page.locator('[data-testid="goal-controls"] *').all()) {
        const size = await el.evaluate((n) => parseFloat(getComputedStyle(n).fontSize));
        expect(size).toBeGreaterThanOrEqual(14);
      }
      await page.screenshot({ path: `${SHOTS}/${name}-row-open.png` });
    });

    test('a long set opens in full: three goals, twelve items, none clipped', async ({ page }) => {
      await page.goto(chat('chat_goal_long'));
      await page.getByTestId('goal-chip').click();
      await expect(page.getByTestId('goal-list-goal')).toHaveCount(3);
      const list = page.getByTestId('goal-controls');
      const { scrollHeight, clientHeight } = await list.evaluate((n) => ({
        scrollHeight: n.scrollHeight,
        clientHeight: n.clientHeight,
      }));
      expect(scrollHeight).toBeLessThanOrEqual(clientHeight);
      await expect(page.getByTestId('goal-edit-link')).toBeInViewport();
      await page.screenshot({ path: `${SHOTS}/${name}-row-long.png` });
    });

    test('a finished set is the same chip; clearing it removes the chip', async ({ page }) => {
      await page.route('**/api/chats/*/goal', (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }),
      );
      await page.goto(chat('chat_goal_met'));
      await expect(page.getByTestId('goal-chip')).toContainText('Met');
      await page.screenshot({ path: `${SHOTS}/${name}-row-met.png` });
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-clear-btn').click();
      await expect(page.getByTestId('goal-chip')).toHaveCount(0);
    });

    test('a refused clear puts the chip back and says so', async ({ page }) => {
      await page.route('**/api/chats/*/goal', (r) =>
        r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"nope"}' }),
      );
      await page.goto(chat('chat_goal_open'));
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-clear-btn').click();
      await expect(page.getByTestId('goal-chip')).toBeVisible();
      await expect(page.getByTestId('toast').first()).toBeVisible();
    });

    test('Needs you lists one item per line and sits on the composer', async ({ page }) => {
      await page.goto(chat('chat_goal_sequence'));
      const bar = page.getByTestId('needs-you-bar');
      await expect(bar.locator('li')).toHaveCount(6);
      await expect(bar).toContainText('Goal: Cadence in-chat calls designed');
      await expect(page.getByTestId('composer-input')).toHaveAttribute(
        'placeholder',
        'Answer, or say what to change',
      );
      const b = (await bar.boundingBox())!;
      const c = (await page.getByTestId('composer-input').boundingBox())!;
      expect(b.y + b.height).toBeLessThanOrEqual(c.y + 1);
      await page.screenshot({ path: `${SHOTS}/${name}-needs-you.png` });
    });

    test('timeline rows: started shows what the agent was told, checked shows the ask and answer', async ({
      page,
    }) => {
      await page.goto(chat('chat_goal_sequence'));
      const rows = page.locator('[data-line-type="goal"]');
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0)).toContainText('Goal started');
      await rows.nth(0).locator('button.sl-main').click();
      await expect(rows.nth(0).getByTestId('system-line-body')).toContainText(
        'Your goal: Cadence in-chat calls designed',
      );
      await expect(rows.nth(1)).toContainText('Goal checked');
      await expect(rows.nth(1)).toContainText('1 of 3 done');
      await rows.nth(1).locator('button.sl-main').click();
      const body = rows.nth(1).getByTestId('system-line-body');
      await expect(body).toContainText('Did you review the Pad?');
      await expect(body).toContainText('Not yet, answering now.');
      await page.screenshot({ path: `${SHOTS}/${name}-timeline.png` });
    });
  });
}
