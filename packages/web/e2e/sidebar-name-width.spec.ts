import { test, expect } from '@playwright/test';

// spec/14 § Sidebar → Row tools: the top-right slot is only as wide as what is
// currently in it, so a chat name runs the full width up to the timestamp and
// ellipsises only when it genuinely runs out of room (Todoist: "truncation is
// too early in sidebar for chat names").
//
// This can only be proven in a real browser: the bug was grid track sizing —
// `.row-tools` was hidden with `opacity: 0`, which leaves it in flow, so the
// `auto` third track stayed as wide as all four 24px action chips (108px at the
// stock sidebar width) and the name's `1fr` track was ~60px narrower than the
// space actually free next to the visible timestamp.
const HARNESS = '/app/dev-harness.html?chat=thread_manager';

const LONG_NAME = 'Refactor the sidebar row layout and measure the real available width';

/** Rename a seeded chat in place, so no extra row joins the sidebar. */
async function giveLongName(page: import('@playwright/test').Page, chatId: string): Promise<void> {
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

test.describe('sidebar chat name width', () => {
  test('a long chat name uses every pixel up to the timestamp before it ellipsises', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    const row = page.getByTestId('chat-row-chat_bus');
    await expect(row).toBeVisible();
    await giveLongName(page, 'chat_bus');
    await expect(row.locator('.name')).toHaveText(LONG_NAME);

    const name = row.locator('.name');
    const when = row.getByTestId('row-when-chat_bus');
    const nameBox = (await name.boundingBox())!;
    const whenBox = (await when.boundingBox())!;

    // The name really is truncated (so the width assertion below is about a
    // name that wants more room, not one that already fits).
    const clipped = await name.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(clipped).toBe(true);

    // No dead gap: the name's box reaches the timestamp, give or take the row's
    // 8px grid gap. Before the fix there was an extra ~60px of empty space here
    // — the width the hidden action chips were still reserving.
    const gap = whenBox.x - (nameBox.x + nameBox.width);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(9);

    // And the name is the row's dominant track, not a minority of it.
    const rowBox = (await row.boundingBox())!;
    expect(nameBox.width / rowBox.width).toBeGreaterThan(0.5);
  });

  // spec/14 § Copy: clipping the name is only acceptable because the full value
  // is recoverable on hover. Hovering is what clips it hardest (the tools take
  // the slot), so the tooltip has to be on the row itself, not on the label.
  test('a clipped name is recoverable as a hover tooltip, at rest and while hovered', async ({
    page,
  }) => {
    await page.goto(HARNESS);
    const row = page.getByTestId('chat-row-chat_bus');
    await expect(row).toBeVisible();
    await giveLongName(page, 'chat_bus');
    await expect(row.locator('.name')).toHaveText(LONG_NAME);

    const name = row.locator('.name');
    expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(row).toHaveAttribute('title', LONG_NAME);

    // Hovering shrinks the visible name further; the tooltip still carries all
    // of it, so the row is at its most readable exactly when it is most clipped.
    const atRest = (await name.boundingBox())!.width;
    await row.hover();
    await expect(row.locator('.row-tools')).toBeVisible();
    expect((await name.boundingBox())!.width).toBeLessThan(atRest);
    // After the hover pause TooltipHost takes the native `title` off the row and
    // draws the same text as its own bubble, so the value is carried by one or
    // the other — which of them depends on how long the hover has lasted.
    await expect
      .poll(
        async () =>
          (await row.getAttribute('title')) ??
          (await page.getByTestId('app-tooltip').textContent()),
      )
      .toBe(LONG_NAME);
  });
});
