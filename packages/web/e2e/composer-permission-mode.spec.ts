import { test, expect } from '@playwright/test';

// Approval mode in the composer (spec/14 § Composer — Approval mode). Todoist,
// Patch Updates: "show approval mode at the bottom under text input as a
// dropdown." It used to be a row of pills inside the Tools sidebar, two clicks
// away from the turn it governs; it is now a dropdown in the composer's action
// row, under the text input, after the utility buttons.
//
// These run in a real browser because the claim is a LAYOUT one — the list opens upward and
// fits the window — which jsdom cannot answer. The choices and the frames they send are
// in composer-permission-mode.test.tsx.

const HARNESS = '/app/dev-harness.html?chat=chat_md';

test.describe('Composer approval mode', () => {
  // Todoist 6hr2VWg7J5v5wwhF: the list was a native select popup that ran off the
  // bottom of the window from the composer row. It now stays inside the viewport
  // and opens upward.
  test('the list opens upward and stays inside the window', async ({ page }) => {
    await page.goto(HARNESS);
    await page.getByTestId('permission-mode').click();
    const list = page.getByTestId('permission-mode-list');
    await expect(list).toHaveAttribute('data-direction', 'up');
    const box = (await list.boundingBox())!;
    const trigger = (await page.getByTestId('permission-mode').boundingBox())!;
    const vh = page.viewportSize()!.height;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(vh);
    expect(box.y + box.height).toBeLessThanOrEqual(trigger.y);
  });

  test('at phone width the mode list and its descriptions stay inside the screen', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(HARNESS);
    await page.getByTestId('permission-mode').click();
    const list = page.getByTestId('permission-mode-list');
    await expect(list).toBeVisible();
    for (const box of await Promise.all([
      list.boundingBox(),
      ...(await list.locator('.model-option-desc').all()).map((d) => d.boundingBox()),
    ])) {
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    }
  });
});
