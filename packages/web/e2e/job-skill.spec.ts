import { test, expect } from '@playwright/test';
import { cronJob, editJob, stubEditor } from './support/jobEditor.js';

test('a failed skills load is said, keeps the saved skill, and Retry loads the list', async ({
  page,
}) => {
  await stubEditor(page, { jobs: [cronJob()], skills: { skills: ['culture-week', 'plant'] } });
  let reachable = false;
  await page.route('**/api/skills**', (r) =>
    reachable
      ? r.fallback()
      : r.fulfill({
          status: 504,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'daemon_timeout' }),
        }),
  );
  await page.goto(editJob('j_cron'));
  const problem = page.getByTestId('job-spawn-skill-error');
  const field = page.getByTestId('job-spawn-skill');
  await expect(problem).toContainText('Couldn’t load skills');
  await expect(field).toHaveValue('culture-week');
  await expect(field).not.toContainText('No skills in this folder');
  reachable = true;
  await problem.getByRole('button', { name: 'Retry' }).click();
  await expect(problem).toHaveCount(0);
  await expect(field).toContainText('plant');
  await expect(field).toHaveValue('culture-week');
});

test('a folder with no skills says so, with no problem shown', async ({ page }) => {
  await stubEditor(page, { jobs: [cronJob()], skills: { skills: [] } });
  await page.goto(editJob('j_cron'));
  await expect(page.getByTestId('job-spawn-skill')).toContainText('No skills in this folder');
  await expect(page.getByTestId('job-spawn-skill-error')).toHaveCount(0);
});

test('a retry that hangs can be retried, and the new ask replaces it', async ({ page }) => {
  await stubEditor(page, { jobs: [cronJob()], skills: { skills: ['plant'] } });
  let host: 'refuses' | 'hangs' | 'answers' = 'refuses';
  await page.route('**/api/skills**', (r) => {
    if (host === 'answers') return r.fallback();
    if (host === 'hangs') return undefined;
    return r.fulfill({ status: 504, json: { error: 'daemon_timeout' } });
  });
  await page.goto(editJob('j_cron'));
  const problem = page.getByTestId('job-spawn-skill-error');
  const retry = problem.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  host = 'hangs';
  await retry.click();
  await expect(problem).toContainText('Retrying…');
  await expect(retry).toBeEnabled();
  host = 'answers';
  await retry.click();
  await expect(page.getByTestId('job-spawn-skill')).toContainText('plant');
  await expect(problem).toHaveCount(0);
});
