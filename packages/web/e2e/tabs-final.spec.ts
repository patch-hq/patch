import { test, expect, type Page } from '@playwright/test';
import { groups, openInNewTab, splitRight } from './support/layout';

// Five groups stay navigable at a laptop width, the sidebar's page links read cleanly at the
// default width, and the Pads page lines up.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';
const SHOTS = '/tmp/tabs-j';

async function fiveGroups(page: Page): Promise<void> {
  await page.goto(HARNESS);
  const rows = await page
    .locator('[data-testid^="chat-row-chat_"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!));
  for (const row of rows.filter((id) => id !== 'chat-row-chat_bus').slice(0, 4)) {
    await openInNewTab(page, row);
    await splitRight(page);
  }
  await expect(groups(page)).toHaveCount(5);
}

async function expectFocusedGroupInView(page: Page): Promise<void> {
  const focused = (await page.locator('.group-view-focused').boundingBox())!;
  const strip = (await page.locator('.pane-split-row').first().boundingBox())!;
  expect(focused.x).toBeGreaterThanOrEqual(strip.x - 1);
  expect(focused.x + focused.width).toBeLessThanOrEqual(strip.x + strip.width + 1);
}

async function expectEveryGroupRendered(page: Page): Promise<void> {
  for (const group of await groups(page).all()) {
    await expect(group.getByTestId('chat-head')).toBeVisible();
    await expect(group.getByTestId('composer')).toBeVisible();
  }
}

const box = async (page: Page, testId: string) => (await page.getByTestId(testId).boundingBox())!;

test('1200px: Back and Forward stay in view as the groups scroll, and a focused group is fully visible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await fiveGroups(page);
  const area = page.getByTestId('pane-area');
  const strip = page.locator('.pane-split-row').first();
  expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expectFocusedGroupInView(page);
  await expectEveryGroupRendered(page);

  await strip.evaluate((el) => (el.scrollLeft = el.scrollWidth));
  for (const id of ['nav-back', 'nav-forward']) {
    const b = await box(page, id);
    const a = (await area.boundingBox())!;
    expect(b.x, id).toBeGreaterThanOrEqual(a.x);
    expect(b.x + b.width, id).toBeLessThanOrEqual(a.x + a.width);
    const rowBox = (await page.locator('.tab-row').first().boundingBox())!;
    expect(b.y + b.height, `${id} sits within the tab row`).toBeLessThanOrEqual(
      rowBox.y + rowBox.height,
    );
  }
  await page.screenshot({ path: `${SHOTS}/1200-five-groups-scrolled.png` });

  await strip.evaluate((el) => (el.scrollLeft = 0));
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
  await strip.evaluate((el) => (el.scrollLeft = 0));
  const back = await box(page, 'nav-back');
  const forward = await box(page, 'nav-forward');
  const firstTab = (await page.locator('.tab-row-origin .pane-tab').first().boundingBox())!;
  expect(back.x + back.width).toBeLessThanOrEqual(forward.x + 1);
  expect(forward.x + forward.width).toBeLessThanOrEqual(firstTab.x + 1);
  await page.screenshot({ path: `${SHOTS}/1200-five-groups.png` });
});

test('2400px: five groups', async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 900 });
  await fiveGroups(page);
  await page.screenshot({ path: `${SHOTS}/2400-five-groups.png` });
});

test('the sidebar page links fit the default sidebar width in rows that do not overlap', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(HARNESS);
  await page.evaluate(() => {
    const prefs = (
      window as unknown as {
        __preferencesStore: { setState(s: object): void; getState(): { preferences: object } };
      }
    ).__preferencesStore;
    prefs.setState({ preferences: { ...prefs.getState().preferences, experimentalInbox: true } });
  });
  const nav = page.getByTestId('bottom-nav');
  const links = nav.locator('.nav-row');
  await expect(links).toHaveCount(7);
  const boxes = await links.evaluateAll((els) =>
    els.map((el) => {
      const b = el.getBoundingClientRect();
      return {
        x: b.x,
        y: b.y,
        r: b.x + b.width,
        b: b.y + b.height,
        sw: el.scrollWidth,
        cw: el.clientWidth,
      };
    }),
  );
  const navBox = (await nav.boundingBox())!;
  for (const [i, a] of boxes.entries()) {
    expect(a.sw, `link ${i} text is not clipped`).toBeLessThanOrEqual(a.cw);
    expect(a.x).toBeGreaterThanOrEqual(navBox.x);
    expect(a.r).toBeLessThanOrEqual(navBox.x + navBox.width);
    for (const c of boxes.slice(i + 1)) {
      const apart = a.r <= c.x || c.r <= a.x || a.b <= c.y || c.b <= a.y;
      expect(apart, `links ${i} and a later one overlap`).toBe(true);
    }
  }
  const sizes = await links.evaluateAll((els) =>
    els.map((el) => parseFloat(getComputedStyle(el).fontSize)),
  );
  for (const s of sizes) expect(s).toBeGreaterThanOrEqual(14);
  await nav.screenshot({ path: `${SHOTS}/sidebar-nav.png` });
});

test('the Pads page lines its New Pad button up with the section labels', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.route('**/api/pads', (route) =>
    route.fulfill({
      json: {
        pads: [
          {
            id: 'pad_1',
            name: 'Home',
            app: 'Patch',
            chatId: 'chat_bus',
            device: 'desktop',
            createdAt: 1,
            updatedAt: 1,
            pending: 0,
            working: false,
            screens: [],
            screensError: null,
            frameUrl: '',
            share: null,
            thumbUrl: null,
            thumbError: null,
          },
        ],
      },
    }),
  );
  await page.goto(HARNESS);
  await page.getByTestId('nav-pads').click();
  const button = await box(page, 'pads-new');
  const label = (await page.locator('.pads-route .jobs-section-head').first().boundingBox())!;
  const text = await page
    .locator('.pads-route .jobs-section-head')
    .first()
    .evaluate((el) => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft));
  expect(label.width).toBeGreaterThan(0);
  expect(Math.abs(button.x - text)).toBeLessThanOrEqual(1);
});
