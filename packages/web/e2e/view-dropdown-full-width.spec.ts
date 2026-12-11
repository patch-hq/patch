import { test, expect } from '@playwright/test';

// The controls row is the filter on the left and grouping/sort on the right
// (SidebarListHeader): between them they fill it and neither overflows it.

const HARNESS = '/app/dev-harness.html?chat=chat_md';

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 800 },
]) {
  test(`view dropdown fills the controls row at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(HARNESS);
    if (viewport.width < 768) await page.getByTestId('sidebar-expand').click();
    const controls = page.locator('.sidebar-controls');
    const trigger = page.getByTestId('sidebar-view-trigger');
    const options = page.getByTestId('list-options-trigger');
    await expect(trigger).toBeVisible();
    await expect(options).toBeVisible();
    // Poll: the sidebar may still be animating open at narrow widths.
    await expect
      .poll(async () => {
        const c = (await controls.boundingBox())!;
        const t = (await trigger.boundingBox())!;
        const o = (await options.boundingBox())!;
        const inside = t.x >= c.x - 1 && o.x + o.width <= c.x + c.width + 1;
        const apart = t.x + t.width <= o.x + 1;
        const fills = t.width + o.width >= c.width * 0.8;
        return inside && apart && fills;
      })
      .toBe(true);
  });
}
