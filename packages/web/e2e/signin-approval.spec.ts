import { test, expect, type Page } from '@playwright/test';
import { SETTINGS_PAYLOAD } from './settingsHarness.js';

// spec/10 § Sign-in by approval, in a real browser. The new device: no
// credential stored, so the sign-in screen asks the (stubbed) server, waits
// for Allow, takes the code typed from the other device and signs in on the
// sixth digit. The approving device: the dialog asks, shows the code, and says
// the device signed in before closing by itself.

function b64url(o: unknown): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}
const CREDENTIAL = `${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-e2e' })}.sig`;
const SHOTS = process.env.PATCH_SIGNIN_SHOTS;

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function stubOthers(page: Page): Promise<void> {
  // Whatever the booted app asks for afterwards is not under test.
  await page.route(
    (url) => url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/auth/signin/'),
    (route) => route.fulfill({ status: 500, json: { error: 'not under test' } }),
  );
}

test('waits for Allow, takes the code and signs in on the sixth digit', async ({ page }) => {
  let state = 'pending';
  const redeemed: unknown[] = [];
  await page.route('**/api/auth/signin/request', (route) =>
    route.fulfill({ json: { id: 'r1', secret: 's1', expiresAt: Date.now() + 300_000 } }),
  );
  await page.route('**/api/auth/signin/r1/state**', (route) => route.fulfill({ json: { state } }));
  await page.route('**/api/auth/signin/r1/redeem', async (route) => {
    const body = route.request().postDataJSON() as { code: string };
    redeemed.push(body);
    if (body.code !== '123456') {
      await route.fulfill({ status: 403, json: { error: 'wrong_code' } });
      return;
    }
    await route.fulfill({ json: { credential: CREDENTIAL } });
  });
  await stubOthers(page);

  await page.goto('/app/');
  await expect(page.getByTestId('pairing-title')).toHaveText('Sign in');
  await shot(page, 'new-1-sign-in');
  await page.getByTestId('signin-ask').click();
  await expect(page.getByTestId('pairing-title')).toHaveText('Tap Allow on another device');
  await expect(page.getByTestId('signin-code-input')).toHaveCount(0);
  await shot(page, 'new-2-waiting');

  state = 'approved';
  await expect(page.getByTestId('pairing-title')).toHaveText('Enter the code', { timeout: 10_000 });
  const input = page.getByTestId('signin-code-input');
  await expect(input).toBeFocused();
  await page.keyboard.type('482');
  await shot(page, 'new-3-code');
  await page.keyboard.type('915');
  await expect(page.getByTestId('pairing-title')).toHaveText('Wrong code');
  await shot(page, 'new-4-wrong');

  // The next digit starts a new code.
  await page.keyboard.type('123456');
  await expect(page.getByTestId('pairing-screen')).toHaveCount(0);
  expect(redeemed).toEqual([
    { secret: 's1', code: '482915' },
    { secret: 's1', code: '123456' },
  ]);
  expect(await page.evaluate(() => localStorage.getItem('patch.credential.v1'))).toBe(CREDENTIAL);
});

test('signing in at an artifact’s address opens that artifact', async ({ page }) => {
  await stubOthers(page);
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/settings', (route) => route.fulfill({ json: SETTINGS_PAYLOAD }));
  await page.route('**/api/chats/c1/artifacts/a1', (route) =>
    route.fulfill({ json: { artifactId: 'a1', url: '/api/chats/c1/artifact/a1' } }),
  );
  await page.goto('/app/chats/c1/artifacts/a1');
  await page.getByTestId('signin-token').click();
  await page.getByTestId('pairing-input').fill(CREDENTIAL);
  await expect(page.getByTestId('pairing-screen')).toHaveCount(0);
  await expect(page.getByTestId('artifact-pane')).toBeVisible();
  await expect(page).toHaveURL(/\/app\/chats\/c1\/artifacts\/a1$/);
});

test('a denied request comes back with the title saying so', async ({ page }) => {
  let asks = 0;
  await page.route('**/api/auth/signin/request', (route) => {
    asks += 1;
    return route.fulfill({
      json: { id: `r${asks}`, secret: 's', expiresAt: Date.now() + 300_000 },
    });
  });
  await page.route('**/api/auth/signin/*/state**', (route) =>
    route.fulfill({ json: { state: 'denied' } }),
  );
  await stubOthers(page);
  await page.goto('/app/');
  await page.getByTestId('signin-ask').click();
  await expect(page.getByTestId('pairing-title')).toHaveText('Sign\u2011in denied', {
    timeout: 10_000,
  });
  await page.getByTestId('signin-ask').click();
  await expect.poll(() => asks).toBe(2);
});

test('cancel goes back to the first title', async ({ page }) => {
  await page.route('**/api/auth/signin/request', (route) =>
    route.fulfill({ json: { id: 'r1', secret: 's', expiresAt: Date.now() + 300_000 } }),
  );
  await page.route('**/api/auth/signin/*/state**', (route) =>
    route.fulfill({ json: { state: 'pending' } }),
  );
  const cancelled: unknown[] = [];
  await page.route('**/api/auth/signin/r1/cancel', (route) => {
    cancelled.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await stubOthers(page);
  await page.goto('/app/');
  await page.getByTestId('signin-ask').click();
  await page.getByTestId('signin-cancel').click();
  await expect(page.getByTestId('pairing-title')).toHaveText('Sign in');
  await expect.poll(() => cancelled).toEqual([{ secret: 's' }]);
});

test('a token signs in as soon as it is pasted; anything else is named', async ({ page }) => {
  await stubOthers(page);
  let accepted = false;
  await page.route('**/api/auth/me', (route) =>
    accepted
      ? route.fulfill({ json: { account: null, surface: { surfaceId: 'web-e2e' } } })
      : route.fulfill({ status: 401, json: { error: 'invalid credential' } }),
  );
  await page.goto('/app/');
  await page.getByTestId('signin-token').click();
  await expect(page.getByTestId('pairing-title')).toHaveText('Paste a token');
  await shot(page, 'new-5-token');
  const box = page.getByTestId('pairing-input');
  await box.fill('not-a-token');
  await box.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('pairing-title')).toHaveText('Not a credential token');
  await box.fill(CREDENTIAL);
  await expect(page.getByTestId('pairing-title')).toHaveText('Token not recognised');
  expect(await page.evaluate(() => localStorage.getItem('patch.credential.v1'))).toBeNull();
  accepted = true;
  await box.fill('');
  await box.fill(CREDENTIAL);
  await expect(page.getByTestId('pairing-screen')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('patch.credential.v1'))).toBe(CREDENTIAL);
});

test('a device the server signed out says why in the title', async ({ page }) => {
  await stubOthers(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('patch.signedOutBecause', 'surface merged into the same device');
  });
  await page.goto('/app/');
  await expect(page.getByTestId('pairing-title')).toHaveText('Replaced by a newer sign\u2011in');
  await shot(page, 'new-0-signed-out');
});

type Win = {
  __signInStore: {
    getState(): {
      add(r: { id: string; label: string; expiresAt: number; context?: unknown }): void;
      resolved(id: string, outcome?: string): void;
    };
  };
};

test.describe('the approving device', () => {
  test('asks, shows the code, then says it signed in and closes', async ({ page }) => {
    let approved = 0;
    await page.route('**/api/auth/signin/pending', (route) =>
      route.fulfill({ json: { requests: [] } }),
    );
    await page.route('**/api/auth/signin/a1/approve', (route) => {
      approved += 1;
      return route.fulfill({ json: { code: '482913', label: 'Chrome on Mac' } });
    });
    await page.goto('/app/dev-harness.html?chat=chat_md');
    await page.waitForFunction(() => '__signInStore' in window);
    await page.evaluate(() =>
      (window as unknown as Win).__signInStore.getState().add({
        id: 'a1',
        label: 'Chrome on Mac',
        expiresAt: Date.now() + 300_000,
        context: { relation: 'same-network', requestedAt: Date.now() },
      }),
    );
    const prompt = page.getByTestId('signin-prompt');
    await expect(page.getByTestId('signin-title')).toHaveText('Chrome on Mac wants to sign in');
    await expect(page.getByTestId('signin-prompt-overlay')).toBeVisible();
    await shot(page, 'approve-1-request');
    await page.getByTestId('signin-allow').click();
    await expect.poll(() => approved).toBe(1);
    await expect(prompt).toHaveCount(0);
    await expect(page.getByTestId('signin-code-value')).toHaveAttribute(
      'aria-label',
      'Code for Chrome on Mac 482913',
    );
    await shot(page, 'approve-2-code');

    await page.evaluate(() => {
      const s = (window as unknown as Win).__signInStore.getState();
      s.resolved('a1', 'approved');
      s.resolved('a1', 'signed-in');
    });
    await expect(page.getByTestId('signin-done')).toContainText('Chrome on Mac is signed in');
    await shot(page, 'approve-3-done');
    await expect(page.getByTestId('signin-done')).toHaveCount(0, { timeout: 5000 });
  });

  test('a request from an unfamiliar country leads with Deny', async ({ page }) => {
    await page.route('**/api/auth/signin/pending', (route) =>
      route.fulfill({ json: { requests: [] } }),
    );
    let denied = 0;
    await page.route('**/api/auth/signin/w1/deny', (route) => {
      denied += 1;
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto('/app/dev-harness.html?chat=chat_md');
    await page.waitForFunction(() => '__signInStore' in window);
    await page.evaluate(() =>
      (window as unknown as Win).__signInStore.getState().add({
        id: 'w1',
        label: 'Chrome on Windows',
        expiresAt: Date.now() + 300_000,
        context: { relation: 'unfamiliar-country', requestedAt: Date.now(), country: 'Brazil' },
      }),
    );
    await expect(page.getByTestId('signin-title')).toHaveText('Sign-in from Brazil');
    await expect(page.getByTestId('signin-deny')).toHaveClass(/btn-danger/);
    await shot(page, 'approve-4-warning');
    await page.getByTestId('signin-deny').click();
    await expect.poll(() => denied).toBe(1);
    await expect(page.getByTestId('signin-prompt')).toHaveCount(0);
  });

  test('cancelling the code withdraws the approval', async ({ page }) => {
    await page.route('**/api/auth/signin/pending', (route) =>
      route.fulfill({ json: { requests: [] } }),
    );
    await page.route('**/api/auth/signin/c1/approve', (route) =>
      route.fulfill({ json: { code: '111222', label: 'Chrome on Mac' } }),
    );
    let denied = 0;
    await page.route('**/api/auth/signin/c1/deny', (route) => {
      denied += 1;
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto('/app/dev-harness.html?chat=chat_md&account=none');
    await page.waitForFunction(() => '__signInStore' in window);
    await page.evaluate(() =>
      (window as unknown as Win).__signInStore
        .getState()
        .add({ id: 'c1', label: 'Chrome on Mac', expiresAt: Date.now() + 300_000 }),
    );
    await page.getByTestId('signin-allow').click();
    await page.getByTestId('signin-cancel').click();
    await expect(page.getByTestId('signin-code')).toHaveCount(0);
    await expect.poll(() => denied).toBe(1);
  });
});
