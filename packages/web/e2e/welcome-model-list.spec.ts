// The model step with many models (spec/05 § Desktop first run): expanding
// "More models" once cut the list off in a capped box with no scrollbar.
import { test, expect } from '@playwright/test';
import { stubSettingsApi } from './settingsHarness.js';
const CAT = {
  models: [
    'fable-5-2',
    'opus-5-5',
    'sonnet-5-5',
    'haiku-5-5',
    'opus-5',
    'sonnet-5',
    'haiku-4-5',
    'opus-4-5',
    'sonnet-4-5',
  ].map((m) => ({ id: `claude-${m}`, label: m })),
  fetchedAt: '2026-01-01T00:00:00.000Z',
};
test('the expanded model list is never cut off; the last model and Continue can be reached', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 640 });
  await page.route('**/api/models*', (r) => r.fulfill({ json: CAT }));
  await stubSettingsApi(page, {
    secrets: { claude: [{ id: 'c1', label: 'Claude 1', connected: true }] } as never,
  });
  await page.goto('/app/dev-harness.html?route=/welcome?machine=server&models=route');
  await page.getByTestId('welcome-next').click();
  await page.getByTestId('welcome-next').click();
  await page.getByTestId('welcome-model-more').click();
  const last = page.getByTestId('welcome-model-claude-sonnet-4-5');
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await page.getByTestId('welcome-next').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('welcome-next')).toBeInViewport();
});
