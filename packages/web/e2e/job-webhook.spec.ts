import { test, expect } from '@playwright/test';
import { cronJob, editJob, stubEditor } from './support/jobEditor.js';

const HOOK = cronJob({
  id: 'j_hook',
  name: 'Patch Updates',
  trigger: { type: 'webhook', scheme: 'todoist', secret: 's3cret' },
  action: {
    type: 'continue',
    hostId: 'd1',
    folder: '/home/tom/projects/bus',
    prompt: 'Work the task.',
    key: '{{payload.event_data.id}}',
  },
});

test.describe('webhook', () => {
  test('a saved webhook shows its source, filter and URL to copy', async ({ page }) => {
    await stubEditor(page, { jobs: [HOOK] });
    await page.goto(editJob('j_hook'));
    await expect(page.getByTestId('job-webhook-source-todoist')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('job-webhook-url')).toHaveValue(/\/api\/webhooks\/j_hook$/);
    await expect(page.getByTestId('job-filter')).toBeVisible();
    await expect(page.getByTestId('job-webhook-secret')).toHaveValue('s3cret');
  });

  test('its chat is one per Todoist task, keyed on the task', async ({ page }) => {
    await stubEditor(page, { jobs: [HOOK] });
    await page.goto(editJob('j_hook'));
    await expect(page.getByTestId('job-chat-mode')).toHaveValue('item');
    await expect(page.getByTestId('job-chat-mode').locator('option:checked')).toHaveText(
      'One chat per Todoist task',
    );
    await expect(page.getByTestId('job-ensure-key')).toHaveValue('{{payload.event_data.id}}');
  });

  test('changing the source posts the scheme and keeps the secret', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [HOOK] });
    await page.goto(editJob('j_hook'));
    await page.getByTestId('job-webhook-source-github').click();
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['trigger'])
      .toEqual({ type: 'webhook', scheme: 'github', secret: 's3cret' });
  });

  test('Home Assistant is a bearer token, and can generate one', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [HOOK] });
    await page.goto(editJob('j_hook'));
    await page.getByTestId('job-webhook-source-homeassistant').click();
    await page.getByTestId('job-bearer-generate').click();
    await expect(page.getByTestId('job-webhook-secret')).toHaveValue(/^[0-9a-f]{64}$/);
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches[0]?.['trigger']).toMatchObject({ scheme: 'bearer' });
  });

  test('another job’s webhook picks from the webhook jobs and no others', async ({ page }) => {
    const writes = await stubEditor(page, {
      jobs: [
        HOOK,
        cronJob({ id: 'j_other', name: 'Sched' }),
        cronJob({ id: 'j_tap', name: 'Listener', trigger: { type: 'tap', jobId: 'j_hook' } }),
      ],
    });
    await page.goto(editJob('j_tap'));
    await expect(page.getByTestId('job-webhook-source-tap')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const picker = page.getByTestId('job-tap-id');
    await expect(picker).toHaveValue('j_hook');
    await expect(picker.locator('option:not([disabled])')).toHaveText(['Patch Updates']);
    await page.getByTestId('job-name').fill('Listener 2');
    await page.getByTestId('job-save').click();
    await expect.poll(() => writes.patches).toEqual([{ name: 'Listener 2' }]);
  });

  test('a job that follows another is a read-only step, not a trigger to edit', async ({
    page,
  }) => {
    await stubEditor(page, {
      jobs: [
        cronJob({ id: 'h', name: 'Deploy' }),
        cronJob({
          id: 's',
          name: 'Smoke',
          createdAt: 2,
          trigger: { type: 'follows', jobId: 'h', on: 'any' },
        }),
      ],
    });
    await page.goto(editJob('s'));
    await expect(page.getByTestId('job-follows')).toContainText('Step 1 of Deploy');
    await expect(page.getByTestId('job-follows')).toContainText('Always');
    await expect(page.getByTestId('job-when-schedule')).toHaveCount(0);
  });
});
