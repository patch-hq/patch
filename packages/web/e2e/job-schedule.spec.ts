import { test, expect } from '@playwright/test';
import { NEW_JOB, cronJob, editJob, stubEditor } from './support/jobEditor.js';

// The schedule box: words in, cron out, with the zone it is read in.

const trigger = (writes: Array<Record<string, unknown>>) => writes[0]?.['trigger'];

test.describe('schedule', () => {
  test('a saved schedule reads back in words, with its zone and a way to change it', async ({
    page,
  }) => {
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-schedule-nl')).toHaveValue('Mondays at 7am');
    await expect(page.getByTestId('job-schedule-preview')).toContainText('Mon 07:00 London');
    await expect(page.getByTestId('job-cron-timezone')).toHaveCount(0);
    await page.getByRole('button', { name: 'Time zone' }).click();
    await expect(page.getByTestId('job-cron-timezone')).toHaveValue('Europe/London');
  });

  test('the zone list offers UTC first, then real zones', async ({ page }) => {
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByRole('button', { name: 'Time zone' }).click();
    const options = await page.getByTestId('job-cron-timezone').locator('option').allTextContents();
    expect(options[0]).toBe('UTC');
    expect(options).toContain('America/New_York');
  });

  test('changing the zone posts it with the expression unchanged', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByRole('button', { name: 'Time zone' }).click();
    await page.getByTestId('job-cron-timezone').selectOption('Asia/Tokyo');
    await expect(page.getByTestId('job-schedule-preview')).toContainText('Tokyo');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => trigger(writes.patches))
      .toEqual({ type: 'cron', expression: '0 7 * * 1', timezone: 'Asia/Tokyo' });
  });

  test('choosing UTC omits the zone entirely', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByRole('button', { name: 'Time zone' }).click();
    await page.getByTestId('job-cron-timezone').selectOption('UTC');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => trigger(writes.patches))
      .toEqual({ type: 'cron', expression: '0 7 * * 1' });
  });

  test('a typed phrase keeps the zone, and the raw cron is behind a link', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-schedule-nl').fill('every weekday at 9am');
    await expect(page.getByTestId('job-schedule-preview')).toContainText('Weekdays 09:00 London');
    await expect(page.getByTestId('job-schedule-raw')).toHaveCount(0);
    await page.getByTestId('job-schedule-raw-toggle').click();
    await expect(page.getByTestId('job-schedule-raw')).toHaveValue('0 9 * * 1-5');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => trigger(writes.patches))
      .toEqual({ type: 'cron', expression: '0 9 * * 1-5', timezone: 'Europe/London' });
  });

  test('editing the raw cron updates the words', async ({ page }) => {
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-schedule-raw-toggle').click();
    await page.getByTestId('job-schedule-raw').fill('*/15 * * * *');
    await expect(page.getByTestId('job-schedule-nl')).toHaveValue('every 15 minutes');
    await expect(page.getByTestId('job-schedule-preview')).toContainText('Every 15 min');
  });

  test('shows the next fire the server reports, and none it did not', async ({ page }) => {
    const next = Date.UTC(2031, 0, 6, 7);
    await stubEditor(page, { jobs: [cronJob({ nextFireAt: next }), cronJob({ id: 'j_two' })] });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-schedule-preview')).toContainText('next');
    await page.goto(editJob('j_two'));
    await expect(page.getByTestId('job-schedule-nl')).toBeVisible();
    await expect(page.getByTestId('job-schedule-preview')).not.toContainText('next');
  });

  test('words it cannot read are refused, and the AI translate turns them into a rule', async ({
    page,
  }) => {
    const writes = await stubEditor(page);
    let asked: unknown;
    await page.route('**/api/jobs/recurrence/translate', (route) => {
      asked = JSON.parse(route.request().postData() ?? '{}');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          rrule: 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYHOUR=9;BYMINUTE=0',
          description: 'third Sunday of the month',
        }),
      });
    });
    await page.goto(NEW_JOB);
    await page.getByTestId('job-name').fill('Monthly');
    await page.getByTestId('job-spawn-prompt').fill('go');
    await page.getByTestId('job-schedule-nl').fill('third sunday of the month');
    await expect(page.getByText('Not a schedule I can read')).toBeVisible();
    await page.getByTestId('job-save').click();
    expect(writes.creates).toEqual([]);

    await page.getByTestId('job-schedule-translate').click();
    await expect(page.getByText('Not a schedule I can read')).toHaveCount(0);
    expect(asked).toMatchObject({ phrase: 'third sunday of the month' });
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.creates.length).toBe(1);
    expect(writes.creates[0]?.['trigger']).toMatchObject({
      type: 'recurrence',
      rrule: 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYHOUR=9;BYMINUTE=0',
    });
  });

  test('a webhook job has no schedule box, and switching back restores the saved one', async ({
    page,
  }) => {
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-when-webhook').click();
    await expect(page.getByTestId('job-schedule-nl')).toHaveCount(0);
    await page.getByTestId('job-when-schedule').click();
    await expect(page.getByTestId('job-schedule-nl')).toHaveValue('Mondays at 7am');
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
  });
});
