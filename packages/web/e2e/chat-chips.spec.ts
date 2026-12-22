import { test, expect, type Page } from '@playwright/test';
import { splitRight } from './support/layout';

// The chat bar: the goal on the left; the background count, the stacked count of artifacts and
// pads, and the chat's tools on the right. jsdom proves the logic; this proves the layout with the
// real CSS.
const URL = '/app/dev-harness.html?chat=chat_status';

async function publishArtifacts(page: Page, n: number): Promise<void> {
  await page.evaluate((total) => {
    const store = (
      window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }
    ).__store.getState();
    for (let i = 0; i < total; i++) {
      store.applyEvent({
        type: 'chat.artifact',
        chatId: 'chat_status',
        artifactId: `many-${i}`,
        title: `Artifact number ${i}`,
        url: `/api/chats/chat_status/artifact/many-${i}`,
        path: `out/many-${i}.html`,
        ref: { kind: 'artifact', chatId: 'chat_status', artifactId: `many-${i}` },
        updatedAt: Date.now(),
        seq: 100 + i,
      });
    }
  }, n);
}

async function noOverlap(page: Page): Promise<void> {
  const chips = (await page.getByTestId('chat-chips').boundingBox())!;
  const counts = (await page.getByTestId('background-chip').boundingBox())!;
  const actions = (await page.getByTestId('chat-head-actions').boundingBox())!;
  expect(chips.x + chips.width).toBeLessThanOrEqual(counts.x + 1);
  expect(counts.x + counts.width).toBeLessThanOrEqual(actions.x + 1);
}

test('the bar is the goal, two counts and the tools, with no per-artifact chips', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(URL);
  await expect(page.getByTestId('goal-chip')).toContainText('build this as you have it now');
  await expect(page.getByTestId('background-chip')).toHaveText('2');
  await expect(page.getByTestId('items-chip')).toHaveText('4');
  await expect(page.getByTestId('artifact-chip')).toHaveCount(0);
  expect((await page.getByTestId('goal-chip').boundingBox())!.height).toBeLessThanOrEqual(32);
  await noOverlap(page);
});

test('the goal lines up under the tab, and neither title is cut short when there is room', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(URL);
  const goal = page.getByTestId('goal-chip');
  const tab = page.locator('.pane-tab.active');
  await expect(goal).toBeVisible();
  const x = async (el: typeof goal) => (await el.boundingBox())!.x;
  expect(Math.abs((await x(goal)) - (await x(tab)))).toBeLessThanOrEqual(1);
  expect(
    Math.abs((await x(goal.locator('.goal-dot'))) - (await x(tab.locator('.badge')))),
  ).toBeLessThanOrEqual(1);
  const clipped = (el: HTMLElement) => el.scrollWidth > el.clientWidth;
  expect(await goal.locator('.goal-title').evaluate(clipped)).toBe(false);
  expect(await tab.locator('.pane-tab-title').evaluate(clipped)).toBe(false);
});

test('the stacked button lists artifacts and pads, 200 of them paged, in a bar that does not grow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(URL);
  const before = (await page.getByTestId('chat-head').boundingBox())!.height;
  await publishArtifacts(page, 200);
  await expect(page.getByTestId('items-chip')).toHaveText('204');
  expect((await page.getByTestId('chat-head').boundingBox())!.height).toBe(before);
  await noOverlap(page);

  await page.getByTestId('items-chip').click();
  const list = page.getByTestId('items-popover');
  await expect(list.getByTestId('artifact-row')).toHaveCount(50);
  await list.getByTestId('popover-show-more').click();
  await expect(list.getByTestId('artifact-row')).toHaveCount(100);
  const box = (await list.boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(900 * 0.6 + 1);
  expect(box.x + box.width).toBeLessThanOrEqual(1400);
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
});

test('a pad is marked in the list, and a row opens as a tab of the chat', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(URL);
  await page.getByTestId('items-chip').click();
  const rows = page.getByTestId('artifact-row');
  await expect(rows.filter({ hasText: 'Top bar redesign' }).locator('svg')).toHaveClass(
    /lucide-pen-line/,
  );
  await rows.filter({ hasText: 'Marketplace audit' }).click();
  await expect(page.locator('.pane-tab').filter({ hasText: 'Marketplace audit' })).toBeVisible();
});

test('a popover closes on a click elsewhere and on Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(URL);
  await page.getByTestId('background-chip').click();
  await expect(page.getByTestId('background-popover')).toBeVisible();
  await page.getByTestId('chat-stream').click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId('background-popover')).toHaveCount(0);
  await page.getByTestId('goal-chip').click();
  await expect(page.getByTestId('goal-popover')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('goal-popover')).toHaveCount(0);
});

test('in a narrow pane the goal chip drops its text and nothing covers the tools', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto(URL);
  await page.getByTestId('items-chip').click();
  await page.getByTestId('artifact-row').first().click();
  await splitRight(page);
  const goal = page.getByTestId('goal-chip');
  await expect(goal).toBeVisible();
  await expect(goal.locator('.goal-title')).toBeHidden();
  await noOverlap(page);
  for (const id of ['action-archive', 'action-more']) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
});
