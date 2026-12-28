import { test, expect } from '@playwright/test';
import { settingsUrl, stubSettingsApi, wsSent } from './settingsHarness.js';

// Real-browser e2e for Settings → Agent → Questions (spec/14 § `/settings`
// details, spec/02 § Questions are not approvals): whether an unanswered
// question on a host expires, and the window it gets.
//
// App Updates: "settings should have the configured time + whether feature
// is on to auto expire questions".
//
// Both are shared settings (spec/01 § Settings): a change is a write to the
// server, which sends it to every host, so the behaviour assertion is on the
// PATCHes the harness's fake server recorded.
const TOGGLE = 'question-expiry-toggle';
const SECONDS = 'question-expiry-seconds';

test.describe('Settings → Agent → Questions', () => {
  let server: Awaited<ReturnType<typeof stubSettingsApi>>;
  test.beforeEach(async ({ page }) => {
    server = await stubSettingsApi(page, { preferences: { questionExpirySeconds: 60 } });
    await page.goto(settingsUrl('agent'));
    await expect(page.getByTestId('question-expiry-toggle')).toBeVisible();
  });

  test('shows the shared settings: expiry on, at 60 seconds', async ({ page }) => {
    await expect(page.getByTestId(TOGGLE)).toBeChecked();
    await expect(page.getByTestId(SECONDS)).toHaveValue('60');
  });

  test('turning the feature off writes questionExpiry:false, and not the window', async ({
    page,
  }) => {
    await page.getByTestId(TOGGLE).click({ force: true });
    await expect.poll(() => server.patches).toEqual([{ questionExpiry: false }]);
    await expect(page.getByTestId(TOGGLE)).not.toBeChecked();
    expect(await wsSent(page)).toEqual([]);
  });

  test('a new window is written when the field is committed', async ({ page }) => {
    await page.getByTestId(SECONDS).fill('120');
    await page.getByTestId(SECONDS).press('Enter');
    await expect.poll(() => server.patches).toContainEqual({ questionExpirySeconds: 120 });
  });

  test('an out-of-bounds window is refused here rather than sent and rejected', async ({
    page,
  }) => {
    await page.getByTestId(SECONDS).fill('0');
    await page.getByTestId(SECONDS).press('Enter');
    await expect(page.getByTestId(`${SECONDS}-invalid`)).toContainText('from 5 to 3600');
    expect(server.patches).toEqual([]);
  });
});
