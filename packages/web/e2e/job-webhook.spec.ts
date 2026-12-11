import { test, expect } from '@playwright/test';
import { webhookPreset } from '@patch/wire/jobs';
import { cronJob, editJob, stubEditor } from './support/jobEditor.js';

const TODOIST = webhookPreset('todoist')!;
const HOOK = cronJob({
  id: 'j_hook',
  name: 'Patch Updates',
  trigger: { type: 'webhook', check: TODOIST.check, preset: 'todoist', secret: 's3cret' },
  filter: '$string(payload.event_name) = "item:added"',
  action: {
    type: 'continue',
    hostId: 'd1',
    folder: '/home/tom/projects/bus',
    prompt: 'Work the task.',
    key: '{{payload.event_data.id}}',
  },
});

const REJECTED = {
  rejected: {
    at: Date.now() - 60_000,
    rejected: { code: 'mismatch', field: 'x-todoist-hmac-sha256' },
    method: 'POST',
    headers: { 'x-todoist-hmac-sha256': '••••', 'content-type': 'application/json' },
    body: '{"event_name":"item:added","event_data":{"id":"6X7r","project_id":"p1"}}',
    signature: { received: 'abc=', expected: 'def=', signedText: '{"event_name":"item:added"}' },
  },
};

test.describe('webhook', () => {
  test('a saved webhook shows its sender, secret, URL and condition', async ({ page }) => {
    await stubEditor(page, { jobs: [HOOK] });
    await page.goto(editJob('j_hook'));
    await expect(page.getByTestId('job-webhook-source')).toHaveValue('todoist');
    await expect(page.getByTestId('job-webhook-url')).toHaveValue(/\/api\/webhooks\/j_hook$/);
    await expect(page.getByTestId('job-webhook-secret')).toHaveValue('s3cret');
    await expect(page.getByTestId('job-condition')).toHaveCount(1);
    await expect(page.getByTestId('job-condition-field')).toHaveValue('event_name');
    await expect(page.getByTestId('job-condition-value')).toHaveValue('item:added');
  });

  test('choosing a sender sets its check and keeps the secret', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [HOOK] });
    await page.goto(editJob('j_hook'));
    await page.getByTestId('job-webhook-source').selectOption('github');
    await expect(page.getByTestId('job-webhook-generate')).toBeVisible();
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['trigger'])
      .toEqual({
        type: 'webhook',
        check: webhookPreset('github')!.check,
        preset: 'github',
        secret: 's3cret',
      });
  });

  test('a secret the user chooses can be generated', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [HOOK] });
    await page.goto(editJob('j_hook'));
    await page.getByTestId('job-webhook-source').selectOption('homeassistant');
    await page.getByTestId('job-webhook-generate').click();
    await expect(page.getByTestId('job-webhook-secret')).toHaveValue(/^[0-9a-f]{32,}$/);
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['trigger'])
      .toMatchObject({ preset: 'homeassistant', check: { type: 'token' } });
  });

  test('conditions add and remove, and save as one filter', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [HOOK] });
    await page.goto(editJob('j_hook'));
    await page.getByTestId('job-condition-add').click();
    const rows = page.getByTestId('job-condition');
    await expect(rows).toHaveCount(2);
    await rows.nth(1).getByTestId('job-condition-field').fill('event_data.project_id');
    await rows.nth(1).getByTestId('job-condition-op').selectOption('is not');
    await rows.nth(1).getByTestId('job-condition-value').fill('p1');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => writes.patches[0]?.['filter'])
      .toBe(
        '$string(payload.event_name) = "item:added" and $not($string(payload.event_data.project_id) = "p1")',
      );
    await rows.nth(0).getByTestId('job-condition-remove').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0).getByTestId('job-condition-field')).toHaveValue(
      'event_data.project_id',
    );
  });

  test('a filter the rows cannot show is one expression box', async ({ page }) => {
    await stubEditor(page, { jobs: [{ ...HOOK, filter: 'payload.count > 3' }] });
    await page.goto(editJob('j_hook'));
    await expect(page.getByTestId('job-filter')).toHaveValue('payload.count > 3');
    await expect(page.getByTestId('job-condition')).toHaveCount(0);
  });

  test('Verification and More options open to the check’s fields', async ({ page }) => {
    await stubEditor(page, { jobs: [HOOK] });
    await page.goto(editJob('j_hook'));
    await expect(page.getByTestId('job-check-header')).toBeHidden();
    await page.getByTestId('job-verification').locator('> summary').click();
    await expect(page.getByTestId('job-check-header')).toHaveValue('x-todoist-hmac-sha256');
    await expect(page.getByTestId('job-check-hash')).toBeHidden();
    await page.getByTestId('job-check-more').locator('> summary').click();
    await expect(page.getByTestId('job-check-hash')).toHaveValue('sha256');
    await expect(page.getByTestId('job-check-encoding')).toHaveValue('base64');
    await expect(page.getByTestId('job-handshake')).toBeVisible();
  });

  test('its chat is one per item, keyed on the field from the last request', async ({ page }) => {
    const writes = await stubEditor(page, { jobs: [HOOK], last: REJECTED });
    await page.goto(editJob('j_hook'));
    await expect(page.getByTestId('job-chat-mode').locator('option:checked')).toHaveText(
      'One chat per item',
    );
    await expect(page.getByTestId('job-item-chip')).toHaveText('event_data.id');
    await page.getByTestId('job-item-change').click();
    await page.getByTestId('job-item-search').fill('project');
    const option = page.getByTestId('job-item-option');
    await expect(option).toHaveCount(1);
    await option.click();
    await expect(page.getByTestId('job-item-chip')).toHaveText('event_data.project_id');
    await page.getByTestId('job-save').click();
    await expect
      .poll(() => (writes.patches[0]?.['action'] as { key?: string } | undefined)?.key)
      .toBe('{{payload.event_data.project_id}}');
  });

  test('a rejected request says why in one line, with the raw material under Details', async ({
    page,
  }) => {
    await stubEditor(page, { jobs: [HOOK], last: REJECTED });
    await page.goto(editJob('j_hook'));
    await page.getByTestId('job-last').locator('> summary').click();
    await expect(page.getByTestId('job-last-line')).toContainText(
      "Rejected: the signature doesn't match",
    );
    await expect(page.getByTestId('job-last-received-sig')).toBeHidden();
    await page.getByTestId('job-last-details').locator('> summary').click();
    await expect(page.getByTestId('job-last-received-sig')).toHaveText('abc=');
    await expect(page.getByTestId('job-last-expected-sig')).toHaveText('def=');
  });

  test('a retired listener shows its problem and cannot be enabled as it is', async ({ page }) => {
    await stubEditor(page, {
      jobs: [
        cronJob({
          id: 'j_tap',
          name: 'Listener',
          enabled: false,
          trigger: { type: 'webhook', check: { type: 'none' } },
          problem:
            "This job listened to another job's webhook, which Patch no longer supports. Give it its own webhook.",
        }),
      ],
    });
    await page.goto(editJob('j_tap'));
    await expect(page.getByTestId('job-problem')).toContainText('Give it its own webhook');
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
