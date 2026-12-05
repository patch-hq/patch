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
  test('the ↑ is always there but quiet at rest, full on hover, and sits left of the ×', async ({
    page,
  }) => {
    await page.goto(QUEUED);
    const second = page.locator('[data-queued="true"]').nth(1);
    await expect(second).toBeVisible();

    const promote = second.getByTestId('queued-promote');
    // There without hover or focus, but subdued.
    await expect(promote).toBeVisible();
    await expect(promote).toHaveCSS('opacity', '0.55');
    await promote.hover();
    await expect(promote).toHaveCSS('opacity', '1');
    // The controls sit on the bubble's line, to its left, with no status text.
    const bubble = await second.getByTestId('msg-content').boundingBox();
    const box = await promote.boundingBox();
    if (!bubble || !box) throw new Error('missing queued boxes');
    expect(box.x + box.width).toBeLessThanOrEqual(bubble.x + 1);
    await expect(second.getByTestId('queued-tools')).toHaveText('');

    // Constructive control before the destructive one.
    const up = await promote.boundingBox();
    const remove = await second.getByTestId('queued-remove').boundingBox();
    if (!up || !remove) throw new Error('missing queued control boxes');
    expect(up.x).toBeLessThan(remove.x);
    // Named by its tooltip, and a real, clickable target, not a 0-sized sliver.
    await expect(promote).toHaveAttribute('aria-label', 'Send now');
    expect(up.width).toBeGreaterThanOrEqual(20);
    expect(up.height).toBeGreaterThanOrEqual(16);
    // ↑, ✎, × in that order.
    const edit = await second.getByTestId('queued-edit').boundingBox();
    if (!edit) throw new Error('missing queued edit box');
    expect(up.x).toBeLessThan(edit.x);
    expect(edit.x).toBeLessThan(remove.x);
  });

  // spec/04 ## Message queueing — the chip says WHEN the turn goes in. Position
  // is counted over the queued block as rendered, so removing the head renumbers
  // the rest immediately — the numbering never contradicts what's on screen.
  test('the queue numbers itself, and removing the head renumbers the rest', async ({ page }) => {
    await page.goto(QUEUED);
    const queued = page.locator('[data-queued="true"]');
    await expect(queued.nth(0).getByTestId('queued-tools')).toHaveAttribute(
      'aria-label',
      'Goes in after this step',
    );
    await expect(queued.nth(1).getByTestId('queued-tools')).toHaveAttribute(
      'aria-label',
      '2nd · after this step',
    );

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
    await expect(after.nth(0).getByTestId('queued-tools')).toHaveAttribute(
      'aria-label',
      'Goes in after this step',
    );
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

  // spec/04 ## Message queueing — the queued block is the last thing in the
  // stream. jsdom proves the DOM order; this proves what the user actually sees:
  // the dots sit ABOVE the queued turns on screen.
  test('the queued block sits below the thinking indicator while the turn runs', async ({
    page,
  }) => {
    await page.goto(QUEUED);
    const indicator = page.getByTestId('thinking-indicator');
    await expect(indicator).toBeVisible();

    const dots = await indicator.boundingBox();
    const first = await page.locator('[data-queued="true"]').nth(0).boundingBox();
    const settled = await page.getByTestId('msg').first().boundingBox();
    if (!dots || !first || !settled) throw new Error('missing stream boxes');

    // Settled turn, then the dots, then the queue — top to bottom.
    expect(settled.y).toBeLessThan(dots.y);
    expect(dots.y).toBeLessThan(first.y);
  });

  // spec/14 § Discoverability — a control's tooltip carries its shortcut. ⌘↵
  // promotes the HEAD of the queue, so only the head's ↑ names the chord;
  // naming it on a chip the chord would not act on would misdescribe the key.
  test('every promote reads Send now, every × reads Remove', async ({ page }) => {
    await page.goto(QUEUED);
    const promotes = page.locator('[data-queued="true"]').getByTestId('queued-promote');
    await expect(promotes.nth(0)).toHaveAttribute('title', 'Send now');
    await expect(promotes.nth(1)).toHaveAttribute('title', 'Send now');
    const removes = page.locator('[data-queued="true"]').getByTestId('queued-remove');
    await expect(removes.nth(0)).toHaveAttribute('aria-label', 'Remove');
  });

  test('↑ goes to full strength on keyboard focus too', async ({ page }) => {
    await page.goto(QUEUED);
    const promote = page.locator('[data-queued="true"]').nth(0).getByTestId('queued-promote');
    await promote.focus();
    await expect(promote).toHaveCSS('opacity', '1');
  });

  // Hovering or focusing ↑ shows what would send: it and the ones above are
  // outlined, the ones below fade.
  test('hovering ↑ on the 2nd of two outlines both; on the 1st it fades the 2nd', async ({
    page,
  }) => {
    await page.goto(QUEUED);
    const queued = page.locator('[data-queued="true"]');
    await queued.nth(0).getByTestId('queued-promote').hover();
    await expect(queued.nth(0)).toHaveAttribute('data-queue-scope', 'send');
    await expect(queued.nth(1)).toHaveAttribute('data-queue-scope', 'stay');
    await expect(queued.nth(1)).toHaveCSS('opacity', '0.45');
    await queued.nth(1).getByTestId('queued-promote').hover();
    await expect(queued.nth(0)).toHaveAttribute('data-queue-scope', 'send');
    await expect(queued.nth(1)).toHaveAttribute('data-queue-scope', 'send');
    await page.mouse.move(5, 5);
    await expect(queued.nth(0)).not.toHaveAttribute('data-queue-scope', /.+/);
  });
});

// spec/04 ## Message queueing — nothing interrupts on a timer: a queue waiting
// behind a running turn carries no countdown ring (removed 2026-09-29).
test('a running queue shows no auto-interrupt countdown', async ({ page }) => {
  await page.goto(QUEUED);
  await expect(page.locator('[data-queued="true"]').first()).toBeVisible();
  await expect(page.getByTestId('queued-countdown')).toHaveCount(0);
});
