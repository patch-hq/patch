// Settings → Voice calls → Voice-only app (spec/07 § Voice-only app → Setting it up).

import { usePreferencesStore } from '@patch/client';
import type { LinkedDevice } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Linking } from 'react-native';
import { parsePairingUri } from '@patch/wire';
import {
  VoiceOnlyAppSection,
  lastUsed,
  voiceAppSetupLink,
  VOICE_APK_PATH,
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
import { parseVoicePairLink } from '../src/lib/voiceLink';
import { seedSettings, settingsFixture } from './testUtils/settingsFixtures';
import { __getLinkingOpenedUrls, __resetLinkingOpenedUrls } from './stubs/react-native';
import { mockClientApi } from './testUtils/mockClientApi';

mockClientApi({
  settings: vi.fn(),
  revoke: vi.fn(),
  surfacePairStart: vi.fn(),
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
  vi.mocked(api.surfacePairStart).mockReset().mockResolvedValue({
    nonce: 'n0nce',
    expiresAt: 1,
    uri: 'patch-pair://server.example?nonce=n0nce',
  });
  __resetLinkingOpenedUrls();
  setRoute({ kind: 'direct', url: 'https://server.example' });
  usePreferencesStore.getState()._reset();
});

describe('the pairing link', () => {
  const issued = { nonce: 'n1', uri: 'patch-pair://server.example?nonce=n1' };
  it("carries the server's own code when the account sets no address", () => {
    const code = parseVoicePairLink(voiceAppSetupLink(issued, ''))!;
    expect(parsePairingUri(code)).toMatchObject({ nonce: 'n1', server: 'https://server.example' });
  });
  it('carries the Voice-only app address when there is one', () => {
    const code = parseVoicePairLink(voiceAppSetupLink(issued, ' https://voice.example '))!;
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

  it('Set up on this phone opens Patch Voice with a pairing link', async () => {
    seedSettings();
    const r = renderRN(<VoiceOnlyAppSection />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-app-setup')).props.onPress();
      await flush();
    });
    const [url] = __getLinkingOpenedUrls();
    expect(url).toMatch(/^patch-voice:\/\/pair\?code=/);
    expect(queryHost(r.root, byTestId('voice-app-missing'))).toBeNull();
  });

  it('says Patch Voice is not installed, and offers the APK', async () => {
    seedSettings();
    const spy = vi
      .spyOn(Linking, 'openURL')
      .mockRejectedValueOnce(new Error('Unable to open URL: patch-voice://'));
    const r = renderRN(<VoiceOnlyAppSection />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-app-setup')).props.onPress();
      await flush();
    });
    expect(textOf(findHost(r.root, byTestId('voice-app-missing')))).toContain(
      'Patch Voice is not installed',
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-app-download')).props.onPress();
      await flush();
    });
    expect(spy).toHaveBeenLastCalledWith(`https://server.example${VOICE_APK_PATH}`);
    spy.mockRestore();
  });

  it('shows another failure as itself', async () => {
    seedSettings();
    vi.mocked(api.surfacePairStart).mockRejectedValueOnce(new Error('boom'));
    const r = renderRN(<VoiceOnlyAppSection />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-app-setup')).props.onPress();
      await flush();
    });
    expect(textOf(findHost(r.root, byTestId('voice-app-error')))).toBe('boom');
  });
});
