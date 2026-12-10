import { test, expect } from '@playwright/test';

// Real-browser e2e for spec/14 § Background task completions: a completion that
// reaches the surface still wrapped in its raw `<task-notification>` block —
// which is what replay, and any host on a pre-lifting host, delivers — is not
// a turn the user typed and not something they need to read. It renders as one
// quiet line naming the task.
// `chat_task_notification` is seeded in the harness with a real captured block
// as a user turn, between a genuine the user-authored turn and the assistant's reply.
const NOTIFICATION_CHAT = '/app/dev-harness.html?chat=chat_task_notification';

test.describe('raw task-notification turn', () => {
  test('is one quiet line naming the task and how it ended — not a user bubble', async ({
    page,
  }) => {
    await page.goto(NOTIFICATION_CHAT);
    const line = page.locator('[data-line-type="background_task"]');
    await expect(line).toBeVisible();
    await expect(line).toContainText('Build web package to compile CSS');
    await expect(line).toContainText('completed');
    await expect(line).toContainText('exit 0');

    // None of the block's plumbing is on screen.
    await expect(line).not.toContainText('tool-use-id');
    await expect(line).not.toContainText('baiw888mq');

    // No user bubble for it — the only `.msg-user` is the user's genuine turn.
    await expect(page.locator('.msg-user')).toHaveCount(1);
    await expect(page.locator('.msg-user')).toContainText('run the build in the background');

    // Quieter and smaller than the assistant reply, with no bubble fill.
    const proseSize = await page
      .locator('.msg-assistant .content')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const lineSize = await line.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(lineSize).toBeLessThan(proseSize);
    const bg = await line.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).toBe('rgba(0, 0, 0, 0)');

    // The seven-line block must not set the row's height.
    const height = await line.evaluate((el) => el.getBoundingClientRect().height);
    expect(height).toBeLessThan(40);

    await expect(page.getByText('The build finished cleanly.')).toBeVisible();
  });
});
