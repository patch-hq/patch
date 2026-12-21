// Settings → Notifications on the phone: every signed-in phone and computer with
// its own level, the master switch meaning "all devices", and this phone's own
// level driving its local push registration.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react-test-renderer';
import { renderRN as renderBase, findHost, byTestId, actAsync, flush } from './testUtils/render';
import { api } from '../src/api/rest';
import { putSettings, seedSettings, settingsFixture } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));
mockClientApi({
  settings: vi.fn(),
  setPreferences: vi.fn(),
  pushRegister: vi.fn(async () => undefined),
  pushUnregister: vi.fn(async () => undefined),
});

const device = (surfaceId: string, surfaceKind: string, label: string, isCurrent: boolean) => ({
  surfaceId,
  surfaceKind,
  label,
  issuedAt: 1,
  status: 'online' as const,
  lastHeartbeat: 1,
  isCurrent,
});
const DEVICES = [
  device('phone-1', 'mobile', 'Pixel', true),
  device('mac-1', 'desktop', 'Mac', false),
  device('term-1', 'terminal', 'Terminal', false),
];

const mounted: ReturnType<typeof renderBase>[] = [];
beforeEach(() => {
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({
      preferences: { ...settingsFixture().preferences, ...patch },
    }));
});
afterEach(() => {
  for (const r of mounted.splice(0)) act(() => r.unmount());
});
function render(el: React.ReactElement) {
  const r = renderBase(el);
  mounted.push(r);
  return r;
}

describe('Settings → Notifications (phone)', () => {
  it('lists phones and computers, not terminals, each defaulting to All', () => {
    seedSettings({ devices: DEVICES });
    const r = render(<SettingsPageView pageId="notifications" />);
    expect(
      findHost(r.root, byTestId('notifications-level-phone-1-all')).props.accessibilityState,
    ).toMatchObject({ selected: true });
    expect(findHost(r.root, byTestId('notifications-device-mac-1'))).toBeTruthy();
    expect(() => findHost(r.root, byTestId('notifications-device-term-1'))).toThrow();
  });

  it("changing one device's level writes the whole map", async () => {
    const data = seedSettings({ devices: DEVICES });
    putSettings({
      ...data,
      preferences: { ...data.preferences, deviceNotifications: { 'mac-1': 'urgent' } },
    });
    const r = render(<SettingsPageView pageId="notifications" />);
    await actAsync(async () => {
      findHost(r.root, byTestId('notifications-level-phone-1-off')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({
      deviceNotifications: { 'mac-1': 'urgent', 'phone-1': 'off' },
    });
  });

  it('the master switch sets every device off, and back to All', async () => {
    seedSettings({ devices: DEVICES });
    const r = render(<SettingsPageView pageId="notifications" />);
    expect(findHost(r.root, byTestId('notifications-master')).props.value).toBe(true);
    await actAsync(async () => {
      findHost(r.root, byTestId('notifications-master')).props.onValueChange(false);
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({
      deviceNotifications: { 'phone-1': 'off', 'mac-1': 'off' },
    });
  });

  it('offers Send to my phone after once a phone is paired, and writes the choice', async () => {
    seedSettings({ devices: DEVICES });
    const r = render(<SettingsPageView pageId="notifications" />);
    await actAsync(async () => {
      findHost(r.root, byTestId('send-to-phone-after-5m')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ sendToPhoneAfter: '5m' });
  });

  it('hides Send to my phone after when no phone is paired', () => {
    seedSettings({ devices: [device('mac-1', 'desktop', 'Mac', true)] });
    const r = render(<SettingsPageView pageId="notifications" />);
    expect(() => findHost(r.root, byTestId('send-to-phone-after'))).toThrow();
  });
});
