import { test, expect, type Page } from '@playwright/test';
import { shownByGroup } from './support/layout';
import { reportHost, stubSettingsApi, wsSent } from './settingsHarness.js';

// The setup steps after the desktop app's first run (spec/05 § Desktop first
// run): connect an AI, permission mode, default model, keep running (this
// computer only) and the phone. Every choice goes through the same shared
// settings and accounts Settings uses.

const CATALOGUE = {
  models: [
    { id: 'claude-opus-5', label: 'Opus 5' },
    { id: 'claude-sonnet-5', label: 'Sonnet 5' },
  ],
  fetchedAt: '2026-01-01T00:00:00.000Z',
};
const SHOTS = process.env['PATCH_WELCOME_SHOTS'];

/** Setup ends on a new chat, ready to type into: the layout shows it and the window leaves /welcome. */
async function expectFinishedOnNewChat(page: Page): Promise<void> {
  await expect(page.getByTestId('harness-root')).toBeAttached();
  expect(await shownByGroup(page)).toEqual(['newChat']);
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** A desktop shell that runs Patch on this computer: the keep-running bridge. */
async function localShell(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state = {
      openAtLogin: true,
      keepAwake: true,
      holdingAwake: true,
      canOpenAtLogin: true,
      chosen: false,
    };
    const calls: unknown[] = [];
    (window as unknown as { __keepCalls: unknown[] }).__keepCalls = calls;
    (window as unknown as { patch: unknown }).patch = {
      overlayTitleBar: false,
      keepRunning: {
        get: async () => ({ ...state }),
        set: async (p: Partial<typeof state>) => {
          calls.push(p);
          Object.assign(state, p);
          return { ...state };
        },
      },
    };
  });
}

/** This computer's first step is where agents run; these tests start at the one after it. */
async function skipMachines(page: Page): Promise<void> {
  await expect(page.getByTestId('machines-step')).toBeVisible();
  await page.getByTestId('welcome-next').click();
}

async function stub(page: Page, opts: Parameters<typeof stubSettingsApi>[1] = {}) {
  await page.context().route('https://claude.test/**', (r) => r.fulfill({ body: 'claude.ai' }));
  await page.route('**/api/models*', (r) => r.fulfill({ json: CATALOGUE }));
  await page.route('**/api/auth/pair/start', (r) =>
    r.fulfill({
      json: { nonce: 'n1', uri: 'patch-pair://?nonce=n1&relay=wss://relay.example&ch=c&pk=k' },
    }),
  );
  return stubSettingsApi(page, opts);
}

test('this computer: every step, each choice written where Settings writes it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });
  await localShell(page);
  const server = await stub(page, {
    answer: (w, s) => {
      if (w.path === '/api/accounts/claude-code/signin')
        return { body: { signInId: 's1', url: 'https://claude.test/oauth/authorize?x=1' } };
      if (w.path === '/api/accounts/claude-code/signin/complete') {
        s.secrets.claude = [{ id: 'c1', label: 'Claude 1', connected: true }];
      }
    },
  });
  await page.goto('/app/dev-harness.html?route=/welcome?machine=local');
  await skipMachines(page);

  // 1. Connect a provider — Claude in the browser, the code pasted back.
  await expect(page.getByTestId('welcome-providers')).toBeVisible();
  await expect(page.getByTestId('welcome-next')).toBeDisabled();
  // One dot per step this computer can have: where agents run, AI,
  // permissions, model, keep running, phone. The bar is the same length before and after an AI connects.
  await expect(page.getByTestId('welcome-dots').locator('li')).toHaveCount(6);
  await expect(page.getByTestId('welcome-dots').locator('li.done')).toHaveCount(2);
  await expect(page.getByTestId('welcome-claude-plans')).toHaveCount(0);
  await expect(page.getByTestId('claude-add-api-key')).toBeVisible();
  await shot(page, '2-providers');
  const opened = page.context().waitForEvent('page');
  await page.getByTestId('claude-signin-start').click();
  // claude.ai opens in the person's own browser (a new window, in the shell).
  expect((await opened).url()).toBe('https://claude.test/oauth/authorize?x=1');
  await expect(page.getByTestId('claude-signin-code')).toBeVisible();
  await expect(page.locator('label[for="claude-signin-code"]')).toHaveText('Paste the code');
  await expect(page.getByTestId('claude-signin-explain')).toHaveCount(0);
  await shot(page, '2b-claude-code');
  await page.getByTestId('claude-signin-code').fill('the-code#state');
  await page.getByTestId('claude-signin-finish').click();
  await expect(page.getByTestId('welcome-claude-connected')).toContainText('Claude 1');
  await expect(page.getByTestId('welcome-dots').locator('li')).toHaveCount(6);
  expect(server.writes.map((w) => [w.path, w.body])).toEqual([
    ['/api/accounts/claude-code/signin', {}],
    ['/api/accounts/claude-code/signin/complete', { signInId: 's1', code: 'the-code#state' }],
  ]);
  await shot(page, '2c-providers-connected');
  await page.getByTestId('welcome-next').click();

  // 2. Permission mode, through the shared settings.
  await expect(page.getByTestId('welcome-permissions')).toBeVisible();
  await expect(page.getByTestId('welcome-dots').locator('li.done')).toHaveCount(3);
  const bypass = page.getByTestId('welcome-mode-bypassPermissions').locator('.welcome-option-hint');
  await expect(bypass).toHaveText('Can delete or overwrite anything');
  await expect(bypass).toHaveClass(/warn/);
  await shot(page, '3-permissions');
  await page.getByTestId('welcome-mode-acceptEdits').click();
  await expect.poll(() => server.patches).toContainEqual({ permissionModeDefault: 'acceptEdits' });
  await page.getByTestId('welcome-next').click();

  // 3. Default model.
  await expect(page.getByTestId('welcome-model')).toBeVisible();
  await expect(page.getByTestId('welcome-model-claude-sonnet-5')).toBeVisible();
  await shot(page, '4-model');
  // The recommended model is already selected, not the dearest; Continue saves it.
  await expect(page.getByTestId('welcome-model-claude-sonnet-5').locator('input')).toBeChecked();
  await page.getByTestId('welcome-next').click();
  await expect
    .poll(() => server.patches)
    .toContainEqual({
      defaultModel: 'claude-sonnet-5',
      jobDefaultModel: 'claude-sonnet-5',
      specialThreadModel: 'claude-sonnet-5',
    });

  // 4. Keep running — on by default; turning one off reaches the shell.
  await expect(page.getByTestId('welcome-keep-running')).toBeVisible();
  await expect(page.getByTestId('welcome-open-at-login').locator('input')).toBeChecked();
  await expect(page.getByTestId('welcome-keep-awake').locator('input')).toBeChecked();
  await shot(page, '5-keep-running');
  await page.getByTestId('welcome-keep-awake').click();
  // Nothing reaches the shell (so no login item) until Continue.
  expect(
    await page.evaluate(() => (window as unknown as { __keepCalls: unknown[] }).__keepCalls),
  ).toEqual([]);
  await page.getByTestId('welcome-next').click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __keepCalls: unknown[] }).__keepCalls))
    .toEqual([{ openAtLogin: true, keepAwake: false }]);

  // 5. The phone: first a QR that opens the app download on the phone, then,
  // on its own, the pairing QR — never both on screen to be scanned wrongly.
  await expect(page.getByTestId('welcome-phone')).toHaveAttribute('data-phase', 'app');
  await expect(page.getByTestId('welcome-apk-qr')).toHaveAttribute(
    'data-payload',
    'https://github.com/patch-hq/patch/releases/latest/download/Patch-android.apk',
  );
  await expect(page.getByTestId('welcome-qr')).toHaveCount(0);
  await expect(page.getByTestId('welcome-phone')).toContainText(
    'Scan with your phone’s camera, or',
  );
  await expect(page.getByTestId('welcome-phone')).not.toContainText('iPhone');
  await expect(page.getByTestId('welcome-apk-link')).toHaveText('Download for Android');
  await expect(page.getByTestId('welcome-apk-link')).toHaveAttribute(
    'href',
    'https://github.com/patch-hq/patch/releases/latest/download/Patch-android.apk',
  );
  await expect(page.getByTestId('welcome-skip')).toHaveText('Later');
  await expect(page.getByTestId('welcome-dots').locator('li.done')).toHaveCount(6);
  await shot(page, '6-phone');
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-phone')).toHaveAttribute('data-phase', 'pair');
  await expect(page.getByTestId('welcome-apk-qr')).toHaveCount(0);
  await expect(page.getByTestId('welcome-qr')).toHaveAttribute(
    'data-payload',
    'patch-pair://?nonce=n1&relay=wss://relay.example&ch=c&pk=k',
  );
  await expect(page.getByTestId('welcome-phone')).toContainText('Open Patch on your phone');
  await expect(page.getByTestId('welcome-phone')).toContainText('Point it at this code');
  await expect(page.getByTestId('welcome-waiting')).toHaveText('Waiting for your phone');
  await shot(page, '6c-phone-pair');
  // Back from the pairing code returns to the app download, not the step before.
  await page.getByTestId('welcome-back').click();
  await expect(page.getByTestId('welcome-phone')).toHaveAttribute('data-phase', 'app');
  await page.getByTestId('welcome-next').click();
  await page.getByTestId('welcome-skip').click();
  // Setup ends on a new chat, ready to type into — not the Manager.
  await expectFinishedOnNewChat(page);
});

test('nothing connected: skipping says once what it costs, there is no model step, and the phone can be skipped', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });
  await stub(page);
  // With no AI signed in the host refuses the catalogue.
  await page.route('**/api/models*', (r) =>
    r.fulfill({ status: 502, json: { error: 'upstream' } }),
  );
  await page.goto('/app/dev-harness.html?route=/welcome?machine=server');
  // AI, permissions, model, phone: the model step keeps its dot so the bar is a
  // fixed length, though with no AI it is skipped (checked below).
  await expect(page.getByTestId('welcome-dots').locator('li')).toHaveCount(4);
  // No plans note and no warning: Later is a real button, and one click skips.
  await expect(page.getByTestId('welcome-plans-note')).toHaveCount(0);
  await expect(page.getByTestId('welcome-skip-note')).toHaveCount(0);
  await expect(page.getByTestId('welcome-skip')).toHaveText('Later');
  await expect(page.getByTestId('welcome-next')).toBeDisabled();
  await shot(page, '2d-skipped');
  await page.getByTestId('welcome-skip').click();

  await expect(page.getByTestId('welcome-permissions')).toBeVisible();
  await expect(page.getByTestId('welcome-permissions')).not.toContainText('Claude');
  await expect(page.getByTestId('welcome-mode-auto').locator('.welcome-option-hint')).toHaveText(
    'Asks only when something looks risky',
  );
  // The mode that asks first reads as what it does, not "Default" beside a
  // preselected Auto.
  await expect(page.getByTestId('welcome-mode-default')).toContainText('Ask');
  await expect(page.getByTestId('welcome-permissions')).not.toContainText('Default');
  await page.getByTestId('welcome-next').click();

  await expect(page.getByTestId('welcome-model')).toHaveCount(0);
  await expect(page.getByTestId('welcome-phone')).toBeVisible();
  await expect(page.getByTestId('welcome-skip')).toHaveText('Later');
  await expect(page.getByTestId('welcome-apk-qr')).toHaveAttribute('width', /\d+/);
  await shot(page, '6b-phone-nothing-connected');
  await page.getByTestId('welcome-skip').click();
  await expectFinishedOnNewChat(page);
});

test('ChatGPT only: the model step offers ChatGPT models and moves every chat default off Claude', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });
  const server = await stub(page, {
    secrets: { codex: [{ id: 'o1', label: 'ChatGPT 1', connected: true }] },
  });
  // A host with only ChatGPT connected lists only ChatGPT's models; a Claude
  // entry here would still be held back, since it cannot run.
  await page.route('**/api/models*', (r) =>
    r.fulfill({
      json: {
        models: [
          { id: 'openai/gpt-5.2', label: 'GPT-5.2' },
          { id: 'openai/gpt-5.2-mini', label: 'GPT-5.2 mini' },
          { id: 'claude-opus-5', label: 'Opus 5' },
        ],
        fetchedAt: '2026-01-01T00:00:00.000Z',
      },
    }),
  );
  await page.goto('/app/dev-harness.html?route=/welcome?machine=server');
  await expect(page.getByTestId('welcome-dots').locator('li')).toHaveCount(4);
  await page.getByTestId('welcome-next').click();

  // Permissions: only what ChatGPT can run, in plain words. No Auto, and the
  // stored Auto default moves to the mode every provider runs.
  await expect(page.getByTestId('welcome-permissions')).toBeVisible();
  await expect(page.getByTestId('welcome-mode-auto')).toHaveCount(0);
  await expect(page.getByTestId('welcome-permissions')).not.toContainText('Bypass permissions');
  await expect(page.getByTestId('welcome-mode-default').locator('input')).toBeChecked();
  await expect.poll(() => server.patches).toContainEqual({ permissionModeDefault: 'default' });
  await expect(page.getByTestId('welcome-mode-default')).toContainText('Ask first');
  await shot(page, '3-permissions-chatgpt');
  await page.getByTestId('welcome-next').click();

  await expect(page.getByTestId('welcome-model')).toBeVisible();
  await expect(page.getByTestId('welcome-model-openai/gpt-5.2')).toBeVisible();
  // OpenAI's models, names only; nothing needs a click to reach.
  await expect(page.getByTestId('welcome-model-openai/gpt-5.2-mini')).toBeVisible();
  await expect(page.getByTestId('welcome-model-more')).toHaveCount(0);
  await expect(page.getByTestId('welcome-model')).not.toContainText('Recommended');
  await expect(page.getByTestId('welcome-model-claude-opus-5')).toHaveCount(0);
  // The Claude default could not run, so the recommended ChatGPT model reads as
  // chosen; picking another moves the chat default, the jobs' and the Manager's.
  await expect(page.getByTestId('welcome-model-openai/gpt-5.2').locator('input')).toBeChecked();
  await shot(page, '4-model-chatgpt');
  await page.getByTestId('welcome-model-openai/gpt-5.2-mini').click();
  await expect
    .poll(() => server.patches.at(-1))
    .toEqual({
      defaultModel: 'openai/gpt-5.2-mini',
      jobDefaultModel: 'openai/gpt-5.2-mini',
      specialThreadModel: 'openai/gpt-5.2-mini',
    });
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-phone')).toBeVisible();
});

test('with an AI connected, a model list that fails says so in words, the code one click down', async ({
  page,
}) => {
  await stub(page, { secrets: { claude: [{ id: 'c1', label: 'Claude 1', connected: true }] } });
  await page.route('**/api/models*', (r) =>
    r.fulfill({ status: 502, json: { error: 'upstream' } }),
  );
  await page.goto('/app/dev-harness.html?route=/welcome?machine=server');
  await page.getByTestId('welcome-next').click();
  await page.getByTestId('welcome-next').click();
  const problem = page.getByTestId('welcome-model-problem');
  await expect(problem).toContainText('Couldn’t load models');
  await expect(problem.locator('p')).not.toContainText('upstream');
  await problem.getByText('Details').click();
  await expect(page.getByTestId('welcome-model-problem-detail-text')).toHaveText('upstream');
});

test('model step shows no option, and Continue is disabled, until the real list loads', async ({
  page,
}) => {
  await stub(page, { secrets: { claude: [{ id: 'c1', label: 'Claude 1', connected: true }] } });
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/api/models*', async (r) => {
    await gate;
    await r.fulfill({ json: CATALOGUE });
  });
  await page.goto('/app/dev-harness.html?route=/welcome?machine=server');
  await page.getByTestId('welcome-next').click();
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-model')).toBeVisible();
  await expect(page.getByTestId('welcome-model-loading')).toBeVisible();
  await expect(page.locator('[data-testid^="welcome-model-claude"]')).toHaveCount(0);
  await expect(page.getByTestId('welcome-next')).toBeDisabled();
  release();
  await expect(page.getByTestId('welcome-model-claude-sonnet-5')).toBeVisible();
  await expect(page.getByTestId('welcome-model-loading')).toHaveCount(0);
  await expect(page.getByTestId('welcome-next')).toBeEnabled();
});

test('a computer that joined an existing Patch has Keep Patch running, but no where-agents-run step', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });
  await localShell(page);
  await stub(page);
  await page.goto('/app/dev-harness.html?route=/welcome?machine=joined');
  await expect(page.getByTestId('machines-step')).toHaveCount(0);
  await expect(page.getByTestId('welcome-providers')).toBeVisible();
  // AI, permissions, keep running, phone (no model step with nothing connected).
  await expect(page.getByTestId('welcome-dots').locator('li')).toHaveCount(5);
  await page.getByTestId('welcome-skip').click();
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-keep-running')).toBeVisible();
  await expect(page.getByTestId('welcome-open-at-login').locator('input')).toBeChecked();
});

test('own server: no keep-running step, and the AI step can be skipped', async ({ page }) => {
  await stub(page, { secrets: { claude: [{ id: 'c1', label: 'Claude 1', connected: true }] } });
  await page.goto('/app/dev-harness.html?route=/welcome?machine=server');
  await expect(page.getByTestId('welcome-dots').locator('li')).toHaveCount(4);
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-permissions')).toBeVisible();
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-model')).toBeVisible();
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-phone')).toBeVisible();
  await expect(page.getByTestId('welcome-keep-running')).toHaveCount(0);
  await page.getByTestId('welcome-skip').click();
  await expectFinishedOnNewChat(page);
});

test('ChatGPT sign-in from the welcome step shows the server’s device code', async ({ page }) => {
  await stub(page);
  await page.route('**/api/accounts/codex/signin', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        signInId: 's1',
        userCode: 'ABCD-1234',
        url: 'https://auth.openai.com/codex/device',
        intervalSeconds: 60,
        expiresAt: Date.now() + 900_000,
      }),
    }),
  );
  await page.goto('/app/dev-harness.html?route=/welcome?machine=server');
  await page.getByTestId('chatgpt-signin').click();
  await expect(page.getByTestId('chatgpt-login-pending')).toContainText('ABCD-1234');
  expect((await wsSent(page)).filter((e) => e['type'] === 'host.backend_add_account')).toEqual([]);
});

test('a host installing Claude Code says so, and a failed install shows why', async ({ page }) => {
  await localShell(page);
  await stub(page);
  await page.goto('/app/dev-harness.html?route=/welcome?machine=local');
  await skipMachines(page);
  const claude = { id: 'claude-code', label: 'Claude Code', version: null };
  await reportHost(page, { backends: [{ ...claude, state: 'installing' }] });
  await expect(page.getByTestId('welcome-claude-installing')).toBeVisible();
  // The card reads the bell's task: one source for both.
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __appTasks: { getState: () => { tasks: { id: string }[] } } }
        ).__appTasks
          .getState()
          .tasks.map((t) => t.id.split(':')[0]),
      ),
    )
    .toEqual(['backend']);
  await reportHost(page, {
    backends: [{ ...claude, state: 'failed', error: 'Installing Claude Code failed (6): curl' }],
  });
  await expect(page.getByTestId('welcome-claude-install-failed')).toContainText('curl');
  await expect(page.getByTestId('welcome-claude-installed')).toHaveCount(0);
});

test('a host installing Codex says so in the ChatGPT card, and a failure can be retried', async ({
  page,
}) => {
  await localShell(page);
  await stub(page);
  await page.goto('/app/dev-harness.html?route=/welcome?machine=local');
  await skipMachines(page);
  const codex = { id: 'codex', label: 'OpenAI Codex', version: null };
  await reportHost(page, { backends: [{ ...codex, state: 'installing' }] });
  await expect(
    page.getByTestId('welcome-chatgpt').getByTestId('welcome-codex-installing'),
  ).toBeVisible();
  await reportHost(page, {
    backends: [{ ...codex, state: 'failed', error: 'Installing Codex failed: offline' }],
  });
  await expect(page.getByTestId('welcome-codex-install-failed')).toContainText('offline');
  await page.getByTestId('welcome-codex-install-retry').click();
  expect((await wsSent(page)).filter((e) => e['type'] === 'host.backend_install')).toEqual([
    expect.objectContaining({ backendId: 'codex' }),
  ]);
});

test('a finished Claude Code install says so briefly instead of vanishing', async ({ page }) => {
  await localShell(page);
  await stub(page);
  await page.goto('/app/dev-harness.html?route=/welcome?machine=local');
  await skipMachines(page);
  const claude = { id: 'claude-code', label: 'Claude Code', version: null };
  await reportHost(page, { backends: [{ ...claude, state: 'installing' }] });
  await expect(page.getByTestId('welcome-claude-installing')).toBeVisible();
  await reportHost(page, { backends: [{ ...claude, state: 'present', version: '2.1.0' }] });
  await expect(page.getByTestId('welcome-claude-installing')).toHaveCount(0);
  await expect(page.getByTestId('welcome-claude-installed')).toHaveText('Claude Code installed');
  await shot(page, '2e-claude-code-installed');
  await expect(page.getByTestId('welcome-claude-installed')).toHaveCount(0, { timeout: 15_000 });
});

test('a refused Claude code says why and can be tried again', async ({ page }) => {
  await stub(page, {
    answer: (w) => {
      if (w.path === '/api/accounts/claude-code/signin')
        return { body: { signInId: 's1', url: 'https://claude.test/x' } };
      if (w.path === '/api/accounts/claude-code/signin/complete')
        return {
          status: 400,
          body: { error: 'credential_rejected', message: 'Claude refused the code (HTTP 400)' },
        };
    },
  });
  await page.goto('/app/dev-harness.html?route=/welcome?machine=server');
  await page.getByTestId('claude-signin-start').click();
  await page.getByTestId('claude-signin-code').fill('bad');
  await page.getByTestId('claude-signin-finish').click();
  await expect(page.getByTestId('claude-signin-error')).toContainText('refused the code');
  await expect(page.getByTestId('claude-signin-code')).toBeEnabled();
});

test('at phone width the card fills the screen and nothing overflows', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await stub(page, { secrets: { claude: [{ id: 'c1', label: 'Claude 1', connected: true }] } });
  await page.goto('/app/dev-harness.html?route=/welcome?machine=server');
  for (const id of ['welcome-providers', 'welcome-permissions', 'welcome-model', 'welcome-phone']) {
    await expect(page.getByTestId(id)).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    await shot(page, `phone-width-${id}`);
    if (id !== 'welcome-phone') await page.getByTestId('welcome-next').click();
  }
  await page.getByTestId('welcome-next').click();
  await expect(page.getByTestId('welcome-qr')).toBeVisible();
  await shot(page, 'phone-width-pair');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
});
