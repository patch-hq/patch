import { test, expect } from '@playwright/test';

// Back and Forward sit in the sidebar's brand row beside the bell. When no full sidebar
// shows (collapsed, or the mini rail) they sit in the group area's top-left slot instead,
// and are never drawn twice.
const SCREENS = ['chat=chat_bus', 'chat=new', 'route=/jobs/new', 'route=/settings', 'route=/jobs'];

test('Back/Forward sit beside the bell, at the same place on every screen', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  const seen: { screen: string; x: number; y: number }[] = [];
  for (const screen of SCREENS) {
    await page.goto(`/app/dev-harness.html?${screen}`);
    const back = page.getByTestId('nav-back');
    await expect(back).toHaveCount(1);
    const b = (await back.boundingBox())!;
    const bell = (await page.getByTestId('notif-bell').boundingBox())!;
    expect(b.x, `${screen} after the bell`).toBeGreaterThanOrEqual(bell.x + bell.width - 1);
    expect(Math.abs(b.y + b.height / 2 - (bell.y + bell.height / 2))).toBeLessThanOrEqual(3);
    seen.push({ screen, x: b.x, y: b.y });
  }
  for (const s of seen) {
    expect(Math.abs(s.x - seen[0]!.x), `${s.screen} x`).toBeLessThanOrEqual(1);
    expect(Math.abs(s.y - seen[0]!.y), `${s.screen} y`).toBeLessThanOrEqual(1);
  }
});

test('with the sidebar collapsed they move to the group area’s top-left, once', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto('/app/dev-harness.html?chat=chat_bus');
  await page.getByTestId('sidebar-collapse').click();
  await expect(page.getByTestId('nav-back')).toHaveCount(1);
  await expect(page.getByTestId('nav-forward')).toHaveCount(1);
  const pane = (await page.getByTestId('pane-area').boundingBox())!;
  const back = (await page.getByTestId('nav-back').boundingBox())!;
  expect(back.x).toBeLessThan(pane.x + 120);
  expect(back.y).toBeLessThan(pane.y + 60);

  await page.getByTestId('sidebar-expand').click();
  await expect(page.getByTestId('notif-bell')).toBeVisible();
  await expect(page.getByTestId('nav-back')).toHaveCount(1);
  const inBrandRow = await page.getByTestId('nav-back').evaluate((el) => !!el.closest('.sb-brand'));
  expect(inBrandRow).toBe(true);
});
