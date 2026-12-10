import { test, expect } from '@playwright/test';

// spec/12 § Surface connection state model: a cold start with the server down
// shows the banner once the first dial has failed, and it stays while further
// attempts fail. The harness mounts the banner but no socket, so each failed
// dial is reported the way the socket reports it.

const HARNESS = '/app/dev-harness.html';

test('a cold start with the server down shows the banner after one failed dial', async ({
  page,
}) => {
  await page.goto(HARNESS);
  const failDial = (): Promise<void> =>
    page.evaluate(() => {
      const w = window as unknown as {
        __presenceStore: {
          getState: () => {
            setConnection: (c: string) => void;
            noteWsClose: (i: { code: number; reason: string }) => void;
          };
        };
      };
      const s = w.__presenceStore.getState();
      s.setConnection('reconnecting');
      s.noteWsClose({ code: 1006, reason: '' });
    });

  await page.evaluate(() => {
    (
      window as unknown as {
        __presenceStore: { getState: () => { setConnection: (c: string) => void } };
      }
    ).__presenceStore
      .getState()
      .setConnection('connecting');
  });
  await expect(page.getByTestId('offline-banner')).toHaveCount(0);

  await failDial();
  await expect(page.getByTestId('offline-banner')).toContainText('Reconnecting…');
  await expect(page.getByTestId('offline-diagnose')).toBeVisible();

  await failDial();
  await failDial();
  await expect(page.getByTestId('offline-banner')).toBeVisible();
});
