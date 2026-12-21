import { test, expect, type Page } from '@playwright/test';
import { settingsUrl, stubSettingsApi, wsSent } from './settingsHarness';

// spec/14 § Update notice: a failed or stuck update is said once on every screen with one
// button; a version gap shows nothing while auto-update is on.

type Verdict = Record<string, unknown>;

function verdict(page: Page, compat: Verdict, update?: Verdict): Promise<void> {
  return page.evaluate(
    ([c, u]) => {
      const w = window as unknown as {
        __presenceStore: {
          getState(): {
            hosts: Record<string, { host: Record<string, unknown> }>;
            setHostReport(r: Record<string, unknown>): void;
          };
        };
      };
      const s = w.__presenceStore.getState();
      s.setHostReport({ ...s.hosts['d1']!.host, compat: c, update: u });
    },
    [compat, update] as const,
  );
}

const TOO_OLD = {
  state: 'too_old',
  current: '1.1.3200',
  required: '1.1.3350',
  remedy: 'update_host',
};
const TOO_NEW = {
  state: 'too_new',
  current: '1.1.3200',
  required: '1.1.3350',
  remedy: 'update_server',
};

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubSettingsApi(page);
  await page.goto(settingsUrl('hosts'));
  await expect(page.getByTestId('settings-hosts')).toBeVisible();
});

test('a compatible host shows nothing', async ({ page }) => {
  await verdict(page, { state: 'compatible' });
  await expect(page.getByTestId('needs-update-banner')).toHaveCount(0);
});

test('with auto-update on, a version gap shows nothing', async ({ page }) => {
  await verdict(page, TOO_OLD);
  await expect(page.getByTestId('needs-update-banner')).toHaveCount(0);
  await verdict(page, TOO_NEW);
  await expect(page.getByTestId('needs-update-banner')).toHaveCount(0);
});

test('a stuck update says what failed, and Try again updates the host', async ({ page }) => {
  await verdict(
    page,
    { state: 'compatible' },
    {
      wanted: '1.1.3500',
      stuck: true,
      since: 1,
      outcome: { result: 'rolled-back', code: 'probation', message: 'exit 1', at: 1 },
    },
  );
  await expect(page.getByTestId('needs-update-banner')).toHaveText(
    /dev-host can’t update to 1\.1\.3500.*exit 1.*Try again/,
  );
  await page.getByTestId('needs-update-button').click();
  expect(await wsSent(page)).toContainEqual({ type: 'host.update', hostId: 'd1' });
});
