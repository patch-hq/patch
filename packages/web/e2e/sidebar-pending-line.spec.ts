import { test, expect } from '@playwright/test';

// A sidebar row says what the chat is still waiting for — a wake, watches, sub-agents, an open
// goal — under its preview, and says nothing when it waits for nothing.
const HARNESS = '/app/dev-harness.html?chat=thread_manager';

type Page = import('@playwright/test').Page;

async function patchRow(page: Page, chatId: string, patch: object): Promise<void> {
  await page.evaluate(
    ([id, p]) => {
      (
        window as unknown as {
          __store: { getState: () => { patchRow: (c: string, p: object) => void } };
        }
      ).__store
        .getState()
        .patchRow(id as string, p as object);
    },
    [chatId, patch] as const,
  );
}

test.describe('pending line on a sidebar row', () => {
  test('shows each pending thing and disappears when none is left', async ({ page }) => {
    await page.goto(HARNESS);
    const row = page.getByTestId('chat-row-chat_bus');
    await expect(row).toBeVisible();
    const none = { pendingWake: null, goalSet: null, backgroundTasks: 0, runningAgents: 0 };
    await patchRow(page, 'chat_bus', none);
    await expect(page.getByTestId('row-pending-chat_bus')).toHaveCount(0);

    await patchRow(page, 'chat_bus', {
      pendingWake: { message: 'm', fireAt: Date.now() + 3_600_000, every: 600_000 },
      backgroundTasks: 3,
      runningAgents: 1,
    });
    const line = page.getByTestId('row-pending-chat_bus');
    await expect(line).toHaveText('Wake every 10m2 watches1 agent');
    await row.screenshot({ path: 'test-results/pending-line-row.png' });

    await patchRow(page, 'chat_bus', none);
    await expect(page.getByTestId('row-pending-chat_bus')).toHaveCount(0);
  });
});
