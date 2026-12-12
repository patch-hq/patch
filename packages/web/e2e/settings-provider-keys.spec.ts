import { test, expect } from '@playwright/test';
import { NO_SECRETS, settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Real-browser e2e for Settings → Connected services (spec/02 § Provider keys,
// spec/01 § Settings). The keys are the account's, held on the server: each row
// has one status line and never shows the value.
// The REST writes are answered by the harness's fake server.
const OK = { status: 'ok', checkedAt: '2026-12-01T00:00:00Z' };
const FAKE_KEY = 'fake-deepgram-key-for-e2e-0000-LAST';

const DEEPGRAM_ON_DICTATION = {
  voiceConfig: {
    dictation: { phone: 'deepgram', computer: 'deepgram', tidy: false },
  },
};

test.describe('Settings — Providers', () => {
  test('shows whether each key is set, never naming a host', async ({ page }) => {
    await stubSettingsApi(page, { preferences: DEEPGRAM_ON_DICTATION });
    await page.goto(settingsUrl('services'));
    await expect(page.getByTestId('provider-key-gemini-status')).toHaveText('Not set');
    await expect(page.getByTestId('provider-key-groq-status')).toHaveText('Not set');
    await expect(page.getByTestId('provider-key-groq-revoke')).toHaveCount(0);
    await expect(page.getByTestId('provider-key-groq-adopt')).toHaveCount(0);
  });

  test('adding a key sends it once, masked, and the answer settles both Connected services and Dictation', async ({
    page,
  }) => {
    const server = await stubSettingsApi(page, {
      preferences: {
        ...DEEPGRAM_ON_DICTATION,
        experimentalManager: true,
        experimentalCalls: true,
        experimentalComputerUse: true,
        experimentalHooks: true,
      },
      answer: (w, srv) => {
        if (w.method === 'PUT' && w.path === '/api/providers/keys/deepgram') {
          srv.secrets = {
            ...srv.secrets,
            providerKeys: srv.secrets.providerKeys.map((k) =>
              k.id === 'deepgram' ? { id: 'deepgram', set: true, check: OK } : k,
            ),
          };
        }
      },
    });
    await page.goto(settingsUrl('dictation'));
    await expect(page.getByTestId('dictation-web-1-keys')).toContainText('Needs a Deepgram key.');
    await page.getByTestId('settings-nav-services').click();

    await page.getByTestId('provider-key-deepgram-edit').click();
    const input = page.getByTestId('provider-key-deepgram-input');
    await expect(input).toHaveAttribute('type', 'password');
    await input.fill(FAKE_KEY);
    await page.getByTestId('provider-key-deepgram-save').click();
    await expect(input).toHaveCount(0);
    expect(server.writes).toEqual([
      { method: 'PUT', path: '/api/providers/keys/deepgram', body: { value: FAKE_KEY } },
    ]);
    await expect(page.getByTestId('provider-key-deepgram-status')).toHaveText('Working');

    // Dictation follows the account's keys: Deepgram is now held.
    await page.getByTestId('settings-nav-dictation').click();
    await expect(page.getByTestId('settings-voice-dictation-engines')).toBeVisible();
    await expect(page.getByTestId('dictation-web-1-keys')).toHaveCount(0);
    expect(await page.content()).not.toContain(FAKE_KEY);
  });

  test('revoking asks first, then deletes it', async ({ page }) => {
    const server = await stubSettingsApi(page, {
      secrets: {
        providerKeys: NO_SECRETS.providerKeys.map((k) =>
          k.id === 'gemini' ? { id: 'gemini', set: true, check: OK } : k,
        ),
      },
    });
    await page.goto(settingsUrl('services'));
    await expect(page.getByTestId('provider-key-gemini-status')).toHaveText('Working');
    await page.getByTestId('provider-key-gemini-revoke').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Delete the Gemini key');
    await dialog.getByRole('button', { name: 'Revoke' }).click();
    await expect
      .poll(() => server.writes.map((w) => `${w.method} ${w.path}`))
      .toEqual(['DELETE /api/providers/keys/gemini']);
  });

  test('a refusal shows the server’s sentence', async ({ page }) => {
    await stubSettingsApi(page, {
      answer: (w) =>
        w.path === '/api/providers/keys/openai'
          ? {
              status: 400,
              body: {
                error: 'invalid_value',
                message: 'A key must be at least 16 characters with no whitespace',
              },
            }
          : undefined,
    });
    await page.goto(settingsUrl('services'));
    await page.getByTestId('provider-key-openai-edit').click();
    await page.getByTestId('provider-key-openai-input').fill('short');
    await page.getByTestId('provider-key-openai-save').click();
    await expect(page.getByText('A key must be at least 16 characters')).toBeVisible();
  });

  test('an Anthropic key that needs a workspace takes its ID', async ({ page }) => {
    const server = await stubSettingsApi(page, {
      secrets: {
        providerKeys: [
          ...NO_SECRETS.providerKeys,
          {
            id: 'anthropic',
            set: true,
            check: { status: 'rejected', needsWorkspace: true, checkedAt: OK.checkedAt },
          },
        ],
      },
    });
    await page.goto(settingsUrl('services'));
    await expect(page.getByTestId('provider-key-anthropic-status')).toHaveText(
      'This key needs a workspace. Add its ID.',
    );
    await page.getByTestId('provider-key-anthropic-workspace-edit').click();
    await expect(page.getByTestId('provider-key-anthropic-workspace-input')).toHaveAttribute(
      'placeholder',
      'wrkspc_…',
    );
    await page.getByTestId('provider-key-anthropic-workspace-input').fill('wrkspc_01ab');
    await page.getByTestId('provider-key-anthropic-workspace-save').click();
    await expect
      .poll(() => server.writes.map((w) => `${w.method} ${w.path}`))
      .toEqual(['PUT /api/providers/keys/anthropic/workspace']);
  });
});
