import { test, expect } from '@playwright/test';

// spec/09 § `### push`, spec/14 ## Main chat panel — a patch_notify call
// carrying deepLink renders as a tappable link row on the collapsed tool-call
// summary itself (not buried in the expanded JSON), the same URI a push tap
// on the phone would open.
const DEEPLINK = '/app/dev-harness.html?chat=chat_deeplink';

test.describe('tool-call deep link', () => {
  test('a patch_notify call with a deepLink shows a tappable link on the collapsed summary', async ({
    page,
  }) => {
    await page.goto(DEEPLINK);
    const row = page.locator('[data-testid="notify-box"][data-deeplink="true"]');
    await expect(row).toBeVisible();
    await expect(row).toContainText('Sent you a notification');

    const link = row.getByTestId('tool-call-deeplink');
    await expect(link).toBeVisible();
    await expect(link).toContainText('https://citymapper.com/directions');
    await expect(link).toHaveAttribute(
      'href',
      'https://citymapper.com/directions?startcoord=51.4536,-2.5892&endcoord=51.4816,-2.5952',
    );
    await expect(link).toHaveAttribute('target', '_blank');
  });

  // The state is the box's icon now (green tick, orange dot, red alert), not a
  // fill: the box shows the message itself.
  test('the notify row is a box showing the message', async ({ page }) => {
    await page.goto(DEEPLINK);
    const box = page.getByTestId('notify-box');
    await expect(box).toContainText('Route to the venue is ready');
  });
});
