import { test, expect, type Page } from '@playwright/test';
import { settingsUrl, stubSettingsApi, wsSent } from './settingsHarness';

// spec/14 § Needs-update banner: a host the server cannot work with says so on every screen,
// in one message with one button, and nothing is shown while every host is compatible.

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

test('a host that is too old says so, and Update now updates that host', async ({ page }) => {
  await verdict(page, TOO_OLD);
  await expect(page.getByTestId('needs-update-d1')).toHaveText(
    /The server has upgraded\. dev-host is on 1\.1\.3200 and needs 1\.1\.3350 or newer\./,
  );
  await page.getByTestId('needs-update-d1-button').click();
  expect(await wsSent(page)).toContainEqual({ type: 'host.update', hostId: 'd1' });
  await verdict(page, { state: 'compatible' });
  await expect(page.getByTestId('needs-update-banner')).toHaveCount(0);
});

test('a host ahead of the server says the server must update, and Update now updates it', async ({
  page,
}) => {
  let updated = 0;
  await page.route('**/api/update-all', (r) => {
    updated += 1;
    return r.fulfill({ json: { ok: true } });
  });
  await verdict(page, TOO_NEW);
  await expect(page.getByTestId('needs-update-d1')).toHaveText(
    /dev-host is ahead of the server\. The server is on 1\.1\.3200 and needs 1\.1\.3350 or newer\./,
  );
  await page.getByTestId('needs-update-d1-button').click();
  await expect.poll(() => updated).toBe(1);
});

test('a host stuck on a rejected build says why, and Try again updates that host', async ({
  page,
}) => {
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
  await expect(page.getByTestId('needs-update-d1')).toHaveText(
    /dev-host can’t update to 1\.1\.3500.*exit 1.*Try again/,
  );
  await page.getByTestId('needs-update-d1-button').click();
  expect(await wsSent(page)).toContainEqual({ type: 'host.update', hostId: 'd1' });
});
