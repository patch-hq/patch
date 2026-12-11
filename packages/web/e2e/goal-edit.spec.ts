import { test, expect } from '@playwright/test';

// Real-browser e2e for the goal row (spec/14 § Main chat panel — Goal bar).
// Real ChatRoute + real CSS via the dev harness, no backend. The goal text is
// edited in a modal, expandable in place, with metrics that wrap without clipping.
const HARNESS = '/app/dev-harness.html?chat=chat_tasks';
const LONG =
  'Ship the release by Friday with every migration applied, the changelog written, the APK published and the old goal text fully visible without truncation anywhere in the bar';

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 390, height: 780 }],
] as const) {
  test.describe(`goal row — ${name}`, () => {
    test.use({ viewport });

    test('the chip opens the controls; Edit goal opens a modal and saving posts the new goal', async ({
      page,
    }) => {
      let posted: unknown = null;
      await page.route('**/api/chats/*/goal', async (r) => {
        posted = r.request().postDataJSON();
        await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
      });
      await page.goto(HARNESS);
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-edit-link').click();
      const input = page.getByTestId('goal-edit-input');
      await expect(input).toBeFocused();
      await input.fill(LONG);
      await page.getByTestId('goal-edit-save').click();
      await expect(page.getByTestId('goal-edit-modal')).toHaveCount(0);
      await expect(page.getByTestId('goal-chip')).toHaveAttribute('title', LONG);
      await expect.poll(() => posted).toEqual({ goal: LONG });
    });

    test('a long goal is one line on the chip and wraps in the controls', async ({ page }) => {
      await page.route('**/api/chats/*/goal', (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }),
      );
      await page.goto(HARNESS);
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-edit-link').click();
      await page.getByTestId('goal-edit-input').fill(LONG);
      await page.getByTestId('goal-edit-save').click();
      const chip = page.getByTestId('goal-chip');
      expect((await chip.boundingBox())!.height).toBeLessThan(40);
      await chip.click();
      const goal = page.locator('.goal-controls-goal');
      await expect(goal).toHaveText(LONG);
      expect(await goal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const popover = (await page.getByTestId('goal-popover').boundingBox())!;
      expect(popover.x).toBeGreaterThanOrEqual(0);
      expect(popover.x + popover.width).toBeLessThanOrEqual(viewport.width);
    });

    test('the controls show the state, the checks and the way to clear', async ({ page }) => {
      await page.goto(HARNESS);
      await expect(page.getByTestId('goal-chip')).toContainText('Working');
      await page.getByTestId('goal-chip').click();
      await expect(page.getByTestId('goal-banner-meta')).toContainText('1 check');
      await expect(page.getByTestId('goal-clear-btn')).toBeVisible();
      await page.getByTestId('goal-edit-link').click();
      await expect(page.getByTestId('goal-edit-modal')).toBeVisible();
    });
  });
}
