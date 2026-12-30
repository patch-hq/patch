import { test, expect, type Page } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Real-browser e2e for Settings → Manager (spec/14 § Special threads, spec/06 §
// Manager prompt and folder, § Finished chats, § Session rotation): the groups
// are there in the order agreed, and each control writes the account setting.

const patchOf = (page: Page) =>
  page.waitForRequest(
    (r) => r.method() === 'PATCH' && new URL(r.url()).pathname === '/api/settings',
  );

test.describe('Settings → Manager', () => {
  test.beforeEach(async ({ page }) => {
    await stubSettingsApi(page, {});
    await page.route('**/api/chats/thread_manager', (r) =>
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          chatId: 'thread_manager',
          session: { messages: 34, startedAt: Date.now() },
        }),
      }),
    );
    await page.route('**/api/manager/finished', (r) =>
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          waiting: 2,
          sending: 0,
          lastSent: { at: new Date().setHours(14, 30, 0, 0), chats: 1 },
        }),
      }),
    );
    await page.goto(settingsUrl('manager'));
    await expect(page.getByTestId('manager-session')).toBeVisible();
  });

  test('Finished chats shows what is waiting and when the last delivery went', async ({ page }) => {
    await expect(page.getByTestId('manager-finished-status').locator('.set-sub')).toHaveText(
      '2 waiting · last sent 14:30',
    );
  });

  test('has Home, Prompts, Finished chats, Context and Manager, and nothing about calls, sweep or instructions', async ({
    page,
  }) => {
    const rows = ['manager-home', 'manager-wake-mode', 'manager-session', 'special-thread-model'];
    const order = await page
      .locator('[data-testid="settings-manager"] [data-testid]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    const positions = rows.map((r) => order.findIndex((t) => t === r || t === `${r}-row`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((x, y) => x - y)).toEqual(positions);
    await expect(page.getByTestId('manager-home')).toBeVisible();
    await expect(page.getByTestId('prompt-agent.manager-prompt')).toBeVisible();
    // Titles and the one-line preview only: no explainer lines under the new rows.
    await expect(
      page.getByTestId('prompt-agent.manager-prompt').locator('.set-sub:not(.set-preview)'),
    ).toHaveCount(0);
    for (const call of [
      'prompt-voice.manager.prompt',
      'manager-address-word',
      'hands-free-follow-up',
    ])
      await expect(page.getByTestId(call)).toHaveCount(0);
    await expect(page.getByTestId('settings-sweep')).toHaveCount(0);
    await expect(page.getByTestId('manager-instructions')).toHaveCount(0);
    await expect(page.getByTestId('prompt-sweep')).toHaveCount(0);
  });

  test('finished chats are off by default; Batched enables Every, which writes its interval', async ({
    page,
  }) => {
    await expect(page.getByTestId('manager-wake-mode-off')).toHaveAttribute('aria-pressed', 'true');
    const slider = page.getByTestId('manager-wake-interval');
    await expect(slider).toBeDisabled();
    let patch = patchOf(page);
    await page.getByTestId('manager-wake-mode-batched').click();
    expect((await patch).postDataJSON()).toEqual({ managerWake: 'batched' });
    await expect(slider).toBeEnabled();
    await expect(page.getByTestId('manager-wake-interval-value')).toHaveText('30 min');
    patch = patchOf(page);
    await slider.fill('3');
    await slider.dispatchEvent('pointerup');
    await expect(page.getByTestId('manager-wake-interval-value')).toHaveText('1 h');
    expect((await patch).postDataJSON()).toEqual({ managerWakeIntervalMinutes: 60 });
  });

  test('Context: the session the host reported, and Clear', async ({ page }) => {
    await expect(page.getByTestId('manager-session')).toContainText(/34 messages · started today/);
    const rotate = page.waitForRequest((r) => r.url().endsWith('/api/chats/thread_manager/rotate'));
    await page.route('**/api/chats/thread_manager/rotate', (r) =>
      r.fulfill({ contentType: 'application/json', body: '{"ok":true}' }),
    );
    await page.getByTestId('manager-clear').click();
    expect((await rotate).method()).toBe('POST');
  });

  test('Clear while the Manager is working shows the server’s refusal', async ({ page }) => {
    const message =
      'Cannot clear the Manager while it is working. Try again when the turn has finished.';
    await page.route('**/api/chats/thread_manager/rotate', (r) =>
      r.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: message }),
      }),
    );
    await page.getByTestId('manager-clear').click();
    await expect(page.getByTestId('error-toasts')).toContainText(message);
  });

  test('the Manager prompt opens its entry in Prompts', async ({ page }) => {
    await page.getByTestId('prompt-agent.manager-prompt-open').click();
    await expect(page.getByTestId('settings-prompts')).toBeVisible();
    await expect(page.getByTestId('prompt-agent.manager-prompt')).toHaveAttribute(
      'aria-current',
      'location',
    );
  });
});
