import { test, expect } from '@playwright/test';

// spec/14 § Sidebar §3 (Pinned chats): a pinned row is drawn exactly like an
// in-folder row — its top-right slot shows the relative time at rest and yields
// to the action icons only on hover — with a small accent pin glyph beside the
// name carrying the pinned state instead.
//
// The regression this guards is layout, so it can only be proven in a real
// browser. Pinning used to hold `.row-tools` open at rest (`.sb-row.pinned
// .row-tools { display: inline-flex }`) and blank the time (`.sb-row.pinned
// .row-when { visibility: hidden }`). Because the time and the tools share ONE
// `auto` grid track, holding four 24px chips in it both hid the timestamp
// outright and left the name's `1fr` track about half its normal width — so the
// chats singled out as important were the only ones whose titles could not be
// read.
const HARNESS = '/app/dev-harness.html?chat=thread_manager';

const LONG_NAME = 'Sync everything to hetzner and then check the deploy logs afterwards';

type Page = import('@playwright/test').Page;

/** Rename a seeded chat in place, so no extra row joins the sidebar. */
async function giveLongName(page: Page, chatId: string): Promise<void> {
  await page.evaluate(
    ([id, name]) => {
      (
        window as unknown as {
          __store: {
            getState: () => { patchRow: (c: string, patch: { name: string | null }) => void };
          };
        }
      ).__store
        .getState()
        .patchRow(id, { name });
    },
    [chatId, LONG_NAME] as const,
  );
}

/** Pin/unpin a seeded chat through the store, as the REST round-trip would. */
async function setPinned(page: Page, chatId: string, pinned: boolean): Promise<void> {
  await page.evaluate(
    ([id, next]) => {
      (
        window as unknown as {
          __store: { getState: () => { patchRow: (c: string, p: object) => void } };
        }
      ).__store
        .getState()
        .patchRow(id as string, {
          pinned: next as boolean,
          pinnedAt: next ? Date.now() : null,
        });
    },
    [chatId, pinned] as const,
  );
}

/** Park the pointer clear of the sidebar so no row is hovered. */
async function unhover(page: Page): Promise<void> {
  await page.mouse.move(900, 500);
}

test.describe('pinned sidebar row', () => {
  test('a pinned row marks its state at rest and keeps its full tool cluster on hover', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    await expect(page.getByTestId('chat-row-chat_bus')).toBeVisible();
    await giveLongName(page, 'chat_bus');
    await setPinned(page, 'chat_bus', true);
    const row = page.getByTestId('pinned-section').getByTestId('chat-row-chat_bus');
    await expect(row).toBeVisible();
    await unhover(page);

    // Pinned state still reads without hovering — a small grey pin sits in
    // the top-right slot, left of the time, and NOTHING sits before the title
    // (spec/14 § Sidebar § Row marks: the only mark beside the name is a goal).
    const glyph = row.getByTestId('row-pin-chat_bus');
    await expect(glyph).toBeVisible();
    const glyphBox = (await glyph.boundingBox())!;
    const timeBox = (await row.locator('.when-time').boundingBox())!;
    expect(glyphBox.x + glyphBox.width).toBeLessThanOrEqual(timeBox.x + 1);
    await expect(row.locator('.name > svg, .name > span > svg')).toHaveCount(0);

    // The title ellipsises on `.name` itself — with no mark before it the
    // name is the plain text node every ordinary row carries.
    expect(await row.locator('.name').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(row.locator('.name')).toHaveText(LONG_NAME);

    // Hovering reveals all four actions, same as any other row, with the pin
    // reading as active.
    await row.hover();
    for (const id of ['archive-btn-chat_bus', 'pin-btn-chat_bus', 'row-mic-chat_bus']) {
      await expect(row.getByTestId(id)).toBeVisible();
    }
    await expect(row.getByTestId('pin-btn-chat_bus')).toHaveClass(/is-pinned/);
  });
});
