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
});
