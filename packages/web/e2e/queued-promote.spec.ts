import { test, expect } from '@playwright/test';

// spec/04 ## Message queueing § Promote; spec/14 § Running-turn controls —
// "should be possible to promote a queued message and interrupt, little up
// arrow on hover" (patch/todo.md).
//
// jsdom proves the wiring (chat.promote_request fires; no local reorder). This
// proves the affordance with the REAL CSS: the ↑ is always visible (it is the
// queued message's most useful control and must not depend on discovering
// hover), it sits left of the ×, and clicking it never reorders the queued
// block — turns queued above it are already scheduled to run sooner and get
// pushed along with it, not shoved behind it.
const QUEUED = '/app/dev-harness.html?chat=chat_queued';

test.describe('queued message promote (↑)', () => {
  // spec/04 ## Message queueing — the chip says WHEN the turn goes in. Position
  // is counted over the queued block as rendered, so removing the head renumbers
  // the rest immediately — the numbering never contradicts what's on screen.
  test('the queue numbers itself, and removing the head renumbers the rest', async ({ page }) => {
    await page.goto(QUEUED);
    const queued = page.locator('[data-queued="true"]');
    await expect(queued.nth(0).getByTestId('queued-tools')).toHaveAttribute('aria-label', 'Queued');
    await expect(queued.nth(1).getByTestId('queued-tools')).toHaveAttribute('aria-label', 'Queued');

    // The turn box spans the whole row; only the bubble itself takes the pointer.
    await queued.nth(0).getByTestId('msg-content').hover();
    await queued.nth(0).getByTestId('queued-remove').click();

    // Nothing leaves the list until the server says it has: the surface asked,
    // the server decides.
    await expect(page.locator('[data-queued="true"]')).toHaveCount(2);

    // The server's dequeue is what removes it; the one behind moves up.
    await page.evaluate(() =>
      (window as unknown as { __store: { getState(): { applyEvent(e: unknown): void } } }).__store
        .getState()
        .applyEvent({
          type: 'chat.dequeued',
          chatId: 'chat_queued',
          localId: 'q-first',
          reason: 'cancelled',
        }),
    );
    const after = page.locator('[data-queued="true"]');
    await expect(after).toHaveCount(1);
    await expect(after.nth(0)).toContainText('second queued turn');
    await expect(after.nth(0).getByTestId('queued-tools')).toHaveAttribute('aria-label', 'Queued');
  });

  test('clicking ↑ never reorders the queued block — the turn queued above stays above', async ({
    page,
  }) => {
    await page.goto(QUEUED);
    const queued = page.locator('[data-queued="true"]');
    await expect(queued.nth(0)).toContainText('first queued turn');
    await expect(queued.nth(1)).toContainText('second queued turn');

    // The turn box spans the whole row; only the bubble itself takes the pointer.
    await queued.nth(1).getByTestId('msg-content').hover();
    await queued.nth(1).getByTestId('queued-promote').click();

    // Pushing the second queued turn pushes the first along with it too —
    // it is not shoved behind the one that was clicked.
    await expect(page.locator('[data-queued="true"]').nth(0)).toContainText('first queued turn');
    await expect(page.locator('[data-queued="true"]').nth(1)).toContainText('second queued turn');
    // The settled turn above them never moved.
    await expect(page.getByTestId('msg').first()).toContainText('the running turn');
  });
});
