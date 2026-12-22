import { test, expect, type Page } from '@playwright/test';
import { groups, newGroup } from './support/layout';

// Five groups stay navigable at a laptop width, the sidebar's page links read cleanly at the
// default width, and the Pads page lines up.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';
const SHOTS = '/tmp/tabs-j';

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

const box = async (page: Page, testId: string) => (await page.getByTestId(testId).boundingBox())!;

test('1200px: five groups scroll sideways and the focused group is fully visible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await fiveGroups(page);
  const strip = page.locator('.pane-split-row').first();
  expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expectFocusedGroupInView(page);
  await expectEveryGroupRendered(page);
  await page.screenshot({ path: `${SHOTS}/1200-five-groups.png` });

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
  // Files left the nav for the sidebar's Chats/Files switch.
  await expect(links).toHaveCount(6);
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
