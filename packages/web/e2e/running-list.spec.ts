import { test, expect, type Page } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// spec/14 § Main chat panel — Status list: everything running in the chat is
// one list the host publishes (`chat.running`). jsdom (RunningList.test.tsx)
// proves the logic; this proves it on screen with the real CSS.
//
// The harness seeds three chats: `chat_bgtask` (two watches, folded),
// `chat_status` (three agents, folded) and `chat_delegate` (one agent, solo).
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

test.describe('running list', () => {
  test('folds several items into one Running row above the transcript, summarised', async ({
    page,
  }) => {
    await page.goto(AGENTS);
    const list = page.getByTestId('running-list');
    await expect(list).toBeVisible();
    await expect(page.getByTestId('running-count')).toHaveText('3');
    await expect(page.getByTestId('running-summary')).toContainText('3 agents ·');
    await expect(page.getByTestId('running-item')).toHaveCount(0);
    const box = (await list.boundingBox())!;
    const stream = (await page.getByTestId('chat-stream').boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(stream.y + 1);
    expect(box.height).toBeLessThan(40);
  });

  test('one live item is one row with its kind word and the agent running as a solo row', async ({
    page,
  }) => {
    await page.goto(SOLO);
    const row = page.getByTestId('running-item');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Agent');
    await expect(row).toContainText('resume job');
    await expect(page.getByTestId('running-toggle')).toHaveCount(0);
  });

  test('a running sub-agent stays visible in the status list, whatever else changes', async ({
    page,
  }) => {
    await page.goto(SOLO);
    await expect(page.getByTestId('running-item')).toContainText('resume job');
    await publish(page, 'chat_delegate', [
      item('agent', 'sub-1', 'resume job'),
      item('watch', 'w1', 'watch CI'),
    ]);
    await page.getByTestId('running-toggle').click();
    await expect(page.getByTestId('running-item').filter({ hasText: 'resume job' })).toBeVisible();
  });

  test('opens to one row each, and the open state survives a reload', async ({ page }) => {
    await page.goto(AGENTS);
    await page.getByTestId('running-toggle').click();
    await expect(page.getByTestId('running-item')).toHaveCount(3);
    await expect(page.getByTestId('running-item').first()).toContainText('Agent');
    await page.reload();
    await expect(page.getByTestId('running-list')).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('running-item')).toHaveCount(3);
  });

  test('thirty agents are still one folded row', async ({ page }) => {
    await page.goto(AGENTS);
    await publish(
      page,
      'chat_status',
      Array.from({ length: 30 }, (_, i) => item('agent', `a${i}`, `agent ${i}`)),
    );
    await expect(page.getByTestId('running-count')).toHaveText('30');
    const box = (await page.getByTestId('running-list').boundingBox())!;
    expect(box.height).toBeLessThan(40);
  });

  test('the folded row spins, and sits still under reduced motion', async ({ page }) => {
    await page.goto(AGENTS);
    const spinner = page.locator('.status-spinner').first();
    expect(await spinner.evaluate((el) => getComputedStyle(el).animationName)).toBe(
      'background-task-spin',
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await spinner.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  });

  test('elapsed time ticks', async ({ page }) => {
    await page.goto(SOLO);
    const meta = page.getByTestId('running-item').locator('.status-row-meta');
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
    await page.getByTestId('running-toggle').click();
    await expect(page.getByTestId('running-item')).toHaveCount(2);
    await page.getByTestId('running-show-ended').click();
    const ended = page.getByTestId('running-item').filter({ hasText: 'finished' });
    await expect(ended).toHaveAttribute('data-ended', 'true');
    await expect(ended.getByTestId('running-stop')).toHaveCount(0);
    expect(
      await ended
        .locator('.status-grow')
        .first()
        .evaluate((el) => getComputedStyle(el).textDecorationLine),
    ).toBe('line-through');
    await expect(page.getByTestId('running-show-ended')).toHaveText('hide ended');
  });

  test('a single live item still offers its ended ones', async ({ page }) => {
    await page.goto(SOLO);
    await publish(page, 'chat_delegate', [
      item('agent', 'sub-1', 'resume job'),
      item('agent', 'old', 'finished', { status: 'done', canStop: false, endedAt: NOW - 30_000 }),
    ]);
    await expect(page.getByTestId('running-item')).toHaveCount(1);
    await page.getByTestId('running-show-ended').click();
    await expect(page.getByTestId('running-item')).toHaveCount(2);
  });

  test('stop sends one chat.running_stop for that item', async ({ page }) => {
    await page.goto(TASKS);
    await page.getByTestId('running-toggle').click();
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
    await expect(page.getByTestId('running-list')).toHaveCount(0);
  });
});
