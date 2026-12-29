import { test, expect } from '@playwright/test';

test('names the host on this computer when it stops responding, and restarts it', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const w = window as unknown as { patch?: Record<string, unknown> };
    w.patch = {
      ...(w.patch ?? {}),
      localHost: {
        status: async () => ({ installed: true, hostId: 'd1' }),
        responding: async () => false,
        onRespondingChange: () => () => {},
        restart: () => new Promise<void>(() => {}),
      },
    };
  });
  await page.goto('/app/dev-harness.html?chat=chat_md');
  const banner = page.getByTestId('host-not-responding-banner');
  await expect(banner).toContainText('dev-host not responding');
  await page.getByTestId('host-not-responding-restart').click();
  await expect(banner).toContainText('Restarting…');
});
