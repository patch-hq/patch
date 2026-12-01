import { test, expect, type Page } from '@playwright/test';
import { addSecondHost, stubSettingsApi } from './settingsHarness.js';

// "Where should agents run?" and Add a computer or server (spec/05 § Desktop
// first run): this device marked Always, the one command with Copy, and the
// stages the other machine reports as it installs.

const SHOTS = process.env['PATCH_WELCOME_SHOTS'];
const COMMAND =
  "curl -fsSL https://github.com/patch-hq/patch/releases/download/dev-1.2.3/install-host.sh | sh -s -- --join 'patch-pair://?nonce=N&relay=wss%3A%2F%2Frelay.example&ch=c&pk=k&rel=dev-1.2.3'";

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function localShell(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { patch: unknown }).patch = {
      overlayTitleBar: false,
      keepRunning: {
        get: async () => ({
          openAtLogin: true,
          keepAwake: true,
          holdingAwake: true,
          canOpenAtLogin: true,
          chosen: false,
        }),
        set: async () => ({}),
      },
    };
  });
}

/** The server's side of the command: what it mints, and what the machine has reported. */
async function stubJoin(
  page: Page,
): Promise<{ report: (status: Record<string, unknown>) => void }> {
  let status: Record<string, unknown> = { stage: 'waiting', expiresAt: Date.now() + 900_000 };
  await page.route('**/api/auth/daemon/join/start', (r) =>
    r.fulfill({
      json: { code: 'N', expiresAt: Date.now() + 900_000, via: 'relay', command: COMMAND },
    }),
  );
  await page.route('**/api/auth/daemon/join/status*', (r) => r.fulfill({ json: status }));
  return {
    report: (s) => {
      status = { expiresAt: Date.now() + 900_000, ...s };
    },
  };
}

async function open(page: Page): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await stubSettingsApi(page);
  await page.route('**/api/auth/pair/start', (r) =>
    r.fulfill({ json: { nonce: 'n1', uri: 'patch-pair://?nonce=n1&relay=wss://r&ch=c&pk=k' } }),
  );
  await page.goto('/app/dev-harness.html?route=/welcome?machine=local');
}

test('this device is listed as Always, adding is optional, and Continue moves on', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });
  await localShell(page);
  await open(page);
  await expect(page.getByRole('heading', { name: 'Where should agents run?' })).toBeVisible();
  await expect(page.getByTestId('machine-this')).toContainText('Always');
  await expect(page.getByTestId('machine-this')).toContainText('This device');
  await expect(page.getByTestId('machines-add')).toContainText('Add a computer or server');
  await expect(page.getByTestId('machines-add')).toContainText('Optional');
  await shot(page, 'machines-1-list');
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-providers')).toBeVisible();
});

test('adding shows one command, Copy answers, then the stages as the machine reports them', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });
  await localShell(page);
  const join = await stubJoin(page);
  await open(page);
  await page.getByTestId('machines-add').click();

  await expect(page.getByRole('heading', { name: 'Add a computer or server' })).toBeVisible();
  await expect(page.getByTestId('add-machine-command')).toHaveText(COMMAND);
  await expect(page.getByTestId('add-machine-waiting')).toContainText('Waiting for it to connect');
  await page.getByTestId('add-machine-copy').click();
  await expect(page.getByTestId('add-machine-copy')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(COMMAND);
  await shot(page, 'machines-2-add');

  join.report({ stage: 'download', name: 'patch-box', bytes: 48_234_496, total: 48_234_496 });
  const stages = page.getByTestId('add-machine-stages');
  await expect(stages.locator('[data-stage=connected]')).toHaveAttribute('data-state', 'done');
  await expect(stages.locator('[data-stage=download]')).toHaveAttribute('data-state', 'active');
  await expect(stages.locator('[data-stage=download]')).toContainText('46 MB');
  await expect(stages.locator('[data-stage=start]')).toHaveAttribute('data-state', 'todo');
  await shot(page, 'machines-3-installing');

  // The same report is a row in the bell, with the live MB.
  const tasks = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          __appTasks: {
            getState: () => { tasks: { id: string; label: string; figure: string }[] };
          };
        }
      ).__appTasks
        .getState()
        .tasks.map((t) => ({ id: t.id, label: t.label, figure: t.figure })),
    );
  await expect
    .poll(tasks)
    .toEqual([{ id: 'join:N', label: 'Adding patch-box', figure: '46 of 46 MB' }]);

  // Continue in the background: back on the list, still watching.
  await page.getByTestId('add-machine-later').click();
  await expect(page.getByTestId('machine-installing')).toContainText('patch-box');
  await expect(page.getByTestId('machine-installing')).toContainText('Download Patch');

  // It finishes: the machine is on the list, Connected.
  join.report({ stage: 'done', name: 'patch-box', hostId: 'd2' });
  await addSecondHost(page, { hostName: 'patch-box' });
  await expect(page.getByTestId('machine-installing')).toHaveCount(0);
  await expect.poll(tasks).toEqual([]);
  await expect(page.getByTestId('machine-added')).toContainText('patch-box');
  await expect(page.getByTestId('machine-added')).toContainText('Connected');
  await shot(page, 'machines-4-done');
});

test('a failed install says why in the installer’s words', async ({ page }) => {
  await localShell(page);
  const join = await stubJoin(page);
  await open(page);
  await page.getByTestId('machines-add').click();
  join.report({ stage: 'failed', message: 'no space left on device' });
  await expect(page.getByTestId('add-machine-failed')).toContainText('no space left on device');
});

test('an expired command offers a new one', async ({ page }) => {
  await localShell(page);
  const join = await stubJoin(page);
  await open(page);
  await page.getByTestId('machines-add').click();
  join.report({ stage: 'expired' });
  await expect(page.getByText('This command has expired.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Get a new one' })).toBeVisible();
});

test('a server nobody can reach says so in words', async ({ page }) => {
  await localShell(page);
  await page.route('**/api/auth/daemon/join/start', (r) =>
    r.fulfill({ status: 409, json: { error: 'no_address', message: 'x' } }),
  );
  await open(page);
  await page.getByTestId('machines-add').click();
  await expect(page.getByTestId('add-machine-error')).toContainText('cannot reach it');
});

test('at phone width the command stays inside the card', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await localShell(page);
  await stubJoin(page);
  await open(page);
  await page.getByTestId('machines-add').click();
  await expect(page.getByTestId('add-machine-command')).toBeVisible();
  const card = await page.locator('.welcome-card').boundingBox();
  const box = await page.locator('.machine-copy').boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(card!.x + card!.width);
  await shot(page, 'machines-5-phone');
});

test('not on the own-server path', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('machines-step')).toHaveCount(0);
});
