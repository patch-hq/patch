import { test, expect } from '@playwright/test';
import { settingsUrl, stubSettingsApi, wsSent } from './settingsHarness.js';

// Real-browser e2e for the mode new chats start in, in Settings → Agent access (spec/02 § Permission mode): one row
// for each connected provider, a shared setting (spec/01 § Settings) written to the server, which sends it to every
// host. How many of a host's chats are on a mode of their own is that host's, shown on its Hosts page.
const PAGE = settingsUrl('agent-access');

test.describe('Settings → Agent access → Files and commands in new chats', () => {
  test('offers the modes a provider runs by name and writes the choice to the server', async ({
    page,
  }) => {
    const server = await stubSettingsApi(page, {
      secrets: { claude: [{ id: 'a1', label: 'main', connected: true }] },
    });
    await page.goto(PAGE);
    const select = page.getByTestId('access-files-claude').locator('select');
    await expect(select).toHaveValue('auto');
    const options = await select.locator('option').allTextContents();
    expect(options).toEqual(['Ask first', 'Allow edits', 'Auto', 'Plan only', 'Never ask']);
    await select.selectOption('acceptEdits');
    await expect
      .poll(() => server.patches)
      .toContainEqual({ permissionModes: { claude: 'acceptEdits' } });
    await expect(select).toHaveValue('acceptEdits');
    // Nothing went to any one host.
    expect(await wsSent(page)).toEqual([]);
  });
});
