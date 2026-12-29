// Settings → Voice calls → Voice-only app (spec/07 § Voice-only app → Setting it up).

import type { LinkedDevice } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { parsePairingUri } from '@patch/wire';
import {
  VoiceOnlyAppSection,
  lastUsed,
  voiceAppPairingCode,
} from '../src/components/settings/VoiceOnlyAppSection';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { setRoute } from '../src/config';
import { seedSettings, settingsFixture } from './testUtils/settingsFixtures';
import { __getLinkingOpenedUrls, __resetLinkingOpenedUrls } from './stubs/react-native';
import * as FileSystem from './stubs/expo-file-system';
import { mockClientApi } from './testUtils/mockClientApi';
import {
  fakeApkInstaller,
  forgedRelease,
  serveRelease,
  signedRelease,
} from './helpers/signedRelease';

vi.mock('@patch/auth/release', async () =>
  (await import('./helpers/signedRelease')).trustTestKey(),
);
vi.mock('../src/lib/buildInfo', () => ({ mobileBuildInfo: () => ({ version: '1.2.2' }) }));

const handToVoiceApp = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/voiceHandover', async (orig) => ({
  ...(await orig<object>()),
  handToVoiceApp,
}));

mockClientApi({
  settings: vi.fn(),
  revoke: vi.fn(),
  voiceAppPairStart: vi.fn(),
  setPreferences: vi.fn(),
});

const voiceDevice: LinkedDevice = {
  surfaceId: 'v1',
  surfaceKind: 'voice-app',
  label: 'Pixel 10',
  issuedAt: 1,
  status: 'offline',
  lastHeartbeat: Date.now(),
  lastSeenAt: null,
  isCurrent: false,
};

beforeEach(() => {
  vi.mocked(api.revoke).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.voiceAppPairStart).mockReset().mockResolvedValue({
    nonce: 'n0nce',
    expiresAt: 1,
    uri: 'patch-pair://server.example?nonce=n0nce',
  });
  handToVoiceApp.mockReset().mockResolvedValue(undefined);
  __resetLinkingOpenedUrls();
  setRoute({ kind: 'direct', url: 'https://server.example' });
  FileSystem.__resetDownloads();
  vi.unstubAllGlobals();
});

describe('the pairing code', () => {
  const issued = { nonce: 'n1', uri: 'patch-pair://server.example?nonce=n1' };
  it("carries the server's own code when the account sets no address", () => {
    const code = voiceAppPairingCode(issued, '');
    expect(parsePairingUri(code)).toMatchObject({ nonce: 'n1', server: 'https://server.example' });
  });
  it('carries the Voice-only app address when there is one', () => {
    const code = voiceAppPairingCode(issued, ' https://voice.example ');
    expect(parsePairingUri(code)).toMatchObject({ nonce: 'n1', server: 'https://voice.example' });
  });
  it('says when it was last used', () => {
    expect(lastUsed({ lastHeartbeat: null, lastSeenAt: null })).toBe('Not used yet');
    expect(lastUsed(voiceDevice)).toMatch(/^Last used /);
  });
});

describe('VoiceOnlyAppSection', () => {
  it('lists each paired Patch Voice with Revoke, and the address field', async () => {
    seedSettings({ devices: [voiceDevice] });
    const r = renderRN(<VoiceOnlyAppSection />);
    expect(textOf(findHost(r.root, byTestId('voice-app-v1')))).toContain('Pixel 10');
    expect(textOf(findHost(r.root, byTestId('voice-app-v1-state')))).toBe('Paired');
    expect(findHost(r.root, byTestId('voice-app-address'))).toBeTruthy();
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-app-revoke-v1')).props.onPress();
      await flush();
    });
    expect(api.revoke).toHaveBeenCalledWith('v1');
  });

  it('writes the address to the shared settings when it is left', async () => {
    seedSettings();
    vi.mocked(api.setPreferences).mockResolvedValue({
      preferences: settingsFixture().preferences,
    } as never);
    const r = renderRN(<VoiceOnlyAppSection />);
    const field = findHost(r.root, byTestId('voice-app-address'));
    await actAsync(async () => {
      field.props.onChangeText('https://voice.example');
      await flush();
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-app-address')).props.onBlur();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ voiceAppAddress: 'https://voice.example' });
  });

  it('Set up on this phone hands the code to Patch Voice and to no link', async () => {
    seedSettings();
    const r = renderRN(<VoiceOnlyAppSection />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-app-setup')).props.onPress();
      await flush();
    });
    expect(handToVoiceApp).toHaveBeenCalledWith('patch-pair://server.example?nonce=n0nce');
    expect(__getLinkingOpenedUrls()).toEqual([]);
    expect(queryHost(r.root, byTestId('voice-app-missing'))).toBeNull();
  });

  describe('when Patch Voice is not installed', () => {
    const APK = 'the real apk';
    const release = (version: string, sign = signedRelease) =>
      sign(version, { [`patch-voice-${version}.apk`]: APK });

    /** Press Set up, then Install, with the server publishing `published`. */
    async function install(published: ReturnType<typeof signedRelease> | null, bytes = APK) {
      seedSettings();
      const installer = fakeApkInstaller();
      installer.served.bytes = bytes;
      serveRelease({ runtimeVersion: 'any' }, published);
      handToVoiceApp.mockRejectedValueOnce(
        Object.assign(new Error('Patch Voice is not installed'), { code: 'voice_app_missing' }),
      );
      const r = renderRN(<VoiceOnlyAppSection />);
      for (const button of ['voice-app-setup', 'voice-app-install']) {
        await actAsync(async () => {
          findHost(r.root, byTestId(button)).props.onPress();
          await flush();
        });
      }
      await actAsync(flush);
      return { r, installer };
    }

    it('installs the APK the signed release names, as Patch Voice alone, then hands over', async () => {
      const { r, installer } = await install(release('1.2.3'));
      expect(installer.installs).toEqual(['file:///cache/patch-voice-1.2.3.apk']);
      expect(installer.installedAs).toEqual(['dev.patchhq.voice']);
      expect(handToVoiceApp).toHaveBeenCalledTimes(2);
      expect(queryHost(r.root, byTestId('voice-app-missing'))).toBeNull();
      expect(__getLinkingOpenedUrls()).toEqual([]);
    });

    it('installs nothing when the server sends other bytes', async () => {
      const { installer } = await install(release('1.2.3'), 'an app of the server’s choosing');
      expect(installer.installs).toEqual([]);
    });

    it.each([
      ['unsigned', null, /no signed release/],
      ['signed by another key', release('1.2.3', forgedRelease), /not signed by the Patch release/],
      ['older than this app', release('1.2.1'), /older than this app/],
    ])('downloads nothing when the release is %s', async (_, published, why) => {
      const { r } = await install(published);
      expect(FileSystem.__downloads).toEqual([]);
      expect(textOf(findHost(r.root, byTestId('voice-app-error')))).toMatch(why);
    });
  });

  it('shows another failure as itself', async () => {
    seedSettings();
    vi.mocked(api.voiceAppPairStart).mockRejectedValueOnce(new Error('boom'));
    const r = renderRN(<VoiceOnlyAppSection />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-app-setup')).props.onPress();
      await flush();
    });
    expect(textOf(findHost(r.root, byTestId('voice-app-error')))).toBe('boom');
  });
});
