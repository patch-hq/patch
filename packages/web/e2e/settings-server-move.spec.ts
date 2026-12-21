import { test, expect, type Page } from '@playwright/test';
import { addSecondHost, settingsUrl, stubSettingsApi } from './settingsHarness.js';

// spec/14 § Server: Move server, end to end against a stubbed API. The server's record
// reaches the page the way `server.move.progress` does, through the move store.

const GB = 1024 ** 3;
const STEPS = ['install', 'stop', 'copy', 'start', 'reconnect'] as const;

function record(at: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    moveId: 'm1',
    state: 'running',
    targetHostId: 'd2',
    targetName: 'mac',
    steps: STEPS.map((step, i) => ({
      step,
      status: i < at ? 'done' : i === at ? 'active' : 'pending',
    })),
    cancellable: true,
    startedAt: 1,
    updatedAt: 2,
    ...over,
  };
}

const preflight = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  eligible: true,
  dataBytes: 1.2 * GB,
  dataFiles: 300,
  largeCopyBytes: 2 * GB,
  targets: [
    { hostId: 'd1', name: 'Mac mini', online: true, eligible: true, current: true },
    { hostId: 'd2', name: 'mac', online: true, eligible: true },
    {
      hostId: 'd3',
      name: 'old-pc',
      online: true,
      eligible: false,
      reason: 'This host needs updating before it can take the server.',
    },
  ],
  ...over,
});

async function push(page: Page, move: Record<string, unknown> | null): Promise<void> {
  await page.evaluate(
    (m) =>
      (
        window as unknown as { __serverMoveStore: { getState(): { set(m: unknown): void } } }
      ).__serverMoveStore
        .getState()
        .set(m),
    move,
  );
}

test.describe('Settings → Server → Move', () => {
  let started: unknown = null;
  let confirmed = false;
  let cancelled = false;

  test.beforeEach(async ({ page }) => {
    started = null;
    confirmed = false;
    cancelled = false;
    await stubSettingsApi(page);
    const json = (body: unknown, status = 200) => ({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
    await page.route('**/api/server-move/preflight', (r) => r.fulfill(json(preflight())));
    await page.route('**/api/server-move/cancel', (r) => {
      cancelled = true;
      return r.fulfill(json({ move: null }));
    });
    await page.route('**/api/server-move/confirm', (r) => {
      confirmed = true;
      return r.fulfill(json({ ok: true }));
    });
    await page.route('**/api/server-move', (r) => {
      started = r.request().postDataJSON();
      return r.fulfill(json({ move: record(0) }));
    });
    await page.route('**/api/auth/daemon/join/start', (r) =>
      r.fulfill(json({ code: 'c1', command: 'curl -fsSL https://example.test/install.sh | sh' })),
    );
    await page.goto(settingsUrl('server'));
    await addSecondHost(page);
  });

  test('chooses a host, moves, follows the steps and finishes', async ({ page }) => {
    await page.getByTestId('server-move-open').click();
    await expect(page.getByTestId('move-target-d1')).toContainText('Current server');
    await expect(page.getByTestId('move-target-d3')).toContainText('needs updating');
    await expect(page.getByTestId('move-start')).toBeDisabled();
    await page.getByLabel(/^mac/).check();
    await page.getByTestId('move-start').click();
    await expect.poll(() => started).toEqual({ targetHostId: 'd2' });

    await push(page, record(0));
    await expect(page.getByRole('heading', { name: 'Moving to mac' })).toBeVisible();
    await expect(page.getByTestId('move-unavailable')).toBeVisible();

    await push(
      page,
      record(2, { copy: { files: 300, filesDone: 100, bytes: 1.2 * GB, bytesDone: 0.4 * GB } }),
    );
    await expect(page.getByTestId('move-step-copy')).toContainText('409.6 MB of 1.2 GB');
    await expect(page.getByTestId('move-bar')).toHaveAttribute('aria-valuenow', '33');
    await page.getByTestId('move-cancel').click();
    await expect.poll(() => cancelled).toBe(true);

    await push(
      page,
      record(5, { state: 'done', cancellable: false, hosts: { expected: 3, reconnected: 3 } }),
    );
    await expect(page.getByRole('heading', { name: 'Server moved' })).toBeVisible();
    await page.getByTestId('move-done').click();
    await expect.poll(() => confirmed).toBe(true);
    await push(page, null);
    await expect(page.getByTestId('server-machine')).toBeVisible();
  });

  test('keeps its place across a reconnect: the new server hands the record back', async ({
    page,
  }) => {
    await push(page, record(2, { copy: { files: 10, filesDone: 5, bytes: 100, bytesDone: 50 } }));
    await expect(page.getByTestId('move-step-copy')).toHaveAttribute('data-status', 'active');

    // The old server stops: the page loses its link and every call fails until the new one answers.
    await page.route('**/api/**', (r) => r.abort('connectionrefused'));
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.getByRole('heading', { name: 'Moving to mac' })).toBeVisible();
    await expect(page.getByTestId('move-step-copy')).toHaveAttribute('data-status', 'active');

    // The reconnect's greeting carries the move as the new server holds it.
    await push(page, record(4, { hosts: { expected: 2, reconnected: 1 } }));
    await expect(page.getByTestId('move-step-start')).toHaveAttribute('data-status', 'done');
    await expect(page.getByTestId('move-step-reconnect')).toContainText('1 of 2');
  });

  test('failed and cancelled say why', async ({ page }) => {
    const failed = record(2, {
      state: 'failed',
      cancellable: false,
      reason: 'The copy did not match, so the old server is still running.',
    });
    (failed.steps as { step: string; status: string }[])[2] = { step: 'copy', status: 'failed' };
    await push(page, failed);
    await expect(page.getByTestId('move-reason')).toContainText('old server is still running');
    await expect(page.getByTestId('move-step-copy')).toHaveAttribute('data-status', 'failed');
    await push(page, record(2, { state: 'cancelled', cancellable: false, reason: 'Cancelled.' }));
    await expect(page.getByRole('heading', { name: 'Move cancelled' })).toBeVisible();
    await page.getByTestId('move-done').click();
    await expect.poll(() => confirmed).toBe(true);
  });

  test('another device: command, waiting, then the new host is selected', async ({ page }) => {
    await page.getByTestId('server-move-open').click();
    await page.getByLabel(/Another device/).check();
    await expect(page.getByTestId('add-machine-command')).toContainText('install.sh');
    await expect(page.getByTestId('move-waiting')).toBeVisible();
    await expect(page.getByTestId('move-start')).toBeDisabled();

    await page.unroute('**/api/server-move/preflight');
    await page.route('**/api/server-move/preflight', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          preflight({
            targets: [
              ...(preflight().targets as unknown[]),
              { hostId: 'd9', name: 'nas', online: true, eligible: true },
            ],
          }),
        ),
      }),
    );
    await addSecondHost(page, { hostName: 'nas' }, 'd9');
    await expect(page.getByLabel(/nas/)).toBeChecked();
    await expect(page.getByTestId('move-waiting')).toHaveCount(0);
    await expect(page.getByTestId('move-start')).toBeEnabled();
  });

  test('a server reached by address says it cannot be moved', async ({ page }) => {
    await page.unroute('**/api/server-move/preflight');
    await page.route('**/api/server-move/preflight', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          preflight({
            eligible: false,
            reason:
              'This server is reached by its own address, not through a relay, so it cannot be moved yet.',
            targets: [],
          }),
        ),
      }),
    );
    await page.getByTestId('server-move-open').click();
    await expect(page.getByTestId('move-ineligible')).toContainText('own address');
    await expect(page.getByTestId('move-start')).toHaveCount(0);
  });
});
