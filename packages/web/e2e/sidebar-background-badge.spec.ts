import { test, expect } from '@playwright/test';

// spec/14 § Status badges — the `background` state.
//
// A backgrounded command or sub-agent outlives the turn that launched it, so
// the chat settles `idle` with work still in flight and the sidebar drew the
// finished tick over it. jsdom proves the derivation and the wiring; this
// proves the row really paints a STATIC glyph with the real CSS, in the slot
// the tick used to occupy. It used to spin — deliberately reverted (User: a
// spin is the strongest "happening right now" signal there is, which belongs
// to `working` alone; a quiet background job competing for that same
// attention was the opposite of what a calm, ignorable-until-it-matters
// status needs).
//
// `chat_bgtask` is the harness chat that has two background tasks running — the
// same two its chips name, so the sidebar row and the list are
// checked against each other in one page.
const HARNESS = '/app/dev-harness.html?chat=chat_bgtask';

test.describe('sidebar background-job badge', () => {
  test('the row shows a static glyph where the tick was, and the chips agree', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(HARNESS);
    const row = page.getByTestId('chat-row-chat_bgtask');
    await expect(row).toBeVisible();

    const badge = row.getByTestId('badge-background');
    await expect(badge).toBeVisible();
    // The states it replaces are gone from this row — that is the whole ask.
    await expect(row.getByTestId('badge-read')).toHaveCount(0);
    await expect(row.getByTestId('badge-done')).toHaveCount(0);

    // Named for a reader who cannot see the glyph.
    await expect(badge).toHaveAttribute('title', 'Background job running');
    await expect(badge).toHaveAttribute('aria-label', 'background job running');
    // A drawn glyph, not a dot.
    await expect(badge.locator('svg')).toHaveCount(1);

    // The open chat's count names the same work, so the two readouts
    // cannot be telling the reader different things.
    await expect(page.getByTestId('background-chip')).toHaveText('2');

    // A chat with nothing running is unaffected: still the tick's own slot,
    // still the badge it always drew.
    const other = page.getByTestId('chat-row-chat_md');
    await expect(other.getByTestId('badge-background')).toHaveCount(0);
  });
});

test('working, permission and done badges are painted in three different colours', async ({
  page,
}) => {
  await page.goto('/app/dev-harness.html?chat=chat_md');
  await page.evaluate(() => {
    const w = window as unknown as {
      __store: { getState: () => { applyEvent: (e: unknown) => void } };
    };
    w.__store.getState().applyEvent({
      type: 'chat.state',
      chatId: 'chat_scroll',
      chatStatus: { state: 'waiting_for_user', since: 0 },
      permissionMode: 'auto',
      lastUpdated: Date.now(),
      lastActivityAt: Date.now(),
    });
  });
  const colour = (row: string, badge: string) =>
    page
      .locator(`[data-testid="chat-row-${row}"] [data-testid="badge-${badge}"]`)
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  const working = await colour('chat_bus', 'working');
  const permission = await colour('chat_scroll', 'permission');
  const done = await colour('chat_forked', 'done');
  expect(new Set([working, permission, done]).size).toBe(3);
});
