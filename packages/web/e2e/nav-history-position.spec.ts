import { test, expect } from '@playwright/test';

// Back and Forward live in the top bar, at the start of the first group's tab row, so they
// sit at the same place whatever the focused tab shows.
const SCREENS = ['chat=chat_bus', 'chat=new', 'route=/jobs/new', 'route=/settings', 'route=/jobs'];

test('Back/Forward sit at the same place on every screen', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  const seen: { screen: string; x: number; y: number }[] = [];
  for (const screen of SCREENS) {
    await page.goto(`/app/dev-harness.html?${screen}`);
    const back = page.getByTestId('nav-back').first();
    await back.waitFor();
    const b = (await back.boundingBox())!;
    seen.push({ screen, x: b.x, y: b.y });
  }
  for (const s of seen) {
    expect(Math.abs(s.x - seen[0]!.x), `${s.screen} x`).toBeLessThanOrEqual(1);
    expect(Math.abs(s.y - seen[0]!.y), `${s.screen} y`).toBeLessThanOrEqual(1);
  }
});
