import { test, expect } from '@playwright/test';
import { startRealStack, type RealStack } from './support/realStack.js';

// spec/12: with the link down a message is held on the device and shown as such,
// nothing toasts, and it goes out once the link is back.

let stack: RealStack;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  stack = await startRealStack();
});

test.afterAll(async () => {
  await stack?.close();
});

test('a message sent offline is held and says so, with no toast', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_md&ws=fake');
  await expect(page.getByTestId('composer-input')).toBeEnabled();
  await expect(page.getByTestId('offline-line')).toHaveCount(0);

  await page.evaluate(() => {
    const p = (
      window as unknown as {
        __presenceStore: {
          getState: () => {
            setConnection: (s: string, flags?: { dialFailed?: boolean }) => void;
          };
        };
      }
    ).__presenceStore.getState();
    p.setConnection('reconnecting', { dialFailed: true });
  });
  await expect(page.getByTestId('offline-line')).toContainText('Can’t reach Patch');

  await page.getByTestId('composer-input').fill('sent while offline');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('delivery-pending')).toHaveText(
    /^Sends when you’re back online\s*Retry$/,
  );
  await expect(page.getByTestId('offline-line')).toContainText('1 waiting to send');
  // The link is said once, in the status line: never in the box.
  await expect(page.getByTestId('composer-input')).toHaveAttribute('placeholder', 'Type a message');
  await expect(page.getByTestId('toast')).toHaveCount(0);
});

test('Settings → Connection says there is nothing to diagnose while offline', async ({
  browser,
}) => {
  const jwt = await stack.credential('offline-connection');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((token) => {
    if (location.protocol === 'http:') window.localStorage.setItem('patch.credential.v1', token);
  }, jwt);
  const page = await ctx.newPage();
  await page.goto(`${stack.appUrl}/app/settings/server`);
  await expect(page.getByTestId('reach-server')).toBeVisible();
  await ctx.setOffline(true);
  await expect(page.getByTestId('reach-offline')).toBeVisible();
  await ctx.close();
});
