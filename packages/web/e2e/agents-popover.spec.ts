import { test, expect, type Page } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// spec/14 § Main chat panel — Status list: everything running in the chat is one list the host
// publishes (`chat.running`), drawn as a chip per item and opened from a chip. jsdom
// (RunningPopover.test.tsx) proves the logic; this proves it on screen with the real CSS.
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

const chip = (page: Page) => page.getByTestId('running-chip');
const WIDE = { width: 1600, height: 900 };
const NARROW = { width: 900, height: 900 };

test.describe('running popover', () => {
  test('each agent is its own chip in the bar', async ({ page }) => {
    await page.setViewportSize(WIDE);
    await page.goto(AGENTS);
    await expect(chip(page)).toHaveCount(3);
    await expect(chip(page).first()).toHaveAttribute('data-kind', 'agent');
    await expect(page.getByTestId('running-item')).toHaveCount(0);
    expect((await chip(page).first().boundingBox())!.height).toBeLessThan(40);
  });

  test('watches are chips of their own kind, named by what they watch', async ({ page }) => {
    await page.setViewportSize(WIDE);
    await page.goto(TASKS);
    await expect(chip(page)).toHaveCount(2);
    await expect(chip(page).first()).toHaveAttribute('data-kind', 'watch');
    await expect(chip(page).nth(1)).toContainText('Build web package');
  });

  test('a chip opens just its own row, without repeating the chip’s kind', async ({ page }) => {
    await page.setViewportSize(WIDE);
    await page.goto(AGENTS);
    await chip(page).first().click();
    await expect(page.getByTestId('running-item')).toHaveCount(1);
    await expect(page.getByTestId('running-item')).not.toContainText('Agent');
  });

  test('one agent is a chip too, and its row names it', async ({ page }) => {
    await page.goto(SOLO);
    await chip(page).first().click();
    const row = page.getByTestId('running-item');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('resume job');
  });

  test('the chip’s icon pulses, and sits still under reduced motion', async ({ page }) => {
    await page.goto(AGENTS);
    const icon = chip(page).first().locator('.chip-live-icon');
    expect(await icon.evaluate((el) => getComputedStyle(el).animationName)).toBe('chip-live');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await icon.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  });

  test('elapsed time ticks while the popover is open', async ({ page }) => {
    await page.goto(SOLO);
    await chip(page).first().click();
    const meta = page.getByTestId('running-item').locator('.pt');
    const first = await meta.textContent();
    await page.waitForTimeout(2_200);
    await expect(meta).not.toHaveText(first ?? '');
  });

  test('ended items appear struck through only under show ended, and carry no stop', async ({
    page,
  }) => {
    await page.setViewportSize(NARROW);
    await page.goto(AGENTS);
    await publish(page, 'chat_status', [
      item('agent', 'a', 'a live agent with a long title'),
      item('agent', 'b', 'another live agent with a long title'),
      item('agent', 'c', 'finished', { status: 'done', canStop: false, endedAt: NOW - 30_000 }),
    ]);
    await page.getByTestId('running-count-chip').click();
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
    await page.setViewportSize(WIDE);
    await page.goto(TASKS);
    await chip(page).filter({ hasText: 'Build web package' }).click();
    await page.getByTestId('running-item').getByTestId('running-stop').click();
    const frames = await page.evaluate(
      () => (window as unknown as { __wsSent: WireEvent[] }).__wsSent,
    );
    expect(frames.filter((e) => e.type === 'chat.running_stop')).toEqual([
      { type: 'chat.running_stop', chatId: 'chat_bgtask', itemId: 'baiw888mq' },
    ]);
    await expect(page.getByTestId('terminal-pane')).toHaveCount(0);
  });

  test('Stop all stops every item that can be stopped', async ({ page }) => {
    await page.setViewportSize(NARROW);
    await page.goto(TASKS);
    await page.getByTestId('running-count-chip').click();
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
    await expect(chip(page)).toHaveCount(0);
  });
});
