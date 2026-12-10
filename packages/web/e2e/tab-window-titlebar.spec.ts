import { test, expect } from '@playwright/test';

// spec/05 § Desktop packaging → Window chrome. A tab detached into its own
// window boots with the sidebar hidden and no native title bar, so the first
// group's tab row is the top row and the macOS traffic lights float over it:
// the tabs must start right of the lights, on their centre-line.

const LIGHTS_RIGHT_EDGE = 70;
const LIGHTS_CENTRE = 37;

test('in the desktop shell the first tab clears the traffic lights and sits on their centre-line', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { patch: unknown }).patch = { overlayTitleBar: true };
  });
  await page.goto('/app/dev-harness.html?chat=thread_manager&sidebar=hidden');
  const tab = (await page.locator('.tab-row-origin .pane-tab').first().boundingBox())!;
  const title = (await page.locator('.tab-row-origin .pane-tab-title').first().boundingBox())!;
  expect(title.x).toBeGreaterThanOrEqual(LIGHTS_RIGHT_EDGE);
  expect(Math.abs(tab.y + tab.height / 2 - LIGHTS_CENTRE)).toBeLessThanOrEqual(2);
});
