import { test, expect } from '@playwright/test';

// Real-browser e2e (dev harness) for the scheduled-job tick bar: a chat that a
// recurring job re-prompts shows a persistent bar under the header, stacked with
// the wake bar. `chat_job_ticks` is
// served a cron */5 job whose next fire is ~2m 14s out.
const HARNESS = '/app/dev-harness.html?chat=chat_job_ticks';

test.describe('job tick bar', () => {
  test('shows name, cadence and a live countdown', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('job-tick-bar')).toBeVisible();
    await expect(page.getByTestId('job-tick-name')).toHaveText('Resume Cadence Delivery');
    await expect(page.getByTestId('job-tick-schedule')).toHaveText('every 5m');
    const countdown = page.getByTestId('job-tick-countdown');
    await expect(countdown).toHaveText(/next 2m \d+s/);
    const first = await countdown.textContent();
    await expect.poll(async () => countdown.textContent(), { timeout: 5000 }).not.toBe(first);
  });

  test('a chat no job targets shows no bar', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_md');
    await expect(page.getByTestId('chat-main')).toBeVisible();
    await expect(page.getByTestId('job-tick-bar')).toHaveCount(0);
  });
});
