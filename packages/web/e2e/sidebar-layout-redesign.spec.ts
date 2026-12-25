import { test, expect } from '@playwright/test';

// spec/14 § Sidebar §1 and § Layout — the sidebar divider drags wider (max 600) and
// resets on double-click. Measured layout — jsdom cannot answer it.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test.describe('sidebar layout redesign', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();
  });

  test('dragging the divider widens the sidebar, capped at 600; double-click resets', async ({
    page,
  }) => {
    const sb = page.getByTestId('sidebar');
    const div = page.getByTestId('sidebar-divider');
    const start = (await sb.boundingBox())!.width;
    const d = (await div.boundingBox())!;
    const y = d.y + d.height / 2;
    await page.mouse.move(d.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(d.x + 2 + 120, y, { steps: 5 });
    await page.mouse.up();
    const wider = (await sb.boundingBox())!.width;
    expect(wider).toBeGreaterThan(start + 100);

    const d2 = (await div.boundingBox())!;
    await page.mouse.move(d2.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(d2.x + 2 + 900, y, { steps: 5 });
    await page.mouse.up();
    expect((await sb.boundingBox())!.width).toBeLessThanOrEqual(600);

    await div.dblclick();
    expect((await sb.boundingBox())!.width).toBeCloseTo(280, 0);
  });
});
