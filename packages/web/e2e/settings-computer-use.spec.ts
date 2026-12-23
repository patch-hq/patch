import { test, expect, type Route } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Real-browser e2e for Settings → Computer use (spec/02 § Screen control, spec/06 § Screen tools):
// one group per host named with its OS, the Screen control mode, a permission the OS still needs,
// a host with no desktop, and the live banner with Stop. `/api/browser-use` is a fake server here.

type Host = Record<string, unknown> & { hostId: string };

const STUDIO: Host = {
  hostId: 'h-studio',
  name: 'Studio Mac',
  active: false,
  tabs: 0,
  screen: {
    platform: 'darwin',
    mode: 'ask-when-in-use',
    reach: 'controls',
    active: false,
    blocked: { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true },
  },
};
const BOX: Host = {
  hostId: 'h-box',
  name: 'home-server',
  active: false,
  tabs: 0,
  screen: { platform: 'linux', mode: 'ask', reach: 'none', active: false },
};

async function fakeComputerUse(page: import('@playwright/test').Page, hosts: Host[]) {
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  const json = (body: unknown) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  await page.route('**/api/browser-use**', (r: Route) => {
    const req = r.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'GET') return r.fulfill(json({ hosts }));
    const body = req.postData() ? req.postDataJSON() : undefined;
    writes.push({ method: req.method(), path, body });
    const hostId = path.split('/')[3]!;
    const i = hosts.findIndex((h) => h.hostId === hostId);
    const host = hosts[i]!;
    const screen = host['screen'] as Record<string, unknown>;
    if (path.endsWith('/screen-mode')) {
      hosts[i] = { ...host, screen: { ...screen, mode: (body as { mode: string }).mode } };
    } else if (path.endsWith('/stop')) {
      hosts[i] = { ...host, active: false, screen: { ...screen, active: false } };
    }
    return r.fulfill(json(hosts[i]));
  });
  return writes;
}

test.describe('Settings — Computer use', () => {
  test('each host shows its OS, its mode, and what it still needs', async ({ page }) => {
    await stubSettingsApi(page, { preferences: { experimentalComputerUse: true } });
    const writes = await fakeComputerUse(page, [{ ...STUDIO }, { ...BOX }]);
    await page.goto(settingsUrl('computer'));

    const studio = page.getByTestId('computer-use-h-studio');
    await expect(studio).toContainText('Studio Mac · macOS');
    await expect(studio.getByTestId('screen-control-mode')).toHaveValue('ask-when-in-use');
    await expect(studio.getByTestId('screen-control-blocked')).toContainText('Accessibility');
    await expect(studio.getByTestId('screen-control-blocked')).toContainText(
      'Turn on Patch Host in Privacy & Security',
    );

    const box = page.getByTestId('computer-use-h-box');
    await expect(box).toContainText('home-server · Linux');
    await expect(box).toContainText('No screen available');
    await expect(box.getByTestId('screen-control-mode')).toHaveCount(0);

    await studio.getByTestId('screen-control-mode').selectOption('enabled');
    await expect(studio.getByTestId('screen-control-mode')).toHaveValue('enabled');
    await studio.getByTestId('screen-control-open-settings').click();
    await expect
      .poll(() => writes)
      .toEqual([
        { method: 'PUT', path: '/api/browser-use/h-studio/screen-mode', body: { mode: 'enabled' } },
        { method: 'POST', path: '/api/browser-use/h-studio/open-permission', body: undefined },
      ]);
  });

  test('while an agent drives the screen it says so, and Stop ends it', async ({ page }) => {
    await stubSettingsApi(page, { preferences: { experimentalComputerUse: true } });
    const studio: Host = {
      ...STUDIO,
      screen: {
        platform: 'darwin',
        mode: 'enabled',
        reach: 'full',
        active: true,
        actionLabel: 'Clicking',
        since: Date.now(),
      },
    };
    const writes = await fakeComputerUse(page, [studio]);
    await page.goto(settingsUrl('computer'));
    const live = page.getByTestId('computer-use-active');
    await expect(live).toContainText('Patch is using Studio Mac right now');
    await expect(live).toContainText('Clicking. Touching the mouse or keyboard takes over.');
    await page.getByTestId('computer-use-stop').click();
    await expect(live).toHaveCount(0);
    expect(writes.map((w) => w.path)).toEqual(['/api/browser-use/h-studio/stop']);
  });

  test('after a take over it says the person has control; waiting names no action', async ({
    page,
  }) => {
    await stubSettingsApi(page, { preferences: { experimentalComputerUse: true } });
    const screen = (extra: Record<string, unknown>) => ({
      platform: 'darwin',
      mode: 'enabled',
      reach: 'full',
      active: true,
      since: Date.now(),
      ...extra,
    });
    const hosts: Host[] = [
      { ...STUDIO, screen: screen({ driver: 'user', actionLabel: 'Clicking' }) },
    ];
    await fakeComputerUse(page, hosts);
    await page.goto(settingsUrl('computer'));
    const live = page.getByTestId('computer-use-active');
    await expect(live).toContainText('You have control of Studio Mac');
    await expect(live).not.toContainText('Clicking');

    hosts[0] = {
      ...STUDIO,
      screen: screen({
        driver: 'agent',
        blocked: { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true },
      }),
    };
    await page.reload();
    await expect(live).toContainText('Patch is using Studio Mac right now');
    await expect(live).not.toContainText('Touching the mouse');
    await expect(page.getByTestId('screen-control-blocked')).toContainText('Accessibility');
  });
});
