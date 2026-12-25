// Settings → Devices → Screens (spec/16 § Screens): this device becomes a screen
// by being added as one and keeping that screen's token; the account's screens
// are listed, each revocable. And the address the display opens.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ScreensSection } from '../src/components/settings/devices/Screens';
import { renderRN, findHost, byTestId, textOf, actAsync, flush } from './testUtils/render';
import { api } from '../src/api/rest';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { setRoute } from '../src/config';
import { clearScreenToken, getScreenToken, screenUrl } from '../src/lib/screenMode';
import { seedSettings, settingsFixture } from './testUtils/settingsFixtures';

vi.mock('../src/api/rest', () => ({
  api: { settings: vi.fn(), revoke: vi.fn(), addDevice: vi.fn() },
}));

beforeEach(() => {
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.revoke).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(api.addDevice).mockReset();
  __resetRouterMock();
  clearScreenToken();
  setRoute({ kind: 'direct', url: 'https://patch.example' });
});

describe('Screens', () => {
  it('adds this device as a screen, keeps its token and opens the display', async () => {
    seedSettings();
    vi.mocked(api.addDevice).mockResolvedValue({
      surfaceId: 'sc9',
      label: 'Tablet',
      token: 'SCREEN-TOKEN',
    });
    const r = renderRN(<ScreensSection />);
    expect(findHost(r.root, byTestId('screen-become')).props.disabled).toBe(true);
    await actAsync(() => findHost(r.root, byTestId('screen-name')).props.onChangeText('Tablet'));
    await actAsync(async () => {
      findHost(r.root, byTestId('screen-become')).props.onPress();
      await flush();
    });
    expect(api.addDevice).toHaveBeenCalledWith('screen', 'Tablet');
    expect(getScreenToken()).toBe('SCREEN-TOKEN');
    expect(routerMock.replace).toHaveBeenCalledWith('/screen');
  });

  it('a refusal is shown and nothing is kept', async () => {
    seedSettings();
    vi.mocked(api.addDevice).mockRejectedValue(new Error('HTTP 500'));
    const r = renderRN(<ScreensSection />);
    await actAsync(() => findHost(r.root, byTestId('screen-name')).props.onChangeText('Tablet'));
    await actAsync(async () => {
      findHost(r.root, byTestId('screen-become')).props.onPress();
      await flush();
    });
    expect(textOf(findHost(r.root, byTestId('screen-error')))).toBe('HTTP 500');
    expect(getScreenToken()).toBeNull();
    expect(routerMock.replace).not.toHaveBeenCalled();
  });
});

describe('screenUrl', () => {
  it('opens the display page on the paired server with the token in the fragment', () => {
    expect(screenUrl('T')).toBe('https://patch.example/app/screen.html#token=T');
  });
});
