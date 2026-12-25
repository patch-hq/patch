import { test, expect } from '@playwright/test';

// Real-browser e2e (dev harness, real ChatRoute + real CSS, no backend) for
// patch/todo.md: "cron should be visible in a bar above the chat, showing how
// long until next wakeup and the prompt" (spec/02 § Self-wake, spec/14 § Main
// chat panel).
//
// `chat_bus` is seeded in dev-harness.tsx with a pending self-wake ~9 minutes
// out. jsdom can assert the text; only a real browser can confirm the bar is
// actually laid out ABOVE the transcript and visible, which is the whole ask.
const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test.describe('pending self-wake bar', () => {
  test('sits above the transcript, below the chat header', async ({ page }) => {
    await page.goto(HARNESS);
    const header = await page.getByTestId('chat-head').boundingBox();
    const bar = await page.getByTestId('wake-bar').boundingBox();
    const stream = await page.getByTestId('chat-stream').boundingBox();
    expect(header).not.toBeNull();
    expect(bar).not.toBeNull();
    expect(stream).not.toBeNull();
    expect(bar!.y).toBeGreaterThanOrEqual(header!.y + header!.height - 1);
    expect(bar!.y + bar!.height).toBeLessThanOrEqual(stream!.y + 1);
  });
});
