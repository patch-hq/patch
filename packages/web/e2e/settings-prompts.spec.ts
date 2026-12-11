import { test, expect } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Every prompt lives on the page for its feature; the old Prompts address
// opens the Agent page, where the agent's own prompts are.

test('Agent page: edit the check-in, save, and reset it to the default', async ({ page }) => {
  const server = await stubSettingsApi(page);
  await page.goto(settingsUrl('prompts'));
  const shown = page.getByTestId('prompt-watch-check-in-shown');
  await expect(shown).toContainText('Background task');
  await page.getByTestId('prompt-watch-check-in-edit').click();
  await page.getByTestId('prompt-watch-check-in-text').fill('Still alive?');
  await page.getByTestId('prompt-watch-check-in-save').click();
  await expect.poll(() => server.patches).toContainEqual({ watchCheckInPrompt: 'Still alive?' });
  await page.getByTestId('prompt-watch-check-in-edit').click();
  await page.getByTestId('prompt-watch-check-in-reset').click();
  await expect
    .poll(() => server.patches)
    .toContainEqual({ watchCheckInPrompt: expect.stringContaining('Background task') });
  for (const id of ['link-summary', 'job-autonomy', 'question-expired']) {
    await expect(page.getByTestId(`prompt-${id}`)).toBeVisible();
  }
  // The tools and system prompts belong to the provider, on Provider settings.
  await page.goto(settingsUrl('provider-settings'));
  for (const id of ['tools', 'system']) {
    await expect(page.getByTestId(`prompt-${id}`)).toBeVisible();
  }
});

test('Agent page: the check-in interval is written in minutes', async ({ page }) => {
  const server = await stubSettingsApi(page);
  await page.goto(settingsUrl('prompts'));
  await page.getByTestId('watch-check-in-minutes').fill('15');
  await expect.poll(() => server.patches).toContainEqual({ watchCheckInMinutes: 15 });
});

test('the old Prompts address opens the Agent page, which says what it is for', async ({
  page,
}) => {
  await stubSettingsApi(page);
  await page.goto(settingsUrl('prompts'));
  await expect(page.getByTestId('settings-agent')).toBeVisible();
  await expect(page.getByTestId('settings-intro')).toBeVisible();
});

test('Agent page: the question-timeout text is editable and resets to the default', async ({
  page,
}) => {
  const server = await stubSettingsApi(page);
  await page.goto(settingsUrl('prompts'));
  await expect(page.getByTestId('prompt-question-expired-shown')).toContainText('Do not stop');
  await page.getByTestId('prompt-question-expired-edit').click();
  await page.getByTestId('prompt-question-expired-text').fill('Keep going after {seconds}s.');
  await page.getByTestId('prompt-question-expired-save').click();
  await expect
    .poll(() => server.patches)
    .toContainEqual({ questionExpiredPrompt: 'Keep going after {seconds}s.' });
  await page.getByTestId('prompt-question-expired-edit').click();
  await page.getByTestId('prompt-question-expired-reset').click();
  await expect
    .poll(() => server.patches)
    .toContainEqual({ questionExpiredPrompt: expect.stringContaining('Do not stop') });
});
