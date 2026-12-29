import { test, expect } from '@playwright/test';
import { NEW_JOB, cronJob, editJob, stubEditor } from './support/jobEditor.js';

// The schedule box: words in, cron out, with the zone it is read in.

const trigger = (writes: Array<Record<string, unknown>>) => writes[0]?.['trigger'];

test.describe('schedule', () => {
  test('a saved schedule reads back in words, with when it next runs', async ({ page }) => {
    await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-schedule-nl')).toHaveValue('Mondays at 7am');
    await expect(page.getByTestId('job-schedule-preview')).toContainText('Next');
    // The zone is not a field of its own.
    await expect(page.getByTestId('job-cron-timezone')).toHaveCount(0);
  });

  test('a zone unlike the account’s is named, and kept when only the name changes', async ({
    page,
  }) => {
    const tokyo = cronJob({
      trigger: { type: 'cron', expression: '0 7 * * 1', timezone: 'Asia/Tokyo' },
    });
    const writes = await stubEditor(page, { jobs: [tokyo] });
    await page.goto(editJob('j_cron'));
    await expect(page.getByTestId('job-schedule-preview')).toContainText('Asia/Tokyo');
    await page.getByTestId('job-name').fill('Renamed');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches).toEqual([{ name: 'Renamed' }]);
  });

  test('a typed phrase is read in the account’s zone', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-schedule-nl').fill('every weekday at 9am');
    await expect(page.getByTestId('job-schedule-preview')).toContainText('Next');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => trigger(writes.patches))
      .toEqual({ type: 'cron', expression: '0 9 * * 1-5', timezone: 'Europe/London' });
  });

  test('a cron expression typed in the same box is read too', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [cronJob()] });
    await page.goto(editJob('j_cron'));
    await page.getByTestId('job-schedule-nl').fill('*/15 * * * *');
    await expect(page.getByTestId('job-schedule-preview')).toContainText('Next');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => trigger(writes.patches))
      .toMatchObject({ type: 'cron', expression: '*/15 * * * *' });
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
    await page.getByTestId('job-starts-webhook').click();
    await expect(page.getByTestId('job-schedule-nl')).toHaveCount(0);
    await page.getByTestId('job-starts-schedule').click();
    await expect(page.getByTestId('job-schedule-nl')).toHaveValue('Mondays at 7am');
    await expect(page.getByTestId('job-editor-unsaved')).toHaveCount(0);
  });
});
