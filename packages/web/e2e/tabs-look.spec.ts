import { test, expect } from '@playwright/test';
import { groups, newGroup, openInNewTab, tabs } from './support/layout';

// spec/14 § Groups and § Panes and tabs — the look: every group is a card with a
// Chrome-shaped tab row above its content, and a chat's content starts with the chat bar (tools that
// collapse to icons when the group is narrow).

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test('a lone chat is a tab row over the chat bar', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(HARNESS);
  await expect(groups(page)).toHaveCount(1);
  await expect(tabs(page)).toHaveCount(1);
  const content = page.locator('.group-content').first();
  await expect(content.getByTestId('chat-head')).toHaveCount(1);
  // Where the chat runs is the tab's tooltip, not text in the bar.
  await expect(tabs(page).first().locator('.pane-tab-title')).toHaveAttribute('title', /.+\n.+/);
  // The tab names the chat; the bar does not repeat it.
  await expect(tabs(page).first()).toHaveText(/\S/);
  await expect(page.getByTestId('chat-title')).toHaveCount(0);
});

test('tabs are Chrome-shaped: rounded top, accent on the active tab of the focused group, a + at the end', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(HARNESS);
  await openInNewTab(page, 'nav-jobs');
  await openInNewTab(page, 'nav-pads');
  await expect(tabs(page)).toHaveCount(3);

  const active = page.locator('.tab-row-focused .pane-tab.active');
  await expect(active).toHaveCount(1);
  expect(
    parseFloat(await active.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)),
  ).toBeGreaterThan(0);
  expect(await active.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
  await expect(page.locator('.pane-tab:not(.active)').first()).toHaveCSS('box-shadow', 'none');

  await expect(page.locator('.pane-tab .pane-tab-close')).toHaveCount(3);
  const last = (await tabs(page).last().boundingBox())!;
  const plus = (await page.locator('.tab-row-focused .tab-plus').boundingBox())!;
  expect(plus.x).toBeGreaterThan(last.x + last.width - 1);
});

test('the chat bar’s tools are icon-only, named by label and tooltip', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(HARNESS);
  const tool = page.getByTestId('chat-tool-browser');
  await expect(tool).toBeVisible();
  await expect(tool).toHaveAttribute('aria-label', 'Browser');
  await expect(tool).toHaveAttribute('title', 'Browser');
  await expect(tool).toHaveText('');
});

test('with room to spare, no tab name is cut short', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(HARNESS);
  await openInNewTab(page, 'nav-jobs');
  await openInNewTab(page, 'nav-pads');
  const clipped = await tabs(page).evaluateAll((els) =>
    els.map((el) => {
      const title = el.querySelector('.pane-tab-title')!;
      return title.scrollWidth > title.clientWidth;
    }),
  );
  expect(clipped).toEqual([false, false, false]);
});

test('the chat bar’s tools sit clear of each other', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(HARNESS);
  const tools = page.locator('.chat-bar .group-tool');
  await expect(tools.first()).toBeVisible();
  expect(await tools.count()).toBeGreaterThan(1);
  const edges = await tools.evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      return { left: box.left, right: box.right };
    }),
  );
  edges.forEach((t, i) => {
    if (i > 0) expect(t.left).toBeGreaterThanOrEqual(edges[i - 1].right);
  });
});

test('only the focused group’s tab row carries the accent', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(HARNESS);
  await newGroup(page);
  await expect(page.locator('.tab-row-focused')).toHaveCount(1);
  await expect(page.locator('.tab-row')).toHaveCount(2);
});

test('groups are cards, and focus is the accent line only', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(HARNESS);
  await newGroup(page);
  await newGroup(page);
  const style = (i: number) =>
    groups(page)
      .nth(i)
      .evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          border: s.borderTopWidth,
          color: s.borderTopColor,
          radius: s.borderTopLeftRadius,
          outline: s.outlineStyle,
          shadow: s.boxShadow,
        };
      });
  const [a, b, c] = [await style(0), await style(1), await style(2)];
  expect(a).toMatchObject({ border: '1px', radius: '12px', outline: 'none', shadow: 'none' });
  expect(b).toEqual(a);
  expect(c).toEqual(a);

  const boxes = await groups(page).evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right })),
  );
  for (const [i, x] of boxes.entries()) {
    if (i > 0) expect(x.l - boxes[i - 1]!.r, `gap before group ${i}`).toBeGreaterThanOrEqual(8);
  }
});

test('tab titles are 14px', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(HARNESS);
  await expect(tabs(page).first().locator('.pane-tab-title')).toHaveCSS('font-size', '14px');
});

test('New group ends only the top-right group’s tab row', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(HARNESS);
  await newGroup(page);
  await newGroup(page);
  await expect(page.getByTestId('new-group')).toHaveCount(1);
  const button = (await page.getByTestId('new-group').boundingBox())!;
  const last = (await groups(page).last().boundingBox())!;
  expect(button.x + button.width).toBeLessThanOrEqual(last.x + last.width);
  expect(button.x).toBeGreaterThan(last.x + last.width / 2);
});

test('at phone width the nav slot keeps the sidebar chevron, Back / Forward, the tab and + clear of each other', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(HARNESS);
  const box = async (loc: ReturnType<typeof page.locator>) => (await loc.first().boundingBox())!;
  const expand = await box(page.getByTestId('sidebar-expand'));
  const back = await box(page.getByTestId('nav-back'));
  const forward = await box(page.getByTestId('nav-forward'));
  const tab = await box(tabs(page));
  const plus = await box(page.locator('.tab-row .tab-plus'));
  expect(back.x).toBeGreaterThanOrEqual(expand.x + expand.width);
  expect(forward.x).toBeGreaterThanOrEqual(back.x + back.width);
  expect(tab.x).toBeGreaterThanOrEqual(forward.x + forward.width);
  expect(plus.x).toBeGreaterThanOrEqual(tab.x + tab.width);
  expect(plus.x + plus.width).toBeLessThanOrEqual(390);
  await expect(page.getByTestId('new-group')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
