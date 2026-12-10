import { test, expect } from '@playwright/test';

// spec/14 § Batch mode — a running batch is impossible to miss: it replaces the
// chat list and the view dropdown on every load, and only `End batch` (or the
// batch ending) brings the list back.

const HARNESS = '/app/dev-harness.html';

const RUNNING = {
  batch: {
    id: 'b1',
    startedAt: Date.now(),
    checkIn: { type: 'time', minutes: 20 },
    checkInAt: Date.now() + 20 * 60_000,
    members: [],
    checkedIn: false,
    openedMemberIds: [],
  },
  carryover: [],
};

test('a running batch takes over the sidebar until it is ended', async ({ page }) => {
  let running = true;
  await page.route('**/api/batch', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(running ? RUNNING : { batch: null, carryover: [] }),
    }),
  );
  await page.route('**/api/batch/end', async (route) => {
    running = false;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ batch: null, carryover: [] }),
    });
  });

  await page.goto(HARNESS);

  await expect(page.getByTestId('batch-running')).toBeVisible();
  await expect(page.getByTestId('batch-checkin-time')).toBeVisible();
  await expect(page.getByTestId('sidebar-view-menu')).toHaveCount(0);

  await page.getByTestId('batch-end').click();

  await expect(page.getByTestId('batch-running')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-view-menu')).toBeVisible();
});
