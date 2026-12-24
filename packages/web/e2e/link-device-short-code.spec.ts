import { test, expect, type Page } from '@playwright/test';
import { stubSettingsApi, settingsUrl } from './settingsHarness.js';

// Settings → Linked devices → Link a device → Computer (spec/10 § Short pairing
// code). A server with a public address and no relay channel now holds the
// typed code at the relay's slot directory by its address, so asking for one
// answers with a code rather than "needs this server to be reachable through
// the relay". The server is stubbed with the answer it gives such a server.

const SHOTS = process.env['PATCH_WELCOME_SHOTS'];

async function open(page: Page, reply: { status: number; body: unknown }): Promise<unknown[]> {
  const asked: unknown[] = [];
  await stubSettingsApi(page);
  await page.route('**/api/auth/pair/start', (r) => {
    asked.push(r.request().postDataJSON());
    return r.fulfill({ status: reply.status, json: reply.body });
  });
  await page.goto(settingsUrl('devices'));
  await page.getByTestId('link-device-open').click();
  await page.getByTestId('link-device-computer').click();
  return asked;
}

for (const [name, size] of [
  ['desktop', { width: 1100, height: 760 }],
  ['phone', { width: 390, height: 800 }],
] as const) {
  test(`${name}: a server with a public address and no relay shows a typed code, not an error`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const asked = await open(page, {
      status: 200,
      body: {
        nonce: 'n1',
        expiresAt: Date.now() + 5 * 60_000,
        uri: 'patch-pair://patch.example.test?nonce=n1',
        code: '7KQ–M4X2P',
      },
    });
    await expect(page.getByTestId('link-device-short')).toHaveText('7KQ–M4X2P');
    await expect(page.getByTestId('link-device-waiting')).toContainText('Waiting · expires in');
    await expect(page.getByTestId('link-device-error')).toHaveCount(0);
    await expect(page.getByText('Could not issue a pairing code')).toHaveCount(0);
    // Opening the panel mints the phone QR first; the Computer tab then asks for a typed code.
    expect(asked.at(-1)).toEqual({ short: true });
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/link-device-${name}.png` });
  });
}

test('a server with neither an address nor a relay says what to set', async ({ page }) => {
  await open(page, {
    status: 409,
    body: {
      error:
        'A typed code needs this server to have a public address (PATCH_PUBLIC_URL) or a relay (PATCH_RELAY_URL), and it has neither.',
    },
  });
  await expect(page.getByTestId('link-device-error')).toContainText('PATCH_PUBLIC_URL');
});
