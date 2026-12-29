import { test, expect } from '@playwright/test';
import { cronJob, editJob, stubEditor } from './support/jobEditor.js';

// More options: If already running, Active time, and what a one-off keeps.

const open = async (page: import('@playwright/test').Page, job = cronJob()) => {
  const writes = await stubEditor(page, { jobs: [job] });
  await page.goto(editJob(String(job['id'])));
  await page.getByTestId('job-more-toggle').click();
  return writes;
};

test.describe('if already running', () => {
  test('starts another by default; Queue reveals how many at a time and what for each', async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByTestId('job-running-parallel')).toHaveClass(/on/);
    await expect(page.getByTestId('job-queue-limit')).toHaveCount(0);
    await page.getByTestId('job-running-queue').click();
    await expect(page.getByTestId('job-queue-limit')).toBeVisible();
    await expect(page.getByTestId('job-queue-key')).toBeVisible();
  });

  const check = { hostId: 'd1', folder: '/work', command: 'exit 0' };

  test('Skip has nothing to be "for each" of', async ({ page }) => {
    await open(page, cronJob({ gate: check, queueing: { mode: 'queue', concurrency: 1 } }));
    await expect(page.getByTestId('job-running-queue')).toHaveText('Skip');
    await expect(page.getByTestId('job-queue-limit')).toBeVisible();
    await expect(page.getByTestId('job-queue-key')).toHaveCount(0);
  });

  test('a stored "for each" still shows under Skip', async ({ page }) => {
    await open(
      page,
      cronJob({ gate: check, queueing: { mode: 'queue', concurrency: 1, key: '{{x}}' } }),
    );
    await expect(page.getByTestId('job-queue-key')).toHaveValue('{{x}}');
  });

  test('a limit and a key are posted together', async ({ page }) => {
    const writes = await open(page);
    await page.getByTestId('job-running-queue').click();
    await page.getByTestId('job-queue-limit').fill('2');
    await page.getByTestId('job-queue-key').fill('{{payload.id}}');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches)
      .toEqual([{ queueing: { mode: 'queue', concurrency: 2, key: '{{payload.id}}' } }]);
  });

  test('Same chat shows its resets, in minutes', async ({ page }) => {
    const writes = await open(page);
    await page.getByTestId('job-running-append').click();
    await expect(page.getByTestId('job-append-idle')).toBeVisible();
    await page.getByTestId('job-append-idle').fill('30');
    await page.getByTestId('job-save').click();
    // This job's action keeps its chat, so Same chat is allowed.
    await expect
      .poll(
        () => (writes.patches[0]?.['queueing'] as { mode?: string; idleTimeoutMs?: number })?.mode,
      )
      .toBe('append');
    expect((writes.patches[0]?.['queueing'] as { idleTimeoutMs?: number }).idleTimeoutMs).toBe(
      1_800_000,
    );
  });

  test('Same chat is not offered where every run starts a new chat', async ({ page }) => {
    await open(
      page,
      cronJob({ action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'p' } }),
    );
    await expect(page.getByTestId('job-running-queue')).toBeVisible();
    await expect(page.getByTestId('job-running-append')).toHaveCount(0);
  });

  test('a limit stored both ways is refused where it is set, and More opens to show it', async ({
    page,
  }) => {
    const writes = await stubEditor(page, {
      jobs: [cronJob({ concurrency: 2, queueing: { mode: 'queue' } })],
    });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-more')).toHaveAttribute('data-open', 'false');
    await page.getByTestId('job-name').fill('x');
    await page.getByTestId('job-save').click();
    await expect(page.getByText(/not both/)).toBeVisible();
    await expect(page.getByTestId('job-more')).toHaveAttribute('data-open', 'true');
    expect(writes.patches).toEqual([]);
  });
});

test.describe('a one-off', () => {
  test('is chosen in the Job row for any trigger, and written only when changed', async ({
    page,
  }) => {
    const writes = await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-kind-oneOff').click();
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => (writes.patches[0] as { oneOff?: boolean } | undefined)?.oneOff)
      .toBe(true);
  });
});

test.describe('active time', () => {
  test('a saved concurrency the form does not draw is kept, and a retired timeout is not sent', async ({
    page,
  }) => {
    const writes = await stubEditor(page, {
      jobs: [cronJob({ timeoutMinutes: 30, concurrency: 2 })],
    });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-name').fill('Renamed');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches).toEqual([{ name: 'Renamed' }]);
  });

  test('hours default to working hours, with days to pick', async ({ page }) => {
    const writes = await open(page);
    await expect(page.getByTestId('job-window-start')).toHaveCount(0);
    await page.getByTestId('job-hours-between').click();
    await expect(page.getByTestId('job-window-start')).toHaveValue('09:00');
    await page.getByTestId('job-days-some').click();
    // Some days starts on Monday to Friday; take off Monday and Friday.
    await page.getByTestId('job-window-day-1').click();
    await page.getByTestId('job-window-day-5').click();
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => (writes.patches[0]?.['window'] as { days?: number[] } | undefined)?.days)
      .toEqual([2, 3, 4]);
  });

  test('a last day before the first day is refused', async ({ page }) => {
    const writes = await open(page);
    await page.getByTestId('job-date-start').fill('2027-06-01');
    await page.getByTestId('job-date-stop').fill('2027-05-01');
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
        trigger: { type: 'webhook', address: 'a_hook' },
        filter: 'payload.foo = "bar"',
      }),
    );
    await page.getByTestId('job-date-start').fill('2027-05-01');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['filter'])
      .toMatch(/^now >= ".*" and payload\.foo = "bar"$/);
  });
});
