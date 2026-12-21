import { test, expect } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Find in page (spec/14 § Find in page): ⌘F over Settings opens the same bar as
// a chat and highlights matches in the page on screen.

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test('⌘F in Settings finds text on the page and Esc closes it', async ({ page }) => {
  await stubSettingsApi(page);
  await page.goto(settingsUrl('provider-settings'));
  await expect(page.getByTestId('settings-provider-settings')).toBeVisible();
  await expect(page.getByTestId('chat-find')).toHaveCount(0);

  await page.keyboard.press(`${MOD}+f`);
  const input = page.getByTestId('chat-find-input');
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('placeholder', 'Find in settings');

  const word = await page.evaluate(
    () =>
      document
        .querySelector('[data-testid="settings-main"]')
        ?.textContent?.match(/[A-Za-z]{5,}/)?.[0] ?? '',
  );
  expect(word).not.toBe('');
  await input.fill(word);
  await expect(page.getByTestId('chat-find-count')).toHaveText(/^1\/\d+$/);
  expect(await page.evaluate(() => (CSS as any).highlights.get('chat-find').size)).toBeGreaterThan(
    0,
  );

  await input.press('Escape');
  await expect(page.getByTestId('chat-find')).toHaveCount(0);
});
