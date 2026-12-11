import { test, expect, type Page } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// spec/14 § Main chat panel — Status list: everything running in the chat is one
// list the host publishes (`chat.running`), opened from the agents chip.
// jsdom (AgentsPopover.test.tsx) proves the logic; this proves it on screen with the real CSS.
//
// The harness seeds three chats: `chat_bgtask` (two watches), `chat_status`
// (three agents) and `chat_delegate` (one agent).
const TASKS = '/app/dev-harness.html?chat=chat_bgtask&ws=fake';
const AGENTS = '/app/dev-harness.html?chat=chat_status';
const SOLO = '/app/dev-harness.html?chat=chat_delegate';

const NOW = Date.now();
const item = (kind: string, id: string, label: string, extra: object = {}): object => ({
  kind,
  id,
  label,
  status: 'running',
  startedAt: NOW - 90_000,
  canStop: true,
  ...(kind === 'watch' ? { command: label, outputFile: `/w/${id}.out` } : {}),
  ...extra,
});

async function publish(
  page: Page,
  chatId: string,
  items: object[],
  problems?: object[],
): Promise<void> {
  await page.evaluate(
    ([id, list, probs]) =>
      (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
        .getState()
        .applyEvent({
          type: 'chat.running',
          chatId: id,
          items: list,
          problems: probs ?? undefined,
        }),
    [chatId, items, problems ?? null] as const,
  );
}

test.describe('agents popover', () => {
  test('several items are one chip in the bar, summarised by count', async ({ page }) => {
    await page.goto(AGENTS);
    await expect(page.getByTestId('agents-chip')).toContainText('3 agents');
    await expect(page.getByTestId('running-item')).toHaveCount(0);
    expect((await page.getByTestId('agents-chip').boundingBox())!.height).toBeLessThan(40);
  });

  test('mixed kinds read as "N running"', async ({ page }) => {
    await page.goto(TASKS);
    await expect(page.getByTestId('agents-chip')).toContainText('2 running');
  });

  test('opens to one row each, without repeating the chip’s kind', async ({ page }) => {
    await page.goto(AGENTS);
    await page.getByTestId('agents-chip').click();
    await expect(page.getByTestId('running-item')).toHaveCount(3);
    await expect(page.getByTestId('running-item').first()).not.toContainText('Agent');
  });

  test('one agent is a chip too, and its row names it', async ({ page }) => {
    await page.goto(SOLO);
    await page.getByTestId('agents-chip').click();
    const row = page.getByTestId('running-item');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('resume job');
  });

  test('the chip spins, and sits still under reduced motion', async ({ page }) => {
    await page.goto(AGENTS);
    const spinner = page.getByTestId('agents-chip').locator('.status-spinner');
    expect(await spinner.evaluate((el) => getComputedStyle(el).animationName)).toBe('status-spin');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await spinner.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  });

  test('elapsed time ticks while the popover is open', async ({ page }) => {
    await page.goto(SOLO);
    await page.getByTestId('agents-chip').click();
    const meta = page.getByTestId('running-item').locator('.pt');
    const first = await meta.textContent();
    await page.waitForTimeout(2_200);
    await expect(meta).not.toHaveText(first ?? '');
  });

  test('ended items appear struck through only under show ended, and carry no stop', async ({
    page,
  }) => {
    await page.goto(AGENTS);
    await publish(page, 'chat_status', [
      item('agent', 'a', 'live one'),
      item('agent', 'b', 'live two'),
      item('agent', 'c', 'finished', { status: 'done', canStop: false, endedAt: NOW - 30_000 }),
    ]);
    await page.getByTestId('agents-chip').click();
    await expect(page.getByTestId('running-item')).toHaveCount(2);
    await page.getByTestId('running-show-ended').click();
    const ended = page.getByTestId('running-item').filter({ hasText: 'finished' });
    await expect(ended).toHaveAttribute('data-ended', 'true');
    await expect(ended.getByTestId('running-stop')).toHaveCount(0);
    expect(
      await ended
        .locator('.pn')
        .first()
        .evaluate((el) => getComputedStyle(el).textDecorationLine),
    ).toBe('line-through');
    await expect(page.getByTestId('running-show-ended')).toHaveText('Hide ended');
  });

  test('stop sends one chat.running_stop for that item', async ({ page }) => {
    await page.goto(TASKS);
    await page.getByTestId('agents-chip').click();
    await page
      .getByTestId('running-item')
      .filter({ hasText: 'Build web package' })
      .getByTestId('running-stop')
      .click();
    const frames = await page.evaluate(
      () => (window as unknown as { __wsSent: WireEvent[] }).__wsSent,
    );
    expect(frames.filter((e) => e.type === 'chat.running_stop')).toEqual([
      { type: 'chat.running_stop', chatId: 'chat_bgtask', itemId: 'baiw888mq' },
    ]);
    await expect(page.getByTestId('terminal-pane')).toHaveCount(0);
  });

  test('Stop all stops every item that can be stopped', async ({ page }) => {
    await page.goto(TASKS);
    await page.getByTestId('agents-chip').click();
    await page.getByTestId('running-stop-all').click();
    const frames = await page.evaluate(
      () => (window as unknown as { __wsSent: WireEvent[] }).__wsSent,
    );
    expect(frames.filter((e) => e.type === 'chat.running_stop')).toHaveLength(2);
  });

  test('a failed source is said, not shown as nothing running', async ({ page }) => {
    await page.goto(SOLO);
    await publish(page, 'chat_delegate', [], [{ kind: 'process', message: 'ps timed out' }]);
    await expect(page.getByTestId('running-problem')).toContainText(
      "Can't list background processes: ps timed out",
    );
  });

  test('is absent on a chat with nothing running', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_md');
    await expect(page.getByTestId('chat-stream')).toBeVisible();
    await expect(page.getByTestId('agents-chip')).toHaveCount(0);
  });
});
