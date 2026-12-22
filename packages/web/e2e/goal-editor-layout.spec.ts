import { test, expect } from '@playwright/test';

// The goal editor and Settings → Goals laid out as designed (spec/04 § Goals): numbered goals with
// optional items and per-goal judge instructions, no strictness, check-in or reminder fields.
const SHOTS = 'screenshots-goals';

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 780 }],
] as const) {
  test.describe(`goal editor layout — ${name}`, () => {
    test.use({ viewport });

    test('numbered goals, items, judge instructions, Draft from chat; nothing else to set', async ({
      page,
    }) => {
      await page.goto('/app/dev-harness.html?chat=chat_goal_ember');
      await page.getByTestId('goal-chip').click();
      await page.getByTestId('goal-edit-link').click();
      const cards = page.getByTestId('goal-card');
      await expect(cards).toHaveCount(4);
      await expect(cards.nth(2).getByTestId('goal-item')).toHaveCount(4);
      await expect(cards.nth(2).getByTestId('goal-add-instructions')).toBeVisible();
      await cards.nth(2).getByTestId('goal-add-instructions').click();
      await expect(cards.nth(2).getByTestId('goal-instructions')).toBeVisible();
      await expect(page.getByTestId('goal-draft')).toBeVisible();
      await expect(page.getByTestId('goal-strictness')).toHaveCount(0);
      await expect(page.getByTestId('goal-checkin-unit')).toHaveCount(0);
      const modal = (await page.getByTestId('goal-edit-modal').boundingBox())!;
      expect(modal.x).toBeGreaterThanOrEqual(0);
      expect(modal.x + modal.width).toBeLessThanOrEqual(viewport.width);
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${SHOTS}/${name}-editor.png` });
    });
  });
}
