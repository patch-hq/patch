import { test, expect } from '@playwright/test';
import { NEW_JOB, cronJob, editJob, stubEditor } from './support/jobEditor.js';

// The job editor's Model field is the New chat list with one extra leading
// choice, "Job default", which stores no model (spec/14 § Jobs view).

const hosts = [{ hostId: 'd1', roots: ['/home/tom/projects/bus'], recent: [] }];
const models = () => [
  { id: 'claude-opus-5', label: 'Opus 5' },
  { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5' },
];

test('search narrows the list and the job default stays', async ({ page }) => {
  await stubEditor(page, { hosts, models });
  await page.goto(NEW_JOB);
  const field = page.getByTestId('job-spawn-model');
  await field.click();
  await page.getByTestId('model-search').fill('haiku');
  await expect(page.getByTestId('model-option-claude-haiku-4-5')).toBeVisible();
  await expect(page.getByTestId('model-option-claude-opus-5')).toHaveCount(0);
  await expect(page.getByTestId('model-lead')).toBeVisible();
});

test('a picked model is saved, and Job default takes it back', async ({ page }) => {
  const writes = await stubEditor(page, { hosts, models });
  await page.goto(NEW_JOB);
  const field = page.getByTestId('job-spawn-model');
  await field.click();
  await page.getByTestId('model-option-claude-haiku-4-5').click();
  await expect(field).toContainText('Haiku 4.5');
  await field.click();
  await page.getByTestId('model-lead').click();
  await expect(field).toHaveText(/^Job default · /);
  await field.click();
  await page.getByTestId('model-option-claude-haiku-4-5').click();
  await page.getByTestId('job-name').fill('Pinned');
  await page.getByTestId('job-spawn-prompt').fill('go');
  await page.getByTestId('job-save').click();
  await expect
    .poll(() => writes.creates[0]?.['action'])
    .toMatchObject({ model: 'claude-haiku-4-5' });
});

test('a saved model the list lacks is kept through an unrelated edit', async ({ page }) => {
  const job = cronJob();
  (job['action'] as Record<string, unknown>)['model'] = 'claude-retired-1';
  const writes = await stubEditor(page, { hosts, models, jobs: [job] });
  await page.goto(editJob('j_cron'));
  await expect(page.getByTestId('job-spawn-model')).toContainText('Retired 1');
  await page.getByTestId('job-name').fill('Renamed');
  await page.getByTestId('job-save').click();
  await expect.poll(() => writes.patches.length).toBe(1);
  const action = writes.patches[0]?.['action'] as Record<string, unknown> | undefined;
  expect(action === undefined || action['model'] === 'claude-retired-1').toBe(true);
});

test('a failed load is said in words, with Retry, and the job default stays', async ({ page }) => {
  await stubEditor(page, { hosts, modelsError: { status: 504, error: 'daemon_timeout' } });
  await page.goto(NEW_JOB);
  await page.getByTestId('job-spawn-model').click();
  await expect(page.getByTestId('model-popup-error')).toContainText('Host not answering');
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(page.getByTestId('model-lead')).toBeVisible();
});
