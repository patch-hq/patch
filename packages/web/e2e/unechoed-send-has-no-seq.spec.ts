import { test, expect } from '@playwright/test';

// A send the host has not echoed has no place in the log, so nothing positional
// (scroll anchor, fork, side thread) can be taken from it.
const CHAT_ID = 'chat_bus';
const HARNESS = `/app/dev-harness.html?chat=${CHAT_ID}`;

test('an unechoed send carries no seq for the scroll anchor to read', async ({ page }) => {
  await page.goto(HARNESS);
  await page.evaluate((chatId) => {
    const w = window as unknown as {
      __store: { getState: () => { addLocalMessage: (c: string, t: string, l: string) => void } };
    };
    w.__store.getState().addLocalMessage(chatId, 'not echoed yet', 'local-1');
  }, CHAT_ID);
  const sent = page.locator('[data-testid="msg"]', { hasText: 'not echoed yet' });
  await expect(sent).toBeVisible();
  await expect(sent).not.toHaveAttribute('data-seq', /.*/);
});
