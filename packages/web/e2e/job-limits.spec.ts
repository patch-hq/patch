import { test, expect } from '@playwright/test';
import { cronJob, editJob, stubEditor } from './support/jobEditor.js';

// More options → Limits: dates, active hours, concurrency, timeout, queueing and lifecycle.

const open = async (page: import('@playwright/test').Page, job = cronJob()) => {
  const writes = await stubEditor(page, { jobs: [job] });
  await page.goto(editJob(String(job['id'])));
  await page.getByTestId('job-more-toggle').click();
  return writes;
};

test.describe('queueing', () => {
  test('is the default until a mode is chosen; queue reveals its limit and per-subject key', async ({
    page,
  }) => {
    await open(page);
    const mode = page.getByTestId('job-queue-mode');
    await expect(mode).toHaveValue('none');
    await expect(page.getByTestId('job-queue-limit')).toHaveCount(0);
    await mode.selectOption('queue');
    await expect(page.getByTestId('job-queue-limit')).toBeVisible();
    await expect(page.getByTestId('job-queue-key')).toBeVisible();
  });

  test('a queue limit and key are posted together', async ({ page }) => {
    const writes = await open(page);
    await page.getByTestId('job-queue-mode').selectOption('queue');
    await page.getByTestId('job-queue-limit').fill('2');
    await page.getByTestId('job-queue-key').fill('{{payload.id}}');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches)
      .toEqual([{ queueing: { mode: 'queue', concurrency: 2, key: '{{payload.id}}' } }]);
  });

  test('append shows its resets, in minutes, and needs a chat that is kept', async ({ page }) => {
    const writes = await open(page);
    await page.getByTestId('job-queue-mode').selectOption('append');
    await expect(page.getByTestId('job-append-idle')).toBeVisible();
    await page.getByTestId('job-append-idle').fill('30');
    await page.getByTestId('job-save').click();
    // Append only works with a chat that is kept: this job's action is a continue, so it saves.
    await expect
      .poll(() => writes.patches)
      .toEqual([{ queueing: { mode: 'append', idleTimeoutMs: 1_800_000 } }]);
  });

  test('append on a new chat each run is refused where it is set', async ({ page }) => {
    const writes = await open(
      page,
      cronJob({ action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'p' } }),
    );
    await page.getByTestId('job-queue-mode').selectOption('append');
    await page.getByTestId('job-save').click();
    await expect(page.getByText('Append needs a chat that is kept between runs')).toBeVisible();
    expect(writes.patches).toEqual([]);
  });

  test('a limit set both as a queue and as a concurrency limit is refused', async ({ page }) => {
    await open(page);
    await page.getByTestId('job-concurrency').fill('2');
    await page.getByTestId('job-queue-mode').selectOption('queue');
    await expect(page.getByText(/not both/)).toBeVisible();
  });
});

test.describe('lifecycle', () => {
  test('one-off is for any trigger; wake host only appears for cron', async ({ page }) => {
    await open(page);
    await expect(page.getByTestId('job-one-off')).toBeAttached();
    await expect(page.getByTestId('job-wake-host')).toBeAttached();
    await page.getByTestId('job-when-webhook').click();
    await expect(page.getByTestId('job-one-off')).toBeAttached();
    await expect(page.getByTestId('job-wake-host')).toHaveCount(0);
  });

  test('both write only when changed, and the closed header says so', async ({ page }) => {
    const writes = await open(page);
    await page.getByTestId('job-one-off').evaluate((el) => (el as HTMLInputElement).click());
    await page.getByTestId('job-wake-host').evaluate((el) => (el as HTMLInputElement).click());
    await expect(page.getByTestId('job-more-toggle')).toContainText('One-off');
    await expect(page.getByTestId('job-more-toggle')).toContainText('Wake host');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches).toEqual([{ oneOff: true, wakeHost: true }]);
  });

  test('a stored wake host on a webhook is shown as the problem it is', async ({ page }) => {
    await stubEditor(page, {
      jobs: [cronJob({ trigger: { type: 'webhook', check: { type: 'none' } }, wakeHost: true })],
    });
    await page.goto(editJob('j_cron'));
    // The closed section opens itself to show it.
    await expect(page.getByText('Wake host needs a cron schedule')).toBeVisible();
  });
});

test.describe('limits', () => {
  test('timeout and concurrency post as numbers, and clear with null', async ({ page }) => {
    const writes = await open(page, cronJob({ timeoutMinutes: 30, concurrency: 2 }));
    await expect(page.getByTestId('job-timeout-minutes')).toHaveValue('30');
    await page.getByTestId('job-timeout-minutes').fill('45');
    await page.getByTestId('job-concurrency').fill('');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches).toEqual([{ timeoutMinutes: 45, concurrency: null }]);
  });

  test('active hours default to working hours in the account zone, with days to pick', async ({
    page,
  }) => {
    const writes = await open(page);
    await expect(page.getByTestId('job-window-start')).toHaveCount(0);
    await page.getByTestId('job-window-on').evaluate((el) => (el as HTMLInputElement).click());
    await expect(page.getByTestId('job-window-start')).toHaveValue('09:00');
    await page.getByTestId('job-window-day-1').click();
    await page.getByTestId('job-window-day-5').click();
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => (writes.patches[0]?.['window'] as { days?: number[] } | undefined)?.days)
      .toEqual([1, 5]);
  });

  test('an end before the start is refused', async ({ page }) => {
    const writes = await open(page);
    await page.getByTestId('job-date-start').fill('2027-06-01 09:00');
    await page.getByTestId('job-date-stop').fill('2027-05-01 09:00');
    await page.getByTestId('job-save').click();
    await expect(page.getByText('Start is after end')).toBeVisible();
    expect(writes.patches).toEqual([]);
  });

  test('a date range is folded into the filter, keeping a custom filter alongside', async ({
    page,
  }) => {
    const writes = await open(
      page,
      cronJob({
        trigger: { type: 'webhook', check: { type: 'none' } },
        filter: 'payload.foo = "bar"',
      }),
    );
    await page.getByTestId('job-date-start').fill('2027-05-01 16:00');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['filter'])
      .toMatch(/^now >= ".*" and payload\.foo = "bar"$/);
  });
});
