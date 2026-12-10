import { test, expect } from '@playwright/test';

// spec/12 § How a turn ends: one display for a turn that did not finish, at
// desktop and phone widths. What the provider said is behind Details.
for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 390, height: 780 }],
] as const) {
  test.describe(name, () => {
    test.use({ viewport });
    const open = (page: import('@playwright/test').Page, chat: string) =>
      page.goto(`/app/dev-harness.html?chat=${chat}`);

    test('a provider error is a headline, with the provider’s text behind Details', async ({
      page,
    }) => {
      await open(page, 'chat_context_overflow');
      await expect(page.getByTestId('turn-failure-head')).toHaveText('Claude returned an error');
      await expect(page.getByTestId('turn-failure-retry')).toBeVisible();
      await expect(page.getByTestId('turn-failure-continue')).toBeVisible();
      await page.getByTestId('turn-failure-details').locator('summary').click();
      await expect(page.getByTestId('turn-failure-details').locator('pre')).toContainText(
        '400 · invalid_request_error',
      );
      await expect(page.getByTestId('turn-failure-details').locator('pre')).toContainText(
        'prompt is too long',
      );
      const box = await page.getByTestId('turn-failure').boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    });

    // A turn's failure is its last outcome: below everything the turn drew.
    const below = async (page: import('@playwright/test').Page, above: string[]) => {
      const failure = (await page.getByTestId('turn-failure').boundingBox())!;
      for (const text of above) {
        const drawn = (await page.getByText(text).first().boundingBox())!;
        expect(drawn.y + drawn.height).toBeLessThanOrEqual(failure.y);
      }
    };

    test('a turn that stopped without a result is one plain line with no Details', async ({
      page,
    }) => {
      await open(page, 'chat_turn_stopped');
      await expect(page.getByTestId('turn-failure-head')).toHaveText('Claude stopped mid-reply');
      await expect(page.getByTestId('turn-failure')).toContainText(
        'The reply above may be incomplete.',
      );
      await expect(page.getByTestId('turn-failure-details')).toHaveCount(0);
      await expect(page.getByTestId('turn-failure-continue')).toBeVisible();
      await below(page, [
        'tidy the changelog',
        'the check is part of hands-free mode',
        'CHANGELOG.md',
      ]);
    });

    test('a host that states no provider shows its message under Details', async ({ page }) => {
      await open(page, 'chat_old_host_failure');
      await expect(page.getByTestId('turn-failure-head')).toHaveText('The turn failed');
      await page.getByTestId('turn-failure-details').locator('summary').click();
      await expect(page.getByTestId('turn-failure-details').locator('pre')).toContainText(
        'ended mid-turn',
      );
    });

    test('an earlier attempt keeps its failure as a quiet line on the pager', async ({ page }) => {
      await open(page, 'chat_failure_attempt');
      await expect(page.getByTestId('turn-failure')).toHaveCount(0);
      await page.getByTestId('attempt-prev').click();
      await expect(page.getByTestId('turn-failure-head')).toHaveText('Claude returned an error');
      await expect(page.getByTestId('turn-failure-retry')).toHaveCount(0);
      await below(page, ['Starting the migration']);
      await page.getByTestId('attempt-next').click();
      await expect(page.getByTestId('turn-failure')).toHaveCount(0);
    });
  });
}
