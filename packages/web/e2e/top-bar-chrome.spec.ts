import { test, expect } from '@playwright/test';
import { tabs } from './support/layout';

// The app's top row, measured (App Updates: "move the <> buttons to the
// main page, left of top bar. patch in line with window controls. < has too
// much padding on right side. put green dot like a superscript next to patch.
// cluster external window and < closer.").
//
// Which element holds which control is settled in jsdom
// (src/__tests__/topBarChrome.test.tsx); WHERE they land is only answerable in
// a real browser, and the shell's window controls are the thing everything on
// this row is positioned against. The Electron half cannot run here, so the
// lights' own geometry comes from the constants the shell pins them with
// (packages/desktop/src/window-chrome.ts, mirrored into index.css and held
// there by that package's window-chrome.test.ts).
const HARNESS = '/app/dev-harness.html?chat=thread_manager';

// Three 12px lights on a 20px pitch from x=18: they end at x=70, and the strip
// the app keeps clear of them is 84px.
const LIGHTS_RIGHT_EDGE = 70;
const INSET = 96;
const LIGHT_DIAMETER = 12;

/** Boot the harness as if it were an Electron window with a hidden title bar. */
async function asDesktopWindow(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { patch: unknown }).patch = { overlayTitleBar: true };
  });
}

test.describe('the sidebar brand row', () => {
  test('the wordmark starts at the window controls, with nothing between them', async ({
    page,
  }) => {
    await asDesktopWindow(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();

    const mark = (await page.locator('.brand-mark').boundingBox())!;
    // Flush to the strip: the nav controls used to sit here and pushed the
    // wordmark 60px further in, where the brand row clipped it to "patc".
    expect(Math.round(mark.x)).toBe(INSET);
    expect(mark.x).toBeGreaterThanOrEqual(LIGHTS_RIGHT_EDGE);
  });

  test('the wordmark sits on the centre-line the window controls are pinned to', async ({
    page,
  }) => {
    await asDesktopWindow(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();

    // The stylesheet records the centre-line; the shell reads the same number
    // (as `TRAFFIC_LIGHT_POSITION.y + radius`) to place the lights.
    const declared = await page.evaluate(() =>
      Number(
        getComputedStyle(document.documentElement)
          .getPropertyValue('--overlay-titlebar-lights-centre')
          .replace('px', '')
          .trim(),
      ),
    );
    expect(declared).toBeGreaterThan(LIGHT_DIAMETER / 2);

    const mark = (await page.locator('.brand-mark').boundingBox())!;
    // Within a pixel — the row's height comes from the wordmark's own type, so
    // a change to either has to move the declared centre-line with it.
    expect(Math.abs(mark.y + mark.height / 2 - declared)).toBeLessThanOrEqual(1);
  });

  test('the whole wordmark is drawn — the brand row no longer clips it', async ({ page }) => {
    await asDesktopWindow(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();
    const mark = (await page.locator('.brand-mark').boundingBox())!;
    const row = (await page.locator('.brand-row').boundingBox())!;
    // `.brand-row` is `overflow: hidden`, so a mark running past its right edge
    // is not merely cramped — the last letters are painted away.
    expect(mark.x + mark.width).toBeLessThanOrEqual(row.x + row.width + 1);
  });

  test('the connection dot is a superscript on the wordmark', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();

    const mark = (await page.locator('.brand-mark').boundingBox())!;
    const dot = (await page.getByTestId('conn-dot').boundingBox())!;

    // Immediately after the mark, not across the row in the icon cluster.
    expect(dot.x).toBeGreaterThanOrEqual(mark.x + mark.width);
    expect(dot.x - (mark.x + mark.width)).toBeLessThanOrEqual(6);
    // Raised: its whole box sits in the top half of the wordmark's line box.
    expect(dot.y).toBeGreaterThanOrEqual(mark.y);
    expect(dot.y + dot.height).toBeLessThanOrEqual(mark.y + mark.height / 2 + 1);
  });

  test('the sidebar icons read as one cluster near the row edge', async ({ page }) => {
    await page.goto(HARNESS);
    const sidebar = (await page.getByTestId('sidebar').boundingBox())!;
    const collapse = (await page.getByTestId('sidebar-collapse').boundingBox())!;

    // Bell, Back / Forward and collapse are spaced, not touching.
    const bell = (await page.getByTestId('notif-bell').boundingBox())!;
    const nav = (await page.getByTestId('nav-history').boundingBox())!;
    expect(nav.x - (bell.x + bell.width)).toBeGreaterThanOrEqual(6);
    expect(nav.x - (bell.x + bell.width)).toBeLessThanOrEqual(10);
    expect(collapse.x - (nav.x + nav.width)).toBeGreaterThanOrEqual(6);
    expect(collapse.x - (nav.x + nav.width)).toBeLessThanOrEqual(10);
    // And close to the sidebar's own edge, not 20px off it.
    const trailing = sidebar.x + sidebar.width - (collapse.x + collapse.width);
    expect(trailing).toBeLessThanOrEqual(10);
    expect(trailing).toBeGreaterThan(0);
  });
});

test.describe('Back / Forward', () => {
  test('sit in the sidebar brand row beside the bell, one set', async ({ page }) => {
    await page.goto(HARNESS);
    await expect(page.locator('.sb-brand [data-testid="nav-history"]')).toHaveCount(1);
    await expect(page.getByTestId('nav-history')).toHaveCount(1);
    const bell = (await page.getByTestId('notif-bell').boundingBox())!;
    const nav = (await page.getByTestId('nav-history').boundingBox())!;
    expect(nav.x).toBeGreaterThanOrEqual(bell.x + bell.width);
  });

  test('with the sidebar collapsed they lead the first group’s row, the first tab right after', async ({
    page,
  }) => {
    await page.goto(`${HARNESS}&sidebar=hidden`);
    await expect(page.locator('.sb-brand')).toHaveCount(0);
    await expect(page.getByTestId('nav-history')).toHaveCount(1);
    const row = (await page.locator('.tab-row-origin').boundingBox())!;
    const nav = (await page.getByTestId('nav-history').boundingBox())!;
    const tab = (await tabs(page).first().boundingBox())!;
    expect(nav.x).toBeGreaterThanOrEqual(row.x);
    expect(nav.x + nav.width).toBeLessThanOrEqual(tab.x);
    expect(tab.x - (nav.x + nav.width)).toBeLessThanOrEqual(12);
  });

  test('Back returns to the previous selection, Forward undoes it', async ({ page }) => {
    await page.goto(HARNESS);
    const tab = tabs(page).first();
    await expect(tab).toContainText('Manager');
    await page.getByTestId('chat-row-chat_bus').click();
    await expect(tab).not.toContainText('Manager');
    await expect(page.getByTestId('nav-back')).toBeEnabled();
    await page.getByTestId('nav-back').click();
    await expect(tab).toContainText('Manager');
    await expect(page.getByTestId('nav-forward')).toBeEnabled();
    await page.getByTestId('nav-forward').click();
    await expect(tab).not.toContainText('Manager');
  });
});
