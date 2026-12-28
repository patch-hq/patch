import { test, expect } from '@playwright/test';

// Layout glitches that only exist at a phone-width viewport, so only a
// real browser at that viewport can see them (jsdom has no layout at all):
//
//  1. The chat header's hamburger menu: an absolutely positioned box
//     shrink-to-fits against its containing block (the 28px trigger), so a
//     long item label could wrap onto two lines, leaving its icon centred
//     between them with nothing beside it.
//  2. The edit pencil on a user turn: it stacked BELOW the bubble, and since
//     `hover: none` keeps it permanently visible on touch, it read as an icon
//     floating in empty space. spec/14 § Main chat panel puts it to the turn's
//     LEFT.
//
// Every assertion here is geometric on purpose — both elements were present
// and "visible" throughout; only their boxes were wrong.
const PHONE = { width: 390, height: 844 };

test.describe('chat bar ⋯ menu at phone width', () => {
  test.use({ viewport: PHONE });

  test.beforeEach(async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_bus');
    await expect(page.locator('.chat-bar')).toBeVisible();
    await page.getByTestId('action-more').click();
    await expect(page.getByTestId('head-menu')).toBeVisible();
  });

  test('every menu item is a single line, and the menu stays inside the window', async ({
    page,
  }) => {
    const menu = page.getByTestId('head-menu');
    const menuBox = (await menu.boundingBox())!;
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(PHONE.width);

    const items = menu.locator('.menu-item');
    const count = await items.count();
    expect(count).toBeGreaterThan(5);
    const heights: number[] = [];
    for (let i = 0; i < count; i++) heights.push((await items.nth(i).boundingBox())!.height);
    // The wrapped item was 62px against its siblings' 37px. One line each means
    // one height, bar the snooze row's slightly taller trigger.
    expect(Math.max(...heights)).toBeLessThan(Math.min(...heights) * 1.4);

    const { scrollWidth, innerWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
  });
});

// `hasTouch` is what makes `@media (hover: none)` apply, which is what keeps the
// pencil permanently visible — the state the user actually looks at on a phone.
test.describe('edit pencil on a user turn at phone width', () => {
  test.use({ viewport: PHONE, hasTouch: true });

  test('sits beside the bubble, not on a line of its own below it', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_forked');
    const turn = page.locator('.msg-user').first();
    await expect(turn).toBeVisible();

    const edit = turn.getByTestId('msg-edit');
    // On touch it is always shown — so its placement is always on display.
    await expect(edit).toHaveCSS('opacity', '1');

    const bubble = (await turn.getByTestId('msg-content').boundingBox())!;
    const pencil = (await edit.boundingBox())!;

    // Beside, not below: it shares the bubble's vertical band and sits to its left.
    expect(pencil.y).toBeGreaterThanOrEqual(bubble.y - 0.5);
    expect(pencil.y + pencil.height).toBeLessThanOrEqual(bubble.y + bubble.height + 0.5);
    expect(pencil.x + pencil.width).toBeLessThanOrEqual(bubble.x);
    // And attached to it — a small gutter, not a stretch of empty row.
    expect(bubble.x - (pencil.x + pencil.width)).toBeLessThanOrEqual(12);

    // The turn is no taller than its bubble plus the 16px tail every message
    // carries (spec/14 § Breathing room) — a pencil stacked on a line of its own
    // would add its own ~20px on top of that.
    const turnBox = (await turn.boundingBox())!;
    expect(turnBox.height).toBeLessThanOrEqual(bubble.height + 16 + 1);

    // It stays a real tap target.
    expect(pencil.width).toBeGreaterThanOrEqual(16);
    expect(pencil.height).toBeGreaterThanOrEqual(16);
  });
});
