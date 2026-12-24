import { test, expect } from '@playwright/test';
import { reportHost, settingsUrl, stubSettingsApi, wsSent } from './settingsHarness.js';

// Settings → Experimental features → Read aloud: the switch opens the voice picker, Cancel leaves
// it off, and saving a voice turns it on. The harness has no socket that delivers `chat.speak`,
// so an unspeakable alert opening nothing is covered by the unit tests.
test.describe('Read aloud', () => {
  test('Cancel leaves it off; choosing a voice turns it on and saves the voice', async ({
    page,
  }) => {
    const server = await stubSettingsApi(page, {});
    await page.goto(settingsUrl('experimental'));
    await reportHost(page, {
      components: [{ id: 'kokoro', label: 'Kokoro', bytes: 340_000_000, state: 'not-installed' }],
    });
    const toggle = page.getByTestId('experimental-readaloud');
    await expect(toggle).not.toBeChecked();

    await toggle.click({ force: true });
    const picker = page.getByRole('dialog', { name: 'Choose a voice' });
    await expect(picker).toBeVisible();
    await expect(picker).toContainText(
      'Reads messages, spoken alerts and chat calls. Change it any time in Settings → Read aloud.',
    );
    await page.getByTestId('voice-picker-cancel').click();
    await expect(picker).toHaveCount(0);
    await expect(toggle).not.toBeChecked();
    expect(server.patches).toEqual([]);

    await toggle.click({ force: true });
    const patch = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/settings',
    );
    await page.getByTestId('voice-picker-save').click();
    expect((await patch).request().postDataJSON()).toMatchObject({
      ttsBackend: 'kokoro',
      experimentalReadAloud: true,
    });
    await expect(picker).toHaveCount(0);
    await expect(toggle).toBeChecked();
    expect(await wsSent(page)).toContainEqual({
      type: 'host.component_install',
      hostId: 'd1',
      componentId: 'kokoro',
    });
  });
});
