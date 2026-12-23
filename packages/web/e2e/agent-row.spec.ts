import { test, expect, type Page } from '@playwright/test';

// The agent row: one slim row of blocks above the composer, one per agent. Waiting agents come
// first and read amber; a press opens the agent's own chat as a tab. The harness's `chat_status`
// has three agents (one running, one waiting, one paused) with chats of their own.
const URL = '/app/dev-harness.html?chat=chat_status';

const blocks = (page: Page) => page.getByTestId('agent-block');

test.describe('the agent row', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test('sits below the transcript, above the composer in its column, waiting agents first', async ({
    page,
  }) => {
    await page.goto(URL);
    await expect(blocks(page)).toHaveCount(3);
    expect(
      await blocks(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-state'))),
    ).toEqual(['waiting', 'working', 'paused']);
    const row = (await page.getByTestId('agent-row').boundingBox())!;
    const composer = (await page.locator('.composer').boundingBox())!;
    const stream = (await page.getByTestId('chat-stream').boundingBox())!;
    expect(row.y).toBeGreaterThanOrEqual(stream.y + stream.height - 1);
    expect(row.y + row.height).toBeLessThanOrEqual(composer.y + 1);
    expect(row.height).toBeLessThan(44);
    expect(row.width).toBeLessThanOrEqual(780);
  });

  test('is absent when the chat has no agents', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_md');
    await expect(page.getByTestId('chat-stream')).toBeVisible();
    await expect(page.getByTestId('agent-row')).toHaveCount(0);
  });

  test('stays one row and scrolls sideways for 1000 agents', async ({ page }) => {
    await page.goto(URL);
    await page.evaluate(() =>
      (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
        .getState()
        .applyEvent({
          type: 'chat.running',
          chatId: 'chat_status',
          items: Array.from({ length: 1000 }, (_, i) => ({
            kind: 'agent',
            id: `many-${i}`,
            label: `Research task number ${i}`,
            status: 'running',
            startedAt: Date.now() - i,
            canStop: true,
          })),
        }),
    );
    await expect(blocks(page)).toHaveCount(1000);
    const row = page.getByTestId('agent-row');
    expect((await row.boundingBox())!.height).toBeLessThan(44);
    expect(await row.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });

  test('a block opens the agent’s chat as a tab, titled by the agent', async ({ page }) => {
    await page.goto(URL);
    await blocks(page).filter({ hasText: 'OpenNext review' }).click();
    await expect(page.locator('.pane-tab').filter({ hasText: 'OpenNext review' })).toBeVisible();
    await expect(page.getByTestId('chat-main')).toContainText('Reading the build config first.');
  });
});
