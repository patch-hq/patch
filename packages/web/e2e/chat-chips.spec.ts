import { test, expect, type Page } from '@playwright/test';
import { splitRight } from './support/layout';

// The chat bar's chips: goal, running things and artifacts in one scrolling row beside the
// chat's tools. jsdom proves the logic; this proves the layout with the real CSS.
const URL = '/app/dev-harness.html?chat=chat_status';

type Store = { getState(): { applyEvent(e: unknown): void } };

async function publishMany(page: Page, agents: number, artifacts: number): Promise<void> {
  await page.evaluate(
    ([nAgents, nArtifacts]) => {
      const store = (window as unknown as { __store: Store }).__store.getState();
      store.applyEvent({
        type: 'chat.running',
        chatId: 'chat_status',
        items: Array.from({ length: nAgents }, (_, i) => ({
          kind: 'agent',
          id: `many-${i}`,
          label: `agent ${i}`,
          status: 'running',
          startedAt: Date.now() - 60_000,
          canStop: true,
        })),
      });
      for (let i = 0; i < nArtifacts; i++) {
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
    },
    [agents, artifacts] as const,
  );
}

async function noOverlap(page: Page): Promise<void> {
  const chips = (await page.getByTestId('chat-chips').boundingBox())!;
  const actions = (await page.getByTestId('chat-head-actions').boundingBox())!;
  expect(chips.x + chips.width).toBeLessThanOrEqual(actions.x + 1);
}

test('the goal, agents and artifacts are chips in the bar, left of the tools', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(URL);
  await expect(page.getByTestId('goal-chip')).toBeVisible();
  await expect(page.getByTestId('goal-state')).toHaveCount(0);
  await expect(page.getByTestId('running-chip')).toHaveCount(3);
  await expect(page.getByTestId('artifact-chip')).toHaveCount(3);
  await expect(page.getByTestId('artifacts-more')).toHaveCount(0);
  await expect(page.getByTestId('chat-bar-where')).toHaveCount(0);
  await noOverlap(page);
});

test('200 artifacts and 100 agents are still one bar: 5 chips, +N, paged popovers', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(URL);
  const before = (await page.getByTestId('chat-head').boundingBox())!.height;
  await publishMany(page, 100, 200);

  await expect(page.getByTestId('artifact-chip')).toHaveCount(5);
  await expect(page.getByTestId('running-count-chip')).toHaveText('100 agents');
  await expect(page.getByTestId('artifacts-more')).toHaveText('+198');
  expect((await page.getByTestId('chat-head').boundingBox())!.height).toBe(before);
  await noOverlap(page);

  await page.getByTestId('running-count-chip').click();
  const agents = page.getByTestId('running-popover');
  await expect(agents.getByTestId('running-item')).toHaveCount(50);
  await agents.getByTestId('popover-show-more').click();
  await expect(agents.getByTestId('running-item')).toHaveCount(100);
  const box = (await agents.boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(900 * 0.6 + 1);
  expect(box.x + box.width).toBeLessThanOrEqual(1400);
  expect(await agents.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  await page.getByTestId('artifacts-more').click();
  const arts = page.getByTestId('artifacts-popover');
  await expect(arts).toBeVisible();
  await expect(agents).toHaveCount(0);
  await expect(arts.getByTestId('artifact-row')).toHaveCount(50);
  await arts.getByTestId('popover-show-more').click();
  await expect(arts.getByTestId('artifact-row')).toHaveCount(100);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('a popover closes on a click elsewhere and on Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(URL);
  await page.getByTestId('running-chip').first().click();
  await expect(page.getByTestId('running-popover')).toBeVisible();
  await page.getByTestId('chat-stream').click();
  await expect(page.getByTestId('running-popover')).toHaveCount(0);
  await page.getByTestId('goal-chip').click();
  await expect(page.getByTestId('goal-popover')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('goal-popover')).toHaveCount(0);
});

test('an artifact opens as a tab of the chat and its chip is highlighted', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(URL);
  const chip = page.getByTestId('artifact-chip').first();
  await chip.click();
  await page.locator('.pane-tab').first().click();
  await expect(chip).toHaveClass(/open/);
  await expect(page.getByTestId('chat-bar-where')).toHaveCount(0);
  await noOverlap(page);
});

test('in a narrow pane the goal chip drops its text and the chips never cover the tools', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto(URL);
  await page.getByTestId('artifact-chip').first().click();
  await splitRight(page);
  const goal = page.getByTestId('goal-chip');
  await expect(goal).toBeVisible();
  await expect(goal.locator('.chip-text')).toBeHidden();
  await noOverlap(page);
  for (const id of ['action-archive', 'action-more']) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
});

test('+N stays visible beside the tools however far the chips row is scrolled', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(URL);
  await publishMany(page, 1, 20);
  const more = page.getByTestId('artifacts-more');
  await expect(more).toBeVisible();
  await page.getByTestId('chat-chips').evaluate((el) => (el.scrollLeft = el.scrollWidth));
  const m = (await more.boundingBox())!;
  const actions = (await page.getByTestId('chat-head-actions').boundingBox())!;
  const chips = (await page.getByTestId('chat-chips').boundingBox())!;
  expect(m.x).toBeGreaterThanOrEqual(chips.x + chips.width - 1);
  expect(m.x + m.width).toBeLessThanOrEqual(actions.x + 1);
});
