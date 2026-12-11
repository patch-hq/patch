import { test, expect, type Page } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness';

// spec/14 § Host update stuck: a host whose update is held or failing says so on
// every screen until it updates, and the host in Settings → Hosts says why, with a fix.

type Stuck = { reason: 'call' | 'install'; latestVersion?: string; error?: string; since: number };

function report(page: Page, patch: Record<string, unknown>): Promise<void> {
  return page.evaluate((p) => {
    const w = window as unknown as {
      __presenceStore: {
        getState(): {
          hosts: Record<string, { host: Record<string, unknown> }>;
          setHostReport(r: Record<string, unknown>): void;
        };
      };
    };
    const s = w.__presenceStore.getState();
    const next = { ...s.hosts['d1']!.host, ...p };
    if (p['updateStuck'] === undefined) delete next['updateStuck'];
    s.setHostReport(next);
  }, patch);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubSettingsApi(page);
  await page.goto(settingsUrl('hosts'));
  await expect(page.getByTestId('settings-hosts')).toBeVisible();
});

test('nothing is shown while the update is merely available', async ({ page }) => {
  await report(page, { updateAvailable: true, hostVersion: '1.0.1' });
  await expect(page.getByTestId('host-update-stuck-banner')).toHaveCount(0);
  await expect(page.getByTestId('host-d1-issue-update')).toHaveCount(0);
});

test('a call holding the update shows on every screen and on the open host, then clears', async ({
  page,
}) => {
  const stuck: Stuck = { reason: 'call', latestVersion: '1.0.9', since: Date.now() };
  await report(page, { updateAvailable: true, hostVersion: '1.0.1', updateStuck: stuck });
  const banner = page.getByTestId('host-stuck-d1');
  await expect(banner).toContainText(
    'dev-host: Can’t update to 1.0.9: Still on 1.0.1, held by a call that has not ended',
  );
  await page.getByTestId('host-d1-toggle').click();
  await expect(page.getByTestId('host-d1-issue-update')).toContainText('held by a call');
  await expect(page.getByTestId('host-d1-issue-update-fix')).toBeVisible();

  await report(page, { updateAvailable: false, hostVersion: '1.0.9', updateStuck: undefined });
  await expect(page.getByTestId('host-update-stuck-banner')).toHaveCount(0);
  await expect(page.getByTestId('host-d1-issue-update')).toHaveCount(0);
});

test('a failed install says what failed, and View opens that host', async ({ page }) => {
  // A second host, so opening it is a visible change.
  await page.evaluate(() => {
    const w = window as unknown as {
      __presenceStore: {
        getState(): {
          hosts: Record<string, { host: Record<string, unknown> }>;
          setHostOnline(id: string, on: boolean): void;
          setHostReport(r: Record<string, unknown>): void;
        };
      };
    };
    const s = w.__presenceStore.getState();
    s.setHostOnline('d2', true);
    s.setHostReport({
      ...s.hosts['d1']!.host,
      hostId: 'd2',
      hostName: 'zeta',
      hostVersion: '1.0.1',
      updateAvailable: true,
      updateStuck: { reason: 'install', latestVersion: '1.0.9', error: 'disk full', since: 1 },
    });
  });
  await expect(page.getByTestId('host-d2-toggle')).toHaveAttribute('aria-expanded', 'false');
  const banner = page.getByTestId('host-stuck-d2');
  await expect(banner).toContainText(
    'zeta: Can’t update to 1.0.9: Still on 1.0.1, the installer failed: disk full',
  );
  await expect(page.getByTestId('host-stuck-d1')).toHaveCount(0);
  await banner.getByRole('link', { name: 'View' }).click();
  await expect(page.getByTestId('host-d2-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('host-d2-issue-update')).toContainText('disk full');
});
