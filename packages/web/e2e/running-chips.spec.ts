import { test, expect, type Page } from '@playwright/test';

// spec/14 § Status list: each live thing is its own chip, named by its label and drawn with its
// kind's icon; a row that runs out of width compresses by kind. jsdom has no layout, so the
// fitting is proved here with the real CSS.
const URL = '/app/dev-harness.html?chat=chat_status';
const NOW = Date.now();

const agent = (n: number): object => ({
  kind: 'agent',
  id: `agent-${n}`,
  label: `Research task ${n}`,
  status: 'running',
  startedAt: NOW - 60_000 + n * 1000,
  canStop: true,
});
const watch = (n: number): object => ({
  kind: 'watch',
  id: `watch-${n}`,
  label: `Watch build ${n}`,
  command: `Watch build ${n}`,
  outputFile: `/w/${n}.out`,
  status: 'running',
  startedAt: NOW - 60_000 + n * 1000,
  canStop: true,
});
const proc = (n: number): object => ({
  kind: 'process',
  id: `proc-${n}`,
  label: 'node',
  command: `node server-${n}.js`,
  pid: 100 + n,
  status: 'running',
  startedAt: NOW - 60_000,
  canStop: true,
});

async function publish(page: Page, items: object[]): Promise<void> {
  await expect(page.getByTestId('chat-chips')).toBeVisible();
  await page.evaluate(
    (list) =>
      (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
        .getState()
        .applyEvent({ type: 'chat.running', chatId: 'chat_status', items: list }),
    items,
  );
}

const itemChips = (page: Page) => page.getByTestId('running-chip');
const countChips = (page: Page) => page.getByTestId('running-count-chip');
/** Every live chip is whole inside the row's visible width, clear of the fade at its edge. */
async function liveFitsRow(page: Page): Promise<boolean> {
  return page.getByTestId('chat-chips').evaluate((row) => {
    const limit = row.getBoundingClientRect().right - 20;
    return [
      ...row.querySelectorAll(
        '[data-testid="running-chip"],[data-testid="running-count-chip"],[data-testid="running-more"]',
      ),
    ].every((c) => c.getBoundingClientRect().right <= limit + 1);
  });
}

const mixed = (): object[] => [agent(1), agent(2), watch(1), proc(1)];

test.describe('with room, each live thing is its own chip', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test('named by its label, kinds in order and never merged', async ({ page }) => {
    await page.goto(URL);
    await publish(page, mixed());
    await expect(itemChips(page)).toHaveCount(4);
    await expect(countChips(page)).toHaveCount(0);
    await expect(page.getByTestId('running-more')).toHaveCount(0);
    expect(
      await itemChips(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-kind'))),
    ).toEqual(['agent', 'agent', 'watch', 'process']);
    await expect(itemChips(page).nth(0)).toHaveText('Research task 2');
    await expect(itemChips(page).nth(1)).toHaveText('Research task 1');
    await expect(itemChips(page).nth(2)).toHaveText('Watch build 1');
    await expect(itemChips(page).nth(3)).toHaveText('node server-1.js');
  });

  test('each kind has its own icon, which pulses while it runs', async ({ page }) => {
    await page.goto(URL);
    await publish(page, mixed());
    const shapes = await itemChips(page).evaluateAll((els) =>
      els.map((e) => e.querySelector('svg')!.innerHTML),
    );
    expect(new Set([shapes[0], shapes[2], shapes[3]]).size).toBe(3);
    expect(shapes[0]).toBe(shapes[1]);
    const icon = itemChips(page).first().locator('.chip-live-icon');
    expect(await icon.evaluate((el) => getComputedStyle(el).animationName)).toBe('chip-live');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await icon.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  });

  test('a chip opens that one item, and an agent opens on its transcript', async ({ page }) => {
    await page.goto(URL);
    await publish(page, mixed());
    await itemChips(page).filter({ hasText: 'Watch build 1' }).click();
    const popover = page.getByTestId('running-popover');
    await expect(popover.getByTestId('running-item')).toHaveCount(1);
    await expect(popover).toContainText('Watch build 1');
    await itemChips(page).filter({ hasText: 'Research task 1' }).click();
    await expect(popover.getByTestId('running-item')).toHaveCount(1);
    await expect(popover).toContainText('Research task 1');
    await expect(popover.getByTestId('delegate-transcript-stream')).toBeVisible();
  });

  test('an ended item leaves the chips', async ({ page }) => {
    await page.goto(URL);
    await publish(page, mixed());
    await publish(page, [
      agent(1),
      { ...agent(2), status: 'done', canStop: false, endedAt: NOW },
      watch(1),
    ]);
    await expect(itemChips(page)).toHaveCount(2);
    await expect(page.getByText('Research task 2')).toHaveCount(0);
  });
});

test.describe('without room, the row compresses by kind', () => {
  const many = (): object[] => [...[1, 2, 3, 4].map(agent), ...[1, 2, 3].map(watch), proc(1)];

  test('the kind with the most items becomes a count first', async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.goto(URL);
    await publish(page, many());
    await expect(countChips(page)).toHaveCount(1);
    await expect(countChips(page)).toHaveText('4 agents');
    await expect(countChips(page)).toHaveAttribute('data-kind', 'agent');
    await expect(itemChips(page)).toHaveCount(4);
  });

  test('then the next kind, one at a time; a single item stays itself', async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto(URL);
    await publish(page, many());
    await expect(countChips(page)).toHaveText(['4 agents', '3 watches']);
    await expect(itemChips(page)).toHaveText(['node server-1.js']);
  });

  test('past counts, the rest fold into +N, which opens the list', async ({ page }) => {
    await page.setViewportSize({ width: 620, height: 900 });
    await page.goto(URL);
    await publish(page, many());
    const more = page.getByTestId('running-more');
    await expect(more).toBeVisible();
    expect(await liveFitsRow(page)).toBe(true);
    await more.click();
    await expect(
      page.getByTestId('running-popover').getByTestId('running-item').first(),
    ).toBeVisible();
  });

  test('a count chip opens the list of that kind only', async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto(URL);
    await publish(page, many());
    await countChips(page).filter({ hasText: 'watches' }).click();
    const rows = page.getByTestId('running-popover').getByTestId('running-item');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('Watch build');
    await expect(page.getByTestId('running-stop-all')).toBeVisible();
  });

  test('the live chips are always whole inside the row, whatever the width', async ({ page }) => {
    await page.goto(URL);
    await publish(page, many());
    for (const width of [1600, 1300, 1000, 800, 640]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => liveFitsRow(page)).toBe(true);
    }
  });
});
