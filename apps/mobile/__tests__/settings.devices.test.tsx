// Settings → Devices (spec/14 § Hosts & devices; design/settings-redesign):
// a 'Link a device' header action minting a real single-use QR
// (`POST /api/auth/pair/start`); the Linked group read from web's own list
// (`/api/settings`), each other device revocable (`POST /api/auth/revoke`), with
// the push-registration count. Plus the Voice devices rows Settings → Voice calls
// shows, and adding one.

import { usePreferencesStore } from '@patch/client';
import type { LinkedDevice } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import {
  DevicesList,
  buildPairingPayload,
  deviceSubtitle,
  qrPath,
} from '../src/components/settings/devices/DevicesList';
import { VoiceDevicesRows } from '../src/components/settings/devices/VoiceDevices';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  byLabel,
  hasText,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { __getLastAlert, __clearLastAlert, __setColorScheme } from './stubs/react-native';
import { parsePairingUri } from '@patch/wire';
import { setRoute } from '../src/config';
import { seedSettings, settingsFixture, putSettings } from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

mockClientApi({
  settings: vi.fn(),
  revoke: vi.fn(),
  surfacePairStart: vi.fn(),
  addDevice: vi.fn(),
  tv: vi.fn().mockResolvedValue({
    bedtimeStart: '22:00',
    bedtimeEnd: '08:00',
    bedtimeEndIsDefault: true,
    pinSet: false,
    lockedReason: null,
    problem: null,
    tvs: [],
  }),
});

const NOW = 1_800_000_000_000;

const DEVICES: LinkedDevice[] = [
  {
    surfaceId: 'me',
    surfaceKind: 'mobile',
    label: '',
    issuedAt: 1,
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: true,
  },
  {
    surfaceId: 'desk',
    surfaceKind: 'desktop',
    label: '',
    issuedAt: 1,
    lastSeenAt: Date.now(),
    status: 'offline',
    lastHeartbeat: null,
    isCurrent: false,
  },
  {
    surfaceId: 'tab',
    surfaceKind: 'tablet',
    label: 'Kitchen iPad',
    issuedAt: 1,
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: false,
  },
];

beforeEach(() => {
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.revoke).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(api.surfacePairStart).mockReset().mockResolvedValue({ nonce: 'n0nce', expiresAt: 1 });
  __clearLastAlert();
});

afterEach(() => {
  vi.useRealTimers();
  __setColorScheme('light');
});

async function openLink(r: ReactTestRenderer): Promise<void> {
  await actAsync(async () => {
    findHost(r.root, byTestId('link-device')).props.onPress();
    await flush();
  });
}

describe('deviceSubtitle', () => {
  const base = DEVICES[1]!;

  it('says "This device" for the current surface, whatever its state', () => {
    expect(deviceSubtitle({ ...base, isCurrent: true, status: 'offline' }, NOW)).toBe(
      'This device',
    );
  });

  it('is just the kind when the device is online', () => {
    expect(deviceSubtitle({ ...base, status: 'online' }, NOW)).toBe('Desktop');
    // The kind, never the custom label (that is the row title).
    expect(deviceSubtitle({ ...DEVICES[2]! }, NOW)).toBe('Tablet');
  });

  it('adds when it was last seen when it is not online', () => {
    expect(
      deviceSubtitle({ ...base, status: 'offline', lastHeartbeat: NOW - 5 * 60_000 }, NOW),
    ).toBe('Desktop · seen 5m ago');
    expect(deviceSubtitle({ ...base, status: 'stale', lastHeartbeat: NOW - 30_000 }, NOW)).toBe(
      'Desktop · seen 30s ago',
    );
    expect(
      deviceSubtitle({ ...base, status: 'offline', lastHeartbeat: NOW - 7_200_000 }, NOW),
    ).toBe('Desktop · seen 2h ago');
  });

  it('says plainly when a device cannot receive notifications', () => {
    const pushDead = { reason: 'DeviceNotRegistered', at: NOW };
    expect(deviceSubtitle({ ...base, status: 'online', pushDead }, NOW)).toBe(
      'Desktop · Notifications off',
    );
    expect(deviceSubtitle({ ...base, isCurrent: true, pushDead }, NOW)).toBe(
      'This device · Notifications off',
    );
  });

  it('a device that never sent a heartbeat reads "seen never"', () => {
    expect(deviceSubtitle({ ...base, status: 'offline', lastHeartbeat: null }, NOW)).toBe(
      'Desktop · seen never',
    );
  });

  it('an unknown kind reads as "Device"', () => {
    expect(deviceSubtitle({ ...base, surfaceKind: 'toaster', status: 'online' }, NOW)).toBe(
      'Device',
    );
  });
});

describe('Settings — Devices page', () => {
  it('is titled Devices, with Link a device in the header and Linked below', () => {
    seedSettings({ devices: DEVICES });
    const r = renderRN(<SettingsPageView pageId="devices" />);
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Devices');
    expect(textOf(findHost(r.root, byTestId('link-device')))).toBe('Link a device');
    expect(findHost(r.root, byTestId('settings-devices'))).toBeTruthy();
  });

  it('shows Screens and TV only while their switch is on', () => {
    const on = seedSettings({ devices: DEVICES });
    expect(
      findHost(renderRN(<SettingsPageView pageId="devices" />).root, byTestId('settings-screens')),
    ).toBeTruthy();
    putSettings({ ...on, preferences: { ...on.preferences, experimentalScreens: false } });
    const r = renderRN(<SettingsPageView pageId="devices" />);
    expect(queryHost(r.root, byTestId('settings-screens'))).toBeNull();
    expect(queryHost(r.root, byTestId('settings-tv'))).toBeNull();
  });
});

describe('Linked devices', () => {
  it('folds devices not used for 30 days away, and removes them together', async () => {
    const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
    const stale = (surfaceId: string): LinkedDevice => ({
      surfaceId,
      surfaceKind: 'web',
      label: surfaceId,
      issuedAt: Math.floor(old / 1000),
      lastSeenAt: old,
      status: 'offline',
      lastHeartbeat: null,
      isCurrent: false,
    });
    seedSettings({ devices: [...DEVICES, stale('gone-1'), stale('gone-2')] });
    const r = renderRN(<DevicesList />);
    expect(queryHost(r.root, byTestId('device-gone-1'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('devices-unused-summary')))).toBe('2');
    await actAsync(async () => {
      findHost(r.root, byTestId('devices-unused')).props.onPress();
      await flush();
    });
    expect(findHost(r.root, byTestId('device-gone-1'))).toBeTruthy();
    await actAsync(async () => {
      findHost(r.root, byTestId('devices-remove-unused')).props.onPress();
      await flush();
    });
    expect(api.revoke).toHaveBeenCalledWith('gone-1');
    expect(api.revoke).toHaveBeenCalledWith('gone-2');
  });

  it('is titled Linked and states the push-registration count', () => {
    seedSettings({ devices: DEVICES, push: { tokenCount: 2 } });
    const r = renderRN(<DevicesList />);
    expect(hasText(r.root, 'Linked')).toBe(true);
    expect(hasText(r.root, 'Push')).toBe(true);
    expect(textOf(findHost(r.root, byTestId('push-count')))).toBe('2 registered');
  });

  it('states a zero push count rather than hiding it', () => {
    seedSettings({ devices: DEVICES, push: { tokenCount: 0 } });
    const r = renderRN(<DevicesList />);
    expect(textOf(findHost(r.root, byTestId('push-count')))).toBe('0 registered');
  });

  it('draws each device by name with its subtitle, and offers Revoke only on the others', () => {
    seedSettings({ devices: DEVICES });
    const r = renderRN(<DevicesList />);
    expect(textOf(findHost(r.root, byTestId('device-me')))).toBe('MobileThis device');
    expect(queryHost(r.root, byTestId('device-revoke-me'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('device-desk')))).toBe(
      'DesktopDesktop · seen neverRevoke',
    );
    expect(textOf(findHost(r.root, byTestId('device-tab')))).toBe('Kitchen iPadTabletRevoke');
    const revoke = findHost(r.root, byTestId('device-revoke-desk'));
    expect(textOf(revoke)).toBe('Revoke');
  });

  it('Revoke calls POST /api/auth/revoke with that id, then re-reads the list', async () => {
    seedSettings({ devices: DEVICES });
    vi.mocked(api.settings).mockResolvedValue(
      settingsFixture({ devices: [DEVICES[0]!, DEVICES[2]!] }),
    );
    const r = renderRN(<DevicesList />);
    await actAsync(async () => {
      findHost(r.root, byTestId('device-revoke-desk')).props.onPress();
      await flush();
    });
    expect(api.revoke).toHaveBeenCalledWith('desk');
    expect(api.settings).toHaveBeenCalled();
    expect(queryHost(r.root, byTestId('device-desk'))).toBeNull();
    expect(findHost(r.root, byTestId('device-tab'))).toBeTruthy();
  });

  it('a failed revoke is reported and the row stays', async () => {
    seedSettings({ devices: DEVICES });
    vi.mocked(api.revoke).mockRejectedValue(new Error('HTTP 403'));
    const r = renderRN(<DevicesList />);
    await actAsync(async () => {
      findHost(r.root, byTestId('device-revoke-desk')).props.onPress();
      await flush();
    });
    expect(__getLastAlert()).toEqual({
      title: 'Revoke failed',
      message: 'HTTP 403',
      buttons: undefined,
    });
    expect(api.settings).not.toHaveBeenCalled();
    expect(findHost(r.root, byTestId('device-desk'))).toBeTruthy();
  });

  it('with no devices shows "No linked devices" (and still the push count)', () => {
    seedSettings({ devices: [] });
    const r = renderRN(<DevicesList />);
    expect(textOf(findHost(r.root, byTestId('devices-empty')))).toBe('No linked devices');
    expect(findHost(r.root, byTestId('push-count'))).toBeTruthy();
  });

  it('before settings load: a spinner; on a failed load, the failure with a Retry', async () => {
    putSettings(null, { error: null });
    const r = renderRN(<DevicesList />);
    expect(findHost(r.root, byTestId('devices-loading'))).toBeTruthy();
    await actAsync(() => usePreferencesStore.setState({ error: 'HTTP 502' }));
    expect(textOf(findHost(r.root, byTestId('devices-error')))).toBe(
      'Couldn’t load settings: HTTP 502',
    );
    vi.mocked(api.settings).mockResolvedValue(settingsFixture({ devices: DEVICES }));
    await actAsync(async () => {
      findHost(r.root, byLabel('Retry')).props.onPress();
      await flush();
    });
    expect(findHost(r.root, byTestId('device-desk'))).toBeTruthy();
  });
});

describe('Link a device', () => {
  it('mints a code only when opened, and draws it as a scannable QR plus the nonce', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="devices" />);
    expect(api.surfacePairStart).not.toHaveBeenCalled();
    expect(queryHost(r.root, byTestId('link-device-panel'))).toBeNull();
    await openLink(r);
    expect(api.surfacePairStart).toHaveBeenCalledTimes(1);
    expect(findHost(r.root, byTestId('link-device-panel'))).toBeTruthy();
    // The header action is hidden while the panel is open.
    expect(queryHost(r.root, byTestId('link-device'))).toBeNull();
    const svg = findHost(r.root, byTestId('link-device-qr'));
    const path = svg.findAll((n) => n.type === 'Path')[0]!;
    expect(path.props.d).toBe(qrPath(buildPairingPayload({ nonce: 'n0nce' })).d);
    expect(textOf(findHost(r.root, byTestId('link-device-nonce')))).toBe('n0nce');
    await actAsync(() => findHost(r.root, byTestId('link-device-close')).props.onPress());
    expect(queryHost(r.root, byTestId('link-device-panel'))).toBeNull();
    expect(findHost(r.root, byTestId('link-device'))).toBeTruthy();
  });

  it('draws dark modules on a light ground in either colour scheme', async () => {
    seedSettings();
    const modules = async (): Promise<{ ground: unknown; ink: unknown }> => {
      const r = renderRN(<SettingsPageView pageId="devices" />);
      await openLink(r);
      const svg = findHost(r.root, byTestId('link-device-qr'));
      return {
        ground: svg.findAll((n) => n.type === 'Rect')[0]!.props.fill,
        ink: svg.findAll((n) => n.type === 'Path')[0]!.props.fill,
      };
    };
    const light = await modules();
    __setColorScheme('dark');
    const dark = await modules();
    // The dark theme swaps paper and ink, so the QR swaps which it takes —
    // leaving the same dark-on-light result a scanner reads.
    expect(dark.ground).not.toBe(light.ground);
    expect(dark.ink).not.toBe(light.ink);
    expect(light.ground).not.toBe(light.ink);
  });

  it('shows a loading line until the code arrives', async () => {
    seedSettings();
    vi.mocked(api.surfacePairStart).mockReturnValue(new Promise(() => {}));
    const r = renderRN(<SettingsPageView pageId="devices" />);
    await openLink(r);
    expect(textOf(findHost(r.root, byTestId('link-device-loading')))).toBe(
      'Issuing a pairing code…',
    );
    expect(queryHost(r.root, byTestId('link-device-qr'))).toBeNull();
  });

  it('a mint failure is shown with a Retry, never a decorative image', async () => {
    seedSettings();
    vi.mocked(api.surfacePairStart).mockRejectedValueOnce(new Error('HTTP 500'));
    const r = renderRN(<SettingsPageView pageId="devices" />);
    await openLink(r);
    expect(queryHost(r.root, byTestId('link-device-qr'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('link-device-error')))).toBe(
      'Could not issue a pairing code: HTTP 500',
    );
    await actAsync(async () => {
      findHost(r.root, byLabel('Retry')).props.onPress();
      await flush();
    });
    expect(queryHost(r.root, byTestId('link-device-error'))).toBeNull();
    expect(findHost(r.root, byTestId('link-device-qr'))).toBeTruthy();
  });

  it('re-mints before the five-minute expiry while open, and stops once closed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    seedSettings();
    vi.mocked(api.surfacePairStart)
      .mockResolvedValueOnce({ nonce: 'first', expiresAt: 1 })
      .mockResolvedValueOnce({ nonce: 'second', expiresAt: 2 });
    const r = renderRN(<SettingsPageView pageId="devices" />);
    await openLink(r);
    expect(textOf(findHost(r.root, byTestId('link-device-nonce')))).toBe('first');
    await actAsync(async () => {
      vi.advanceTimersByTime(4.5 * 60 * 1000);
      await flush();
    });
    expect(api.surfacePairStart).toHaveBeenCalledTimes(2);
    expect(textOf(findHost(r.root, byTestId('link-device-nonce')))).toBe('second');
    await actAsync(() => findHost(r.root, byTestId('link-device-close')).props.onPress());
    await actAsync(async () => {
      vi.advanceTimersByTime(10 * 60 * 1000);
      await flush();
    });
    expect(api.surfacePairStart).toHaveBeenCalledTimes(2);
  });

  it('encodes the code the server issued when it issued one', () => {
    expect(buildPairingPayload({ nonce: 'n', uri: 'patch-pair://srv.example.com?nonce=n' })).toBe(
      'patch-pair://srv.example.com?nonce=n',
    );
  });

  it('otherwise gives the way THIS device reaches the server, direct or through a relay', () => {
    setRoute({ kind: 'direct', url: 'https://patch.example.dev/' });
    expect(parsePairingUri(buildPairingPayload({ nonce: 'a b' }))).toEqual({
      nonce: 'a b',
      server: 'https://patch.example.dev',
      relay: null,
    });
    const relay = { url: 'wss://relay.example.com', channel: 'c', serverKey: 'k' };
    setRoute({ kind: 'relay', relay });
    expect(parsePairingUri(buildPairingPayload({ nonce: 'x' })).relay).toEqual(relay);
  });

  it('draws a square module grid', () => {
    const { size, d } = qrPath('patch-pair://h?nonce=1');
    expect(size).toBeGreaterThanOrEqual(21);
    expect(d.startsWith('M')).toBe(true);
  });
});

describe('Voice devices', () => {
  const voiceDevice = (over: Partial<LinkedDevice> = {}): LinkedDevice =>
    ({
      surfaceId: 'vd1',
      surfaceKind: 'voice-device',
      label: 'Office',
      status: 'online',
      isCurrent: false,
      lastHeartbeat: Date.now(),
      lastSeenAt: Date.now(),
      ...over,
    }) as LinkedDevice;

  it('lists the account’s voice devices with their state, each revocable', () => {
    const f = settingsFixture();
    seedSettings({
      devices: [
        ...f.devices,
        voiceDevice(),
        voiceDevice({ surfaceId: 'vd2', label: 'Hall', status: 'offline' }),
        voiceDevice({ surfaceId: 'vd3', label: 'Kitchen', status: 'offline', lastSeenAt: null }),
      ],
    });
    const r = renderRN(<VoiceDevicesRows />);
    expect(findHost(r.root, byTestId('voice-device-vd1'))).toBeTruthy();
    expect(findHost(r.root, byTestId('voice-device-revoke-vd1'))).toBeTruthy();
    expect(textOf(findHost(r.root, byTestId('voice-device-vd1-state')))).toBe('Online');
    expect(textOf(findHost(r.root, byTestId('voice-device-vd2-state')))).toBe('Offline');
    expect(textOf(findHost(r.root, byTestId('voice-device-vd3-state')))).toBe('Waiting for device');
  });

  it('adds a device: listed at once as Waiting for device, with the address and token to give it', async () => {
    const f = settingsFixture();
    seedSettings({ devices: f.devices.filter((d) => d.surfaceKind !== 'voice-device') });
    vi.mocked(api.addDevice).mockResolvedValue({
      surfaceId: 'vd9',
      label: 'Kitchen',
      token: 'DEVICE-TOKEN-xyz',
      serverUrl: 'https://patch.example',
    });
    vi.mocked(api.settings).mockResolvedValue({
      ...f,
      devices: [
        ...f.devices,
        voiceDevice({ surfaceId: 'vd9', label: 'Kitchen', status: 'offline', lastSeenAt: null }),
      ],
    });
    const r = renderRN(<VoiceDevicesRows />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-device-add-open')).props.onPress();
      await flush();
    });
    expect(findHost(r.root, byTestId('voice-device-add-submit')).props.disabled).toBe(true);
    await actAsync(async () =>
      findHost(r.root, byTestId('voice-device-label')).props.onChangeText('Kitchen'),
    );
    expect(api.addDevice).not.toHaveBeenCalled();
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-device-add-submit')).props.onPress();
      await flush();
    });
    expect(api.addDevice).toHaveBeenCalledWith('voice-device', 'Kitchen');
    expect(textOf(findHost(r.root, byTestId('voice-device-token')))).toBe('DEVICE-TOKEN-xyz');
    expect(textOf(findHost(r.root, byTestId('voice-device-server')))).toBe('https://patch.example');
    expect(textOf(findHost(r.root, byTestId('voice-device-vd9-state')))).toBe('Waiting for device');
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-device-add-close')).props.onPress();
      await flush();
    });
    expect(queryHost(r.root, byTestId('voice-device-token'))).toBeNull();
    expect(findHost(r.root, byTestId('voice-device-add-open'))).toBeTruthy();
  });

  it('a phone that reaches the server only through the relay has no address to give, and says so', async () => {
    const f = settingsFixture();
    seedSettings({ devices: f.devices });
    setRoute({ kind: 'relay', relay: { url: 'wss://relay.example', channel: 'c' } } as never);
    vi.mocked(api.addDevice).mockResolvedValue({
      surfaceId: 'vd9',
      label: 'Kitchen',
      token: 'T',
      serverUrl: null,
    });
    const r = renderRN(<VoiceDevicesRows />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-device-add-open')).props.onPress();
      await flush();
    });
    await actAsync(async () =>
      findHost(r.root, byTestId('voice-device-label')).props.onChangeText('Kitchen'),
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-device-add-submit')).props.onPress();
      await flush();
    });
    expect(textOf(findHost(r.root, byTestId('voice-device-add-error')))).toMatch(/relay/);
    expect(queryHost(r.root, byTestId('voice-device-token'))).toBeNull();
  });
});
