import { test, expect } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// The autonomy prompt is multi-line text: plain Enter must put a newline in it
// on every surface that edits it. Real keystrokes, because the bug was a key
// handler swallowing them.

test('Prompts page: Enter in the autonomy prompt adds a newline', async ({ page }) => {
  await stubSettingsApi(page);
  await page.goto(settingsUrl('prompts'));
  await page.getByTestId('prompt-job-autonomy-mode-custom').click();
  const box = page.getByTestId('prompt-job-autonomy-text');
  await box.fill('one');
  await box.press('End');
  await box.press('Enter');
  await box.pressSequentially('two');
  await expect(box).toHaveValue('one\ntwo');
});

test('Jobs defaults: Enter in the autonomy prompt adds a newline', async ({ page }) => {
  await stubSettingsApi(page);
  await page.goto(settingsUrl('jobs'));
  await page.getByTestId('job-autonomy-prompt-default-edit').click();
  const box = page.getByTestId('job-autonomy-prompt-default');
  await box.fill('one');
  await box.press('Enter');
  await box.pressSequentially('two');
  await expect(box).toHaveValue('one\ntwo');
});
