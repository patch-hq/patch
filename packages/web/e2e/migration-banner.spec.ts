import { test, expect } from '@playwright/test';

// A server migrating its records on first boot answers /api/healthz with its progress. The app shows that as
// one line in place of "Reconnecting…", and asks again at the server's pace.

const HARNESS = '/app/dev-harness.html?chat=thread_manager';

const migrating = (chatsDone: number): string =>
  JSON.stringify({
    ok: true,
    migrating: {
      phase: 'importing',
      chatsDone,
      chatsTotal: 18691,
      bytesDone: 0,
      bytesTotal: 0,
      tick: chatsDone,
    },
  });

test('a migrating server shows its progress, not the reconnecting banner', async ({ page }) => {
  let asked = 0;
  await page.route('**/api/healthz', async (route) => {
    asked += 1;
    if (asked > 2) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'retry-after': '1' },
      body: migrating(asked === 1 ? 4210 : 5000),
    });
  });
  await page.goto(HARNESS);
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await page.evaluate(() => {
    (
      window as unknown as { __presenceStore: { setState: (s: unknown) => void } }
    ).__presenceStore.setState({
      everConnected: true,
      failedAttempts: 1,
      connection: 'reconnecting',
    });
  });
  const banner = page.getByTestId('migration-banner');
  await expect(banner).toHaveText('Updating records · 4,210 of 18,691 chats');
  await expect(page.getByTestId('offline-banner')).toHaveCount(0);
  await expect(banner).toHaveText('Updating records · 5,000 of 18,691 chats');
  // Once the server stops saying it is migrating, the usual state is back.
  await expect(page.getByTestId('offline-banner')).toBeVisible();
  await expect(banner).toHaveCount(0);
});
