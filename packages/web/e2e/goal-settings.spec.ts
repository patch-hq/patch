import { test, expect } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Settings → Goals (spec/04 § Goals): the judge's instructions and model, and how often a chat that
// needs the user is reminded about.
for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 780 }],
] as const) {
  test.describe(`Settings → Goals — ${name}`, () => {
    test.use({ viewport });

    test('holds the judge instructions, judge model and needs-you reminder, and nothing else', async ({
      page,
    }) => {
      await stubSettingsApi(page, {});
      await page.goto(settingsUrl('goals'));
      await expect(page.getByTestId('prompt-goal.judge.guidance-open')).toBeVisible();
      await expect(page.getByTestId('goal-model')).toBeVisible();
      await expect(page.getByTestId('needs-you-reminder')).toBeVisible();
      await expect(page.getByTestId('prompt-goal.judge.core-open')).toHaveCount(0);
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `screenshots-goals/${name}-settings.png` });
    });
  });
}
