import { mkdirSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { CheckServer } from './support/checkServer.js';
import { SETTINGS_PAYLOAD, settingsUrl, stubSettingsApi } from './settingsHarness.js';

// The device check (spec/10 § Device check) in a real browser, with Chromium's virtual authenticator as the passkey.
// The proofs the page makes are judged by the server's own verification (support/checkServer.ts).

const SHOTS = process.env['PATCH_PW_SHOTS'];
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
}

const CHAT = 'chat_replay_dupe';
const CARD = {
  actionId: 'job.create-hidden',
  area: 'jobs',
  title: 'Create a job whose chats are hidden',
  details: [
    { label: 'Job', value: 'Nightly PR sweep', kind: 'text' },
    { label: 'Runs', value: 'Every day at 02:00', kind: 'text' },
    { label: 'Folder', value: '~/projects/patch', kind: 'path' },
  ],
  canAlways: true,
};

async function authenticator(
  context: BrowserContext,
  page: Page,
): Promise<(verified: boolean) => Promise<void>> {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return (isUserVerified) =>
    cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified }).then(() => undefined);
}

async function open(page: Page, origin = ''): Promise<void> {
  await page.goto(`${origin}/app/dev-harness.html?chat=${CHAT}`);
  await page.evaluate(() => {
    (
      window as never as { __presenceStore: { getState(): { setServerProtocol(n: number): void } } }
    ).__presenceStore
      .getState()
      .setServerProtocol(34);
  });
}

async function ask(page: Page, requestId = 'approval-1'): Promise<void> {
  await page.evaluate(
    ([chatId, sensitive, id]) => {
      const store = (
        window as never as { __store: { getState(): { applyEvent(e: unknown): void } } }
      ).__store.getState();
      store.applyEvent({
        type: 'chat.message',
        chatId,
        role: 'user',
        content: 'run the PR sweep every night',
        seq: 0,
      });
      store.applyEvent({
        type: 'chat.permission_request',
        chatId,
        requestId: id,
        request: { tool: 'x', args: {}, sensitive },
        seq: 1,
      });
    },
    [CHAT, CARD, requestId] as const,
  );
  // The dock arrives folded here; a press counts once the card has been shown a moment.
  const card = page.getByTestId('request-card');
  if (!(await card.isVisible())) await page.getByTestId('decision-fold').click();
  await expect(card.first()).toBeVisible();
  // Several wait in one dock: the newest is the one just asked.
  if (await page.getByTestId('decision-position').isVisible()) {
    await page.getByTestId('decision-position').click();
    await page.getByTestId('decision-jump-option').last().click();
  }
  await page.waitForTimeout(650);
}

const seed = (page: Page, state: object): Promise<void> =>
  page.evaluate(
    (s) =>
      (
        window as never as { __check: { store: { setState(s: object): void } } }
      ).__check.store.setState(s),
    state,
  );

const answersSent = (page: Page): Promise<Record<string, unknown>[]> =>
  page.evaluate(() =>
    (
      window as never as {
        __outbox: { list(): { kind: string; name?: string; body: Record<string, unknown> }[] };
      }
    ).__outbox
      .list()
      .filter((e) => e.kind === 'change' && e.name === 'chat.answer')
      .map((e) => e.body),
  );

const VIEWS = { wide: { width: 1280, height: 800 }, narrow: { width: 390, height: 800 } };
test.use({
  viewport: VIEWS[(process.env['PATCH_PW_VIEW'] ?? 'wide') as keyof typeof VIEWS],
  colorScheme: process.env['PATCH_PW_SCHEME'] === 'dark' ? 'dark' : 'light',
});

let server: CheckServer;
test.beforeEach(() => {
  server = new CheckServer();
});

test('the first device sets itself up as it approves, and the proof holds', async ({
  page,
  context,
}) => {
  await authenticator(context, page);
  await server.attach(context, page, 'web-1');
  await open(page);
  await ask(page);
  await shot(page, 'card');
  await page.getByTestId('request-allow').click();
  await expect.poll(() => answersSent(page)).toHaveLength(1);
  const [answer] = await answersSent(page);
  const check = answer!['check'] as Record<string, unknown>;
  expect(check['registration']).toBeTruthy();
  expect(await server.verify('web-1', check)).toBe('ok');
  expect(server.devices.has('web-1')).toBe(true);
});

test('an enrolled device approves with an assertion that holds', async ({ page, context }) => {
  await authenticator(context, page);
  await server.attach(context, page, 'web-1');
  await open(page);
  await ask(page, 'approval-1');
  await page.getByTestId('request-allow').click();
  await expect.poll(() => answersSent(page)).toHaveLength(1);
  await server.verify('web-1', (await answersSent(page))[0]!['check'] as Record<string, unknown>);
  await ask(page, 'approval-2');
  await page.getByTestId('request-allow').click();
  await expect.poll(() => answersSent(page)).toHaveLength(2);
  const check = (await answersSent(page))[1]!['check'] as Record<string, unknown>;
  expect(check['assertion']).toBeTruthy();
  expect(await server.verify('web-1', check)).toBe('ok');
});

test('a cancelled check leaves the card waiting, and the next press asks again', async ({
  page,
  context,
}) => {
  const verified = await authenticator(context, page);
  await server.attach(context, page, 'web-1');
  await open(page);
  await ask(page);
  await verified(false);
  await page.getByTestId('request-allow').click();
  await expect(page.getByTestId('request-note')).toHaveText(
    'Not approved: the check was cancelled',
  );
  await shot(page, 'cancelled');
  expect(await answersSent(page)).toEqual([]);
  await expect(page.getByTestId('request-allow')).toBeEnabled();
  await verified(true);
  await page.getByTestId('request-allow').click();
  await expect.poll(() => answersSent(page)).toHaveLength(1);
});

test('Deny needs no check', async ({ page, context }) => {
  await authenticator(context, page);
  await server.attach(context, page, 'web-1');
  const calls: string[] = [];
  page.on('request', (r) => r.url().includes('/api/check/') && calls.push(r.url()));
  await open(page);
  await ask(page);
  await page.getByTestId('request-deny').click();
  await expect.poll(() => answersSent(page)).toHaveLength(1);
  expect((await answersSent(page))[0]).not.toHaveProperty('check');
  expect(calls).toEqual([]);
});

test('a second browser asks, is allowed from the first, and then approves', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pa = await a.newPage();
  const pb = await b.newPage();
  await authenticator(a, pa);
  await authenticator(b, pb);
  await server.attach(a, pa, 'web-1');
  await server.attach(b, pb, 'web-2');
  await open(pa);
  await open(pb);
  await ask(pa);
  await pa.getByTestId('request-allow').click();
  await expect.poll(() => answersSent(pa)).toHaveLength(1);
  await server.verify('web-1', (await answersSent(pa))[0]!['check'] as Record<string, unknown>);

  await ask(pb);
  await pb.getByTestId('request-allow').click();
  await expect(pb.getByTestId('check-waiting')).toBeVisible();
  await expect(pb.getByTestId('check-waiting')).toContainText(
    'Confirm this browser on another device',
  );
  await shot(pb, 'waiting');
  await expect(pa.getByTestId('check-allow-title')).toBeVisible();
  await shot(pa, 'allow');
  await pa.getByTestId('check-allow').click();
  await expect(pa.getByTestId('check-allow-prompt')).toHaveCount(0);
  await expect(pb.getByTestId('check-waiting')).toHaveCount(0);
  await expect(pb.getByTestId('request-note')).toHaveText('Allowed. Approve again.');
  expect(server.devices.has('web-2')).toBe(true);

  await pb.getByTestId('request-allow').click();
  await expect.poll(() => answersSent(pb)).toHaveLength(1);
  expect(
    await server.verify('web-2', (await answersSent(pb))[0]!['check'] as Record<string, unknown>),
  ).toBe('ok');
  await a.close();
  await b.close();
});

test('cancelling the wait withdraws the ask, so the other browser’s dialog closes', async ({
  browser,
}) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pa = await a.newPage();
  const pb = await b.newPage();
  await authenticator(a, pa);
  await authenticator(b, pb);
  await server.attach(a, pa, 'web-1');
  await server.attach(b, pb, 'web-2');
  await open(pa);
  await open(pb);
  await ask(pa);
  await pa.getByTestId('request-allow').click();
  await expect.poll(() => answersSent(pa)).toHaveLength(1);
  await server.verify('web-1', (await answersSent(pa))[0]!['check'] as Record<string, unknown>);
  await ask(pb);
  await pb.getByTestId('request-allow').click();
  await expect(pa.getByTestId('check-allow-prompt')).toBeVisible();
  await pb.getByTestId('check-waiting-cancel').click();
  await expect(pb.getByTestId('check-waiting')).toHaveCount(0);
  await expect(pa.getByTestId('check-allow-prompt')).toHaveCount(0);
  expect(server.devices.has('web-2')).toBe(false);
  await a.close();
  await b.close();
});

test('an address that is an IP cannot check: it says so and only Deny works', async ({
  page,
  context,
}) => {
  await authenticator(context, page);
  await server.attach(context, page, 'web-1');
  const port = process.env['PATCH_PW_PORT'] ?? 5173;
  await context.route(`http://127.0.0.1:${port}/**`, async (route) =>
    route.fulfill({
      response: await route.fetch({ url: route.request().url().replace('127.0.0.1', 'localhost') }),
    }),
  );
  await open(page, `http://127.0.0.1:${port}`);
  await ask(page);
  await seed(page, {
    server: {
      protocol: 34,
      required: true,
      setUp: false,
      broken: false,
      enrolled: false,
      devices: [],
      requests: [],
    },
  });
  await expect(page.getByTestId('request-note')).toHaveText(
    "This browser can't check it's you. Approve on another device.",
  );
  await shot(page, 'cannot-check');
  await expect(page.getByTestId('request-allow')).toBeDisabled();
  await expect(page.getByTestId('request-deny')).toBeVisible();
  await page.getByTestId('request-deny').click();
  await expect.poll(() => answersSent(page)).toHaveLength(1);
});

test('with no device left to allow this one, the card gives the command that starts again', async ({
  page,
  context,
}) => {
  await authenticator(context, page);
  await server.attach(context, page, 'web-1');
  server.setUp = true;
  await open(page);
  await ask(page);
  await page.getByTestId('request-allow').click();
  await expect(page.getByTestId('request-note')).toContainText('patch-server device-check reset');
  await shot(page, 'nobody-left');
  await expect(page.getByTestId('check-waiting')).toHaveCount(0);
  await expect(page.getByTestId('request-deny')).toBeVisible();
});

test('Linked devices says how each one approves', async ({ page }) => {
  const device = (surfaceId: string, surfaceKind: string, label: string, isCurrent = false) => ({
    surfaceId,
    surfaceKind,
    label,
    status: 'online',
    isCurrent,
  });
  await stubSettingsApi(page, {
    payload: {
      ...SETTINGS_PAYLOAD,
      devices: [
        device('d1', 'desktop', 'Patch on MacBook', true),
        device('d2', 'mobile', 'Pixel'),
        device('d3', 'desktop', 'Patch on Linux desktop'),
        device('d4', 'web', 'Firefox on Linux'),
      ],
    },
  });
  await page.goto(settingsUrl('devices'));
  await expect(page.getByTestId('device-d4')).toBeVisible();
  const listed = (surfaceId: string, kind: string) => ({
    surfaceId,
    kind,
    label: surfaceId,
    addedAt: 1,
  });
  await seed(page, {
    server: {
      protocol: 34,
      required: true,
      setUp: true,
      broken: false,
      enrolled: true,
      devices: [listed('d1', 'p256'), listed('d2', 'p256'), listed('d3', 'ed25519')],
      requests: [],
    },
  });
  await expect(page.getByTestId('device-d1')).toContainText('This device · Approves with Touch ID');
  await expect(page.getByTestId('device-d2')).toContainText('Android · Approves with fingerprint');
  await expect(page.getByTestId('device-d3')).toContainText('Desktop · Approves with password');
  await expect(page.getByTestId('device-d4')).toContainText("Web · Can't approve");
  await shot(page, 'devices');
});
