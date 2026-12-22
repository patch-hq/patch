// The account's time zone against this phone's (spec/15 § Time zone): the
// first surface sets it, a phone somewhere else offers to switch, and "Not now"
// holds for that zone until the phone moves to another.

import { requirePreferences } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  actSync,
  actAsync,
  flush,
  hasText,
  queryHost,
  findHost,
  byTestId,
} from './testUtils/render';
import { __clearAllMmkv } from './stubs/mmkv';
import { api } from '../src/api/rest';
import { TimeZoneOffer } from '../src/components/TimeZoneOffer';
import { settingsFixture, putSettings } from './testUtils/settingsFixtures';
import { __setSafeAreaInsets } from './stubs/safe-area-context';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

let deviceZone = 'Europe/London';
vi.mock('@patch/wire', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@patch/wire')>()),
  runtimeTimeZone: () => deviceZone,
}));
mockClientApi({ settings: vi.fn(), setPreferences: vi.fn(), me: vi.fn() });
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));

function account(timezone: string): void {
  const fixture = settingsFixture();
  putSettings({ ...fixture, preferences: { ...fixture.preferences, timezone } });
}
const offerNode = (root: Parameters<typeof queryHost>[0]) =>
  queryHost(root, byTestId('timezone-offer'));

beforeEach(() => {
  __clearAllMmkv();
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({
      preferences: { ...requirePreferences(), ...patch },
    }));
  vi.mocked(api.me).mockReset().mockRejectedValue(new Error('offline'));
});

describe('TimeZoneOffer', () => {
  it('first run: no zone set, so this phone sets its own without asking', async () => {
    deviceZone = 'Europe/London';
    account('');
    const view = renderRN(<TimeZoneOffer />);
    await actAsync(flush);
    expect(api.setPreferences).toHaveBeenCalledWith({ timezone: 'Europe/London' });
    expect(offerNode(view.root)).toBeNull();
  });

  it('a phone in the account zone shows nothing', () => {
    deviceZone = 'Europe/London';
    account('Europe/London');
    const view = renderRN(<TimeZoneOffer />);
    expect(offerNode(view.root)).toBeNull();
    expect(api.setPreferences).not.toHaveBeenCalled();
  });

  it('a phone in another zone offers it, and Update makes it the account zone', async () => {
    deviceZone = 'Europe/Paris';
    account('Europe/London');
    const view = renderRN(<TimeZoneOffer />);
    expect(hasText(view.root, 'Your phone is on Europe/Paris. Use that for Patch?')).toBe(true);
    await actAsync(async () => {
      findHost(view.root, byTestId('timezone-offer-update')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ timezone: 'Europe/Paris' });
    expect(offerNode(view.root)).toBeNull();
  });

  it('sits clear of the tab bar and the system navigation bar: at the top, below the status bar', () => {
    __setSafeAreaInsets({ top: 24, bottom: 48 });
    deviceZone = 'Europe/Paris';
    account('Europe/London');
    const view = renderRN(<TimeZoneOffer />);
    const style = findHost(view.root, byTestId('timezone-offer')).props.style as Record<
      string,
      unknown
    >;
    expect(style.bottom).toBeUndefined();
    expect(style.top as number).toBeGreaterThanOrEqual(24);
  });

  it('Not now is remembered for that zone, and asked again when the zone changes', () => {
    deviceZone = 'Europe/Paris';
    account('Europe/London');
    const first = renderRN(<TimeZoneOffer />);
    actSync(() => findHost(first.root, byTestId('timezone-offer-not-now')).props.onPress());
    expect(offerNode(first.root)).toBeNull();
    expect(api.setPreferences).not.toHaveBeenCalled();
    first.unmount();

    expect(offerNode(renderRN(<TimeZoneOffer />).root)).toBeNull();

    deviceZone = 'Asia/Tokyo';
    const moved = renderRN(<TimeZoneOffer />);
    expect(hasText(moved.root, 'Your phone is on Asia/Tokyo. Use that for Patch?')).toBe(true);
  });
});

describe('Settings → Account time zone', () => {
  it('shows the account zone and writes the one picked from the list', async () => {
    account('Europe/London');
    const view = renderRN(<SettingsPageView pageId="account" />);
    expect(hasText(findHost(view.root, byTestId('timezone-select')), 'Europe/London')).toBe(true);
    actSync(() => findHost(view.root, byTestId('timezone-select')).props.onPress());
    await actAsync(async () => {
      findHost(view.root, byTestId('timezone-select-option-America/New_York')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ timezone: 'America/New_York' });
  });

  it('an unset zone reads Not set', () => {
    account('');
    const view = renderRN(<SettingsPageView pageId="account" />);
    expect(hasText(findHost(view.root, byTestId('timezone-select')), 'Not set')).toBe(true);
  });
});
