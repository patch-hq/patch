import { test, expect, type Page } from '@playwright/test';
import { groups, newGroup } from './support/layout';

// Five groups stay navigable at a laptop width.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

async function fiveGroups(page: Page): Promise<void> {
  await page.goto(HARNESS);
  for (let i = 0; i < 4; i++) await newGroup(page);
  await expect(groups(page)).toHaveCount(5);
}

async function expectFocusedGroupInView(page: Page): Promise<void> {
  const focused = (await page.locator('.group-view[data-focused="true"]').boundingBox())!;
  const strip = (await page.locator('.pane-split-row').first().boundingBox())!;
  expect(focused.x).toBeGreaterThanOrEqual(strip.x - 1);
  expect(focused.x + focused.width).toBeLessThanOrEqual(strip.x + strip.width + 1);
}

async function expectEveryGroupRendered(page: Page): Promise<void> {
  for (const group of await groups(page).all()) {
    await expect(group.locator('.tab-row')).toBeVisible();
    await expect(group.locator('.group-content')).toBeVisible();
  }
}

test('1200px: five groups scroll sideways and the focused group is fully visible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await fiveGroups(page);
  const strip = page.locator('.pane-split-row').first();
  expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expectFocusedGroupInView(page);
  await expectEveryGroupRendered(page);

  const focusGroup = (which: 'first' | 'last') =>
    page.evaluate((w) => {
      const store = (
        window as unknown as { __layoutStore: { getState(): { focusGroup(id: string): void } } }
      ).__layoutStore;
      const all = [...document.querySelectorAll('.group-view')];
      const group = w === 'first' ? all[0]! : all.at(-1)!;
      store.getState().focusGroup(group.getAttribute('data-testid')!.slice('group-'.length));
    }, which);
  await focusGroup('first');
  await focusGroup('last');
  await expectFocusedGroupInView(page);
});
