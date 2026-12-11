import { test, expect } from '@playwright/test';

// spec/14 § Sidebar §1 and § Layout — the approved sidebar layout redesign
// (design/chat-page-refactor): the filter and the list options are one fixed
// header with a hard top edge above the list; the bottom nav is a single row
// of compact tabs with Files among them; the sidebar divider shows a grab
// handle, drags wider (max 600) and resets on double-click.
// Measured layout — jsdom cannot answer any of it.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test.describe('sidebar layout redesign', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(HARNESS);
    await expect(page.getByTestId('sidebar')).toBeVisible();
  });

  test('the list header is one band with a hard top edge above the list', async ({ page }) => {
    const header = page.locator('.sidebar-controls');
    await expect(header.getByTestId('sidebar-view-menu')).toBeVisible();
    await expect(header.getByTestId('list-options-menu')).toBeVisible();
    const edge = await header.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth));
    expect(edge).toBeGreaterThanOrEqual(1);
    const h = (await header.boundingBox())!;
    const list = (await page.getByTestId('sb-scroll').boundingBox())!;
    expect(list.y).toBeGreaterThanOrEqual(h.y + h.height - 0.5);
  });

  test('bottom nav links are compact and stay inside the sidebar', async ({ page }) => {
    const ids = ['nav-files', 'nav-pads', 'nav-jobs', 'nav-settings'];
    const boxes = [];
    for (const id of ids) boxes.push((await page.getByTestId(id).boundingBox())!);
    expect(boxes[0]!.height).toBeLessThan(44);
    expect(boxes[0]!.width).toBeLessThan(120);
    const sb = (await page.getByTestId('sidebar').boundingBox())!;
    const last = boxes[boxes.length - 1]!;
    expect(last.x + last.width).toBeLessThanOrEqual(sb.x + sb.width);
  });

  test('divider has a visible grab handle', async ({ page }) => {
    const handle = await page.getByTestId('sidebar-divider').evaluate((el) => {
      const cs = getComputedStyle(el, '::before');
      return { w: parseFloat(cs.width), h: parseFloat(cs.height), bg: cs.backgroundColor };
    });
    expect(handle.w).toBeGreaterThan(2);
    expect(handle.h).toBeGreaterThan(20);
    expect(handle.bg).not.toBe('rgba(0, 0, 0, 0)');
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
