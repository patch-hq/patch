import { test, expect, type Page } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Real-browser e2e for the account's Claude Code settings.json (Settings →
// Advanced → Provider settings): one text every host lays over its own file,
// edited in place and saved to the server (spec/02 § Provider settings).
const EDITOR = 'claude-settings';

async function openEditor(page: Page, json: string) {
  const server = await stubSettingsApi(page, { preferences: { claudeSettingsJson: json } });
  await page.goto(settingsUrl('provider-settings'));
  await page.getByTestId(`${EDITOR}-edit`).click();
  await expect(page.getByTestId(`${EDITOR}-json`)).toBeVisible();
  return server;
}

test.describe('Settings → Provider settings → Claude Code settings', () => {
  test('the row reads Customised for a text, and the Agent page does not carry it', async ({
    page,
  }) => {
    await stubSettingsApi(page, { preferences: { claudeSettingsJson: '{"model":"opus"}' } });
    await page.goto(settingsUrl('provider-settings'));
    await expect(page.getByTestId(EDITOR)).toContainText('Customised');
    await page.goto(settingsUrl('agent'));
    await expect(page.getByTestId(EDITOR)).toHaveCount(0);
  });

  test('opens holding the account’s text, saves it to the server, and closes', async ({ page }) => {
    const server = await openEditor(page, '{"model":"opus"}');
    await expect(page.getByTestId(`${EDITOR}-json`)).toHaveValue('{"model":"opus"}');
    await page.getByTestId(`${EDITOR}-json`).fill('{"model":"sonnet"}');
    await page.getByTestId(`${EDITOR}-save`).click();
    await expect(page.getByTestId(`${EDITOR}-json`)).toHaveCount(0);
    expect(server.patches).toEqual([{ claudeSettingsJson: '{"model":"sonnet"}' }]);
  });

  test('text that is not a JSON object is refused in the server’s words and stays open', async ({
    page,
  }) => {
    await stubSettingsApi(page);
    await page.route('**/api/settings', (r) =>
      r.request().method() === 'PATCH'
        ? r.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'settings.json must be a JSON object' }),
          })
        : r.fallback(),
    );
    await page.goto(settingsUrl('provider-settings'));
    await page.getByTestId(`${EDITOR}-edit`).click();
    await page.getByTestId(`${EDITOR}-json`).fill('[1]');
    await page.getByTestId(`${EDITOR}-save`).click();
    await expect(page.getByTestId(`${EDITOR}-json`)).toBeVisible();
    await expect(page.getByText('must be a JSON object')).toBeVisible();
  });

  // The reported bug is specifically the EMPTY file: `.claude-settings-json`
  // had no CSS rule at all, so with no content the textarea collapsed to zero
  // height with no border and the subsection read as a heading plus an orphan
  // Save button. Measured in a real browser — jsdom has no cascade, so only
  // this can catch it.
  test('an empty settings.json still opens as a visible editor with Save under it', async ({
    page,
  }) => {
    await openEditor(page, '');
    const json = page.getByTestId('claude-settings-json');
    await expect(json).toHaveValue('');
    await expect(json).toHaveAttribute('placeholder', '{}');
    const geom = await page.evaluate(() => {
      const ta = document.querySelector('[data-testid="claude-settings-json"]')!;
      const save = document.querySelector('[data-testid="claude-settings-save"]')!;
      const cs = getComputedStyle(ta);
      return {
        height: ta.getBoundingClientRect().height,
        border: parseFloat(cs.borderTopWidth),
        taBottom: ta.getBoundingClientRect().bottom,
        saveTop: save.getBoundingClientRect().top,
      };
    });
    expect(geom.height).toBeGreaterThanOrEqual(96);
    expect(geom.border).toBeGreaterThanOrEqual(1);
    expect(geom.saveTop).toBeGreaterThanOrEqual(geom.taBottom);
    expect(geom.saveTop - geom.taBottom).toBeLessThanOrEqual(16);
  });
});
