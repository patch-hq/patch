import { test, expect, type Page } from '@playwright/test';
import { settingsUrl, setHostAccount, stubSettingsApi } from './settingsHarness.js';

// Settings → Providers (spec/10 § Backend credentials): one card per provider,
// each account with its limit bars read from the freshest host report. Real
// browser against the harness, seeding reports through `window.__presenceStore`
// the way the WS greeting would.
const PROVIDERS = settingsUrl('providers');

const ready = { state: 'ready' };
const account = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `a${i}`,
  label: `Account ${i}`,
  connected: true,
  state: ready,
  ...extra,
});

/** A host's reading of Claude account `a0`, as its `host.account` report carries it. */
function reading(page: Page, usage: Record<string, unknown>): Promise<void> {
  return setHostAccount(page, {
    hostId: 'd1',
    backendId: 'claude-code',
    connected: true,
    accountEmail: null,
    accounts: [{ id: 'a0', label: 'Account 0', connected: true, usage }],
  });
}

test.describe('settings — Providers', () => {
  test('says usage has not been read yet, and the ⋯ floats beside the row without moving it', async ({
    page,
  }) => {
    await stubSettingsApi(page, { secrets: { claude: [account(0)] } });
    await page.goto(PROVIDERS);
    await expect(page.getByTestId('account-usage-claude-code-a0-empty')).toContainText(
      /not read yet/i,
    );
    const before = (await page.getByTestId('account-claude-code-a0').boundingBox())!;
    await page.getByTestId('account-menu-claude-code-a0').click();
    await expect(page.getByTestId('account-refresh-claude-code-a0')).toContainText('Refresh usage');
    await expect(page.getByTestId('account-rename-claude-code-a0')).toBeVisible();
    await expect(page.getByTestId('account-remove-claude-code-a0')).toContainText(/everywhere/);
    await expect(page.getByText(/sign out/i)).toHaveCount(0);
    const after = (await page.getByTestId('account-claude-code-a0').boundingBox())!;
    expect(Math.abs(after.height - before.height)).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('account-menu-claude-code-a0-open')).toHaveCount(0);
  });

  test('draws each window as a percentage and a local reset, never a raw epoch', async ({
    page,
  }) => {
    await stubSettingsApi(page, { secrets: { claude: [account(0)] } });
    await page.goto(PROVIDERS);
    const reset = Date.now() + 3 * 3_600_000;
    await reading(page, {
      at: Date.now(),
      session: { status: 'allowed', utilization: 0.42, resetsAt: reset },
      week: { status: 'allowed_warning', utilization: 0.85, resetsAt: reset + 86_400_000 },
    });
    const session = page.getByTestId('account-usage-session-claude-code-a0');
    await expect(session).toContainText('42%');
    await expect(session).toContainText(/resets/);
    await expect(session).not.toContainText(String(reset));
    await expect(page.getByTestId('account-usage-week-claude-code-a0')).toHaveClass(/warn/);
    await expect(page.getByTestId('account-usage-claude-code-a0-read-at')).toContainText('Updated');
  });

  test('draws a spent window in the warning colour and says why the account cannot run', async ({
    page,
  }) => {
    await stubSettingsApi(page, {
      secrets: {
        claude: [account(0, { state: { state: 'limited', until: Date.now() + 3_600_000 } })],
      },
    });
    await page.goto(PROVIDERS);
    await reading(page, {
      at: Date.now(),
      week: { status: 'rejected', utilization: 1, resetsAt: Date.now() + 3_600_000 },
    });
    await expect(page.getByTestId('account-usage-week-claude-code-a0')).toHaveClass(/blocked/);
    await expect(page.getByTestId('account-state-claude-code-a0')).toContainText('Limited');
  });

  test('says the 5-hour window starts with the first message when only the week is read', async ({
    page,
  }) => {
    await stubSettingsApi(page, { secrets: { claude: [account(0)] } });
    await page.goto(PROVIDERS);
    await reading(page, { at: Date.now(), week: { status: 'allowed', utilization: 0.01 } });
    await expect(page.getByTestId('account-usage-session-claude-code-a0')).toContainText(
      'starts with your first message',
    );
  });

  test('one account has no order; two have a strategy, Auto boxes and handles', async ({
    page,
  }) => {
    await stubSettingsApi(page, { secrets: { claude: [account(0)] } });
    await page.goto(PROVIDERS);
    await expect(page.getByTestId('strategy-row-claude-code')).toHaveCount(0);
    await expect(page.getByTestId('account-auto-claude-code-a0')).toHaveCount(0);
    await stubSettingsApi(page, { secrets: { claude: [account(0), account(1)] } });
    await page.goto(PROVIDERS);
    await expect(page.getByTestId('strategy-row-claude-code')).toBeVisible();
    await expect(page.getByTestId('account-auto-claude-code-a1')).toBeChecked();
    await expect(page.getByTestId('accounts-rank-claude-code-handle-a1')).toBeVisible();
  });

  test('Add account offers the provider’s choices, and starts straight away with one', async ({
    page,
  }) => {
    await stubSettingsApi(page);
    await page.goto(PROVIDERS);
    await page.getByTestId('add-account-claude-code').click();
    await expect(page.getByTestId('add-account-claude-code-open')).toContainText('Amazon Bedrock');
    await page.getByTestId('add-account-claude-code-bedrock').click();
    await expect(page.getByTestId('bedrock-form')).toBeVisible();
    await page.getByTestId('add-account-acp-gemini').click();
    await expect(page.getByTestId('add-acp-gemini-form')).toBeVisible();
  });

  test('/settings/usage lands on Providers', async ({ page }) => {
    await stubSettingsApi(page);
    await page.goto(settingsUrl('usage'));
    await expect(page.getByTestId('settings-providers')).toBeVisible();
  });

  test('Connected services is its own page now', async ({ page }) => {
    await stubSettingsApi(page);
    await page.goto(settingsUrl('services'));
    await expect(page.getByTestId('settings-services')).toBeVisible();
  });

  test('stays usable with 50 accounts: one row each', async ({ page }) => {
    await stubSettingsApi(page, {
      secrets: { claude: Array.from({ length: 50 }, (_, i) => account(i)) },
    });
    await page.goto(PROVIDERS);
    await expect(page.locator('[data-testid^="account-claude-code-a"]')).toHaveCount(50);
  });
});
