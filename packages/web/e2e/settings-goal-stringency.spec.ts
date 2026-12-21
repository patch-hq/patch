import { test, expect } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Settings → Goals → Stringency: how far the goal judge trusts the agent
// (spec/04 § Goals). A shared setting written to the server.
test.describe('Settings → Goals → Stringency', () => {
  test('offers levels 1 to 3, reads 2 by default and writes the choice to the server', async ({
    page,
  }) => {
    const server = await stubSettingsApi(page);
    await page.goto(settingsUrl('goals'));
    const pills = page.getByTestId('goal-stringency');
    await expect(page.getByTestId('goal-stringency-2')).toHaveAttribute('aria-pressed', 'true');
    expect(await pills.getByRole('button').allTextContents()).toEqual([
      '1 · Trust the agent',
      '2 · Review',
      '3 · Full verification',
    ]);
    await page.screenshot({ path: process.env['GS_SHOT'] ?? 'test-results/goal-stringency.png' });
    await page.getByTestId('goal-stringency-3').click();
    await expect.poll(() => server.patches).toContainEqual({ goalStringency: 3 });
  });
});
