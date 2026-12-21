import { test, expect, type Page } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// spec/14 § Status list: what runs in the chat's background is one count in the bar (an eye)
// that opens the list; agents are not in it, they have their own row above the composer.
// jsdom (RunningPopover.test.tsx) proves the logic; this proves it on screen with the real CSS.
//
// The harness seeds `chat_bgtask` (two watches) and `chat_status` (three agents, a watch and
// a process).
const TASKS = '/app/dev-harness.html?chat=chat_bgtask&ws=fake';
const STATUS = '/app/dev-harness.html?chat=chat_status&ws=fake';

const NOW = Date.now();
const watch = (n: number, extra: object = {}): object => ({
  kind: 'watch',
  id: `watch-${n}`,
  label: `Watch build ${n}`,
  command: `Watch build ${n}`,
  outputFile: `/w/${n}.out`,
  status: 'running',
  startedAt: NOW - 60_000 + n * 1000,
  canStop: true,
  ...extra,
});

async function publish(page: Page, chatId: string, items: object[], problems?: object[]) {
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

const count = (page: Page) => page.getByTestId('background-chip');

test.describe('the eye', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test('counts the background things and leaves agents out', async ({ page }) => {
    await page.goto(STATUS);
    await expect(count(page)).toHaveText('2');
    expect((await count(page).boundingBox())!.height).toBeLessThan(32);
    await count(page).click();
    await expect(page.getByTestId('running-item')).toHaveCount(2);
    await expect(page.getByTestId('background-popover')).not.toContainText('Research');
  });

  test('is absent on a chat with nothing running', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_md');
    await expect(page.getByTestId('chat-stream')).toBeVisible();
    await expect(count(page)).toHaveCount(0);
  });

  test('stays one button for 300 watches, whose list is paged', async ({ page }) => {
    await page.goto(TASKS);
    const before = (await page.getByTestId('chat-head').boundingBox())!.height;
    await publish(
      page,
      'chat_bgtask',
      Array.from({ length: 300 }, (_, i) => watch(i)),
    );
    await expect(count(page)).toHaveText('300');
    expect((await page.getByTestId('chat-head').boundingBox())!.height).toBe(before);
    await count(page).click();
    const list = page.getByTestId('background-popover');
    await expect(list.getByTestId('running-item')).toHaveCount(50);
    await list.getByTestId('popover-show-more').click();
    await expect(list.getByTestId('running-item')).toHaveCount(100);
    expect((await list.boundingBox())!.height).toBeLessThanOrEqual(900 * 0.6 + 1);
  });

  test('ended items appear struck through only under show ended, and carry no stop', async ({
    page,
  }) => {
    await page.goto(TASKS);
    await publish(page, 'chat_bgtask', [
      watch(1),
      watch(2),
      watch(3, { status: 'done', canStop: false, endedAt: NOW - 30_000 }),
    ]);
    await count(page).click();
    await expect(page.getByTestId('running-item')).toHaveCount(2);
    await page.getByTestId('running-show-ended').click();
    const ended = page.getByTestId('running-item').filter({ hasText: 'Watch build 3' });
    await expect(ended).toHaveAttribute('data-ended', 'true');
    await expect(ended.getByTestId('running-stop')).toHaveCount(0);
    expect(
      await ended
        .locator('.pn')
        .first()
        .evaluate((el) => getComputedStyle(el).textDecorationLine),
    ).toBe('line-through');
  });

  test('stop sends one chat.running_stop for that item', async ({ page }) => {
    await page.goto(TASKS);
    await count(page).click();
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
    await count(page).click();
    await page.getByTestId('running-stop-all').click();
    const frames = await page.evaluate(
      () => (window as unknown as { __wsSent: WireEvent[] }).__wsSent,
    );
    expect(frames.filter((e) => e.type === 'chat.running_stop')).toHaveLength(2);
  });

  test('a failed source is said, not shown as nothing running', async ({ page }) => {
    await page.goto(TASKS);
    await publish(page, 'chat_bgtask', [], [{ kind: 'process', message: 'ps timed out' }]);
    await expect(page.getByTestId('running-problem')).toContainText(
      "Can't list background processes: ps timed out",
    );
  });
});
