import { expect, test } from '@playwright/test';
import { PIXEL_7, settingsUrl, stubSettingsApi } from './settingsHarness.js';

// spec/14 § `/settings` details → Search. Only a real browser scrolls to the setting and lays the
// results out.

test.describe('desktop', () => {
  // Short enough that the setting is below the fold.
  test.use({ viewport: { width: 1280, height: 480 } });

  test('a result opens its page with the setting in view', async ({ page }) => {
    await stubSettingsApi(page);
    await page.goto(settingsUrl('server'));
    const setting = page.locator('[data-setting="provider-context-verbosity"]');
    await page.getByTestId('settings-search').fill('context notes');
    await page.getByTestId('settings-search-hit').first().click();
    await expect(page.getByTestId('settings-agent')).toBeVisible();
    await expect(setting).toBeInViewport();
    expect(await page.getByTestId('settings-main').evaluate((el) => el.scrollTop)).toBeGreaterThan(
      0,
    );
    await expect(page.getByTestId('settings-search')).toHaveValue('context notes');

    await page.getByTestId('settings-main').evaluate((el) => el.scrollTo(0, 0));
    await expect(setting).not.toBeInViewport();
    await page.getByTestId('settings-search-hit').first().click();
    await expect(setting).toBeInViewport();
  });

  test('results stay inside the nav', async ({ page }) => {
    await stubSettingsApi(page);
    await page.goto(settingsUrl('server'));
    await page.getByTestId('settings-search').fill('a');
    const overflow = await page
      .getByTestId('settings-nav')
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe('phone width', () => {
  test.use(PIXEL_7);

  test('a result opens over the list, and back returns to the results', async ({ page }) => {
    await stubSettingsApi(page);
    await page.goto(settingsUrl());
    await page.getByTestId('settings-search').fill('context notes');
    await page.getByTestId('settings-search-hit').first().click();
    await expect(page.locator('[data-setting="provider-context-verbosity"]')).toBeInViewport();
    await page.getByTestId('settings-back').click();
    await expect(page.getByTestId('settings-search-hit').first()).toBeVisible();
  });
});
