import { test, expect } from '@playwright/test';

// spec/14 § System lines — one chat holding every kind of transcript line, drawn
// in the one style of design/system-lines/system-lines.html. `chat_furniture` is
// seeded in the harness through the real reducer.
const HARNESS = '/app/dev-harness.html?chat=chat_furniture';

const TYPES = [
  'compaction',
  'approval_mode',
  'host_offline',
  'goal',
  'call',
  'session_gone',
  'provider_switch',
  'linked_chat',
  'account_switch',
  'background_task',
  'agent_returned',
  'note',
  'notice',
];

test.describe('system lines', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.locator('.sysline-group').first()).toBeVisible();
  });

  test('every line type is on screen', async ({ page }) => {
    for (const type of TYPES) {
      await expect(page.locator(`[data-line-type="${type}"]`).first(), type).toBeVisible();
    }
    // A job's trigger is no system line: it is the collapsed "Automatic" row (spec/14 § Messages not from you).
    await expect(page.getByTestId('inbound-row').first()).toBeVisible();
    await expect(page.locator('[data-line-type="session_gone"] .sl-action')).toHaveText(
      'Start a linked chat',
    );
  });
});

// A completion that reaches the surface still wrapped in its raw
// `<task-notification>` block (replay, or a host that does not lift it) is not a
// turn the user typed: it renders as one system line naming the task.
// `chat_task_notification` carries a real captured block as a user turn.
test('a raw task-notification turn is one line naming the task, not a user bubble', async ({
  page,
}) => {
  await page.goto('/app/dev-harness.html?chat=chat_task_notification');
  const line = page.locator('[data-line-type="background_task"]');
  await expect(line).toBeVisible();
  await expect(line).toContainText('Build web package to compile CSS');
  await expect(line).toContainText('completed');
  await expect(line).toContainText('exit 0');

  await expect(line).not.toContainText('tool-use-id');
  await expect(line).not.toContainText('baiw888mq');

  await expect(page.locator('.msg-user')).toHaveCount(1);
  await expect(page.locator('.msg-user')).toContainText('run the build in the background');
  await expect(page.getByText('The build finished cleanly.')).toBeVisible();
});
