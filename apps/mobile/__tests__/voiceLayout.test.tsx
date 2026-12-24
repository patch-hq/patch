// Patch Voice's root layout, Settings and pairing-link hook (spec/07 § Voice-only app).

import { lastFailure } from './helpers/errorTitle';
import React from 'react';
import { Alert } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Application from 'expo-application';
import { encodePairingUri } from '@patch/wire';
import {
  renderRN,
  queryHost,
  findHost,
  byTestId,
  hasText,
  actAsync,
  flush,
} from './testUtils/render';
import {
  routerMock,
  __resetRouterMock,
  __setCurrentRoute,
  __setRootNavigationReady,
} from './stubs/expo-router';
import { __setLastNotificationResponse } from './stubs/expo-notifications';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useChatStore, usePreferencesStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { saveCredential, clearCredential } from '../src/lib/credential';
import { setRoute } from '../src/config';

const spies = vi.hoisted(() => ({
  bootstrap: vi.fn(async () => undefined),
  checkOta: vi.fn(async () => undefined),
  stopOta: vi.fn(),
  stopApk: vi.fn(),
  pairWithCode: vi.fn(),
  deactivate: vi.fn(),
}));
vi.mock('../src/lib/crashReport', () => ({ startCrashCapture: vi.fn() }));
vi.mock('../src/lib/bootstrap', () => ({ bootstrap: spies.bootstrap }));
vi.mock('../src/lib/otaUpdates', () => ({
  checkForOtaUpdate: spies.checkOta,
  startOtaUpdatePolling: () => spies.stopOta,
}));
vi.mock('../src/lib/publishedApk', () => ({ startPublishedApkPolling: () => spies.stopApk }));
vi.mock('../src/lib/apkInstall', () => ({ appName: () => 'Patch Voice' }));
vi.mock('../src/lib/pairing', () => ({ pairWithCode: spies.pairWithCode }));
vi.mock('../src/lib/signOut', () => ({ deactivateThisDevice: spies.deactivate }));
vi.mock('../src/lib/updateSource', () => ({ pointUpdatesAtServer: vi.fn() }));
vi.mock('../src/lib/callSounds', async (orig) => ({
  ...(await orig<object>()),
  preloadCallSounds: vi.fn(async () => undefined),
}));
vi.mock('../src/lib/relayTransport', () => ({ installRelayTransport: vi.fn() }));
vi.mock('../src/components/settings/VersionSection', () => ({ UpdatesStatus: () => null }));

import { VoiceRootLayout } from '../src/voice/VoiceRootLayout';
import { VoiceSettings } from '../src/voice/VoiceSettings';
import { onVoicePaired, takeVoicePairLink } from '../src/voice/pairLink';
import VoiceChatsRoute from '../app/voice/index';
import VoiceCallRoute from '../app/voice/call';
import VoiceSettingsRoute from '../app/voice/settings';
import VoiceFirstRunRoute from '../app/voice/first-run';
import { callWords } from '../src/voice/callWords';
import { voiceChatList } from '../src/voice/chatList';
import { callChatHref } from '../src/lib/appVariant';

const voiceLink = (code: string): string => 'patch-voice://pair?code=' + encodeURIComponent(code);
const directLink = voiceLink(encodePairingUri({ nonce: 'n', server: 'https://s.example' }));

/** The buttons and message of the question a pairing link raised. */
function asked(alert: { mock: { calls: unknown[][] } }) {
  const [title, message, buttons] = alert.mock.calls.at(-1) as [
    string,
    string,
    { text: string; onPress?: () => void }[],
  ];
  return { title, message, buttons };
}

const setId = (id: string): void =>
  (Application as unknown as { __setApplicationId(id: string): void }).__setApplicationId(id);

beforeEach(() => {
  __resetRouterMock();
  __setRootNavigationReady(true);
  __setCurrentRoute(undefined);
  Object.values(spies).forEach((s) => s.mockClear());
  spies.pairWithCode.mockReset();
  spies.deactivate.mockReset();
  setId('dev.patchhq.voice');
  __setLastNotificationResponse(null);
  useVoiceStore.setState({ activeSession: null });
});

describe('VoiceRootLayout', () => {
  it('starts what Patch Voice needs, notes where calls begin, and stops it all on unmount', async () => {
    useChatStore.setState({ chats: { a: { chatId: 'a', lastSeq: 3 } as never } });
    useVoiceStore.setState({
      activeSession: { callId: 'c1', sessionId: '', chatId: 'a', audioUrl: '', startedAt: 5 },
    });
    const r = renderRN(<VoiceRootLayout />);
    await actAsync(flush);
    expect(spies.bootstrap).toHaveBeenCalled();
    expect(spies.checkOta).toHaveBeenCalled();
    await actAsync(async () => {
      useVoiceStore.setState({
        activeSession: { callId: 'c2', sessionId: '', chatId: 'zz', audioUrl: '', startedAt: 9 },
      });
      useVoiceStore.setState({ callLive: 'x' });
    });
    await actAsync(async () => r.unmount());
    expect(spies.stopOta).toHaveBeenCalled();
    expect(spies.stopApk).toHaveBeenCalled();
  });

  it('logs a call-sound warm-up that failed, and carries on', async () => {
    const { preloadCallSounds } = await import('../src/lib/callSounds');
    vi.mocked(preloadCallSounds).mockRejectedValueOnce(new Error('no sounds'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderRN(<VoiceRootLayout />);
    await actAsync(flush);
    expect(log).toHaveBeenCalledWith('call sounds warm-up:', 'no sounds');
    log.mockRestore();
  });

  it('says when it cannot set up its connection', async () => {
    spies.bootstrap.mockRejectedValueOnce(new Error('no route'));
    renderRN(<VoiceRootLayout />);
    await actAsync(flush);
    expect(useUiStore.getState().errors.length).toBeGreaterThan(0);
  });

  it('lands on Chats once a pairing link has paired it', async () => {
    renderRN(<VoiceRootLayout />);
    spies.pairWithCode.mockResolvedValue(undefined);
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    expect(takeVoicePairLink(directLink)).toBe(true);
    await actAsync(async () => asked(alert).buttons[1]!.onPress!());
    await actAsync(flush);
    alert.mockRestore();
    expect(routerMock.replace).toHaveBeenCalledWith('/voice');
  });

  it('sends a screen that is not Patch Voice’s home, and leaves its own alone', async () => {
    saveCredential('jwt');
    setRoute({ kind: 'direct', url: 'https://server.example' });
    __setCurrentRoute('(tabs)/chats');
    renderRN(<VoiceRootLayout />);
    await actAsync(flush);
    expect(routerMock.replace).toHaveBeenCalledWith('/voice');
    routerMock.replace.mockClear();
    __setCurrentRoute('voice/settings');
    renderRN(<VoiceRootLayout />);
    await actAsync(flush);
    expect(routerMock.replace).not.toHaveBeenCalled();
    clearCredential();
  });

  it('shows the call strip on other screens and the call screen’s own panel instead there', async () => {
    useVoiceStore.setState({
      activeSession: { callId: 'c', sessionId: '', chatId: 'a', audioUrl: '', startedAt: 1 },
    });
    __setCurrentRoute('voice/index');
    const chats = renderRN(<VoiceRootLayout />);
    await actAsync(flush);
    expect(queryHost(chats.root, byTestId('call-strip'))).not.toBeNull();
    __setCurrentRoute('voice/call', {});
    const call = renderRN(<VoiceRootLayout />);
    await actAsync(flush);
    expect(queryHost(call.root, byTestId('call-strip'))).toBeNull();
  });

  it('starts on a fresh install, before it has ever had the account’s settings', async () => {
    const { preferences } = usePreferencesStore.getState();
    usePreferencesStore.getState().forget();
    __setCurrentRoute('voice/first-run');
    const r = renderRN(<VoiceRootLayout />);
    await actAsync(flush);
    expect(queryHost(r.root, byTestId('call-strip'))).toBeNull();
    usePreferencesStore.setState({ preferences });
  });

  it('opens Settings for a tapped “ready to install” notification, once', async () => {
    const tap = (id: string, data: unknown) =>
      __setLastNotificationResponse({
        notification: { request: { identifier: id, content: { data } } },
      });
    tap('n1', { kind: 'app-update' });
    const r = renderRN(<VoiceRootLayout />);
    await actAsync(flush);
    expect(routerMock.navigate).toHaveBeenCalledWith('/voice/settings');
    tap('n1', { kind: 'app-update' });
    await actAsync(async () => r.update(<VoiceRootLayout />));
    tap('n2', undefined);
    await actAsync(async () => r.update(<VoiceRootLayout />));
    expect(routerMock.navigate).toHaveBeenCalledTimes(1);
  });
});

describe('pairing links', () => {
  it('ignores a url that is not a Patch Voice link', () => {
    expect(takeVoicePairLink('patch://pair?code=x')).toBe(false);
  });
  it('asks first, naming the server, and Cancel pairs nothing', () => {
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    takeVoicePairLink(directLink);
    const { title, message, buttons } = asked(alert);
    expect(title).toBe('Use this pairing link?');
    expect(message).toBe('A link wants to pair this phone with https://s.example.');
    expect(buttons.map((b) => b.text)).toEqual(['Cancel', 'Pair']);
    buttons[0]!.onPress?.();
    expect(spies.pairWithCode).not.toHaveBeenCalled();
    alert.mockRestore();
  });
  it('names a relay and its key fingerprint', () => {
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    takeVoicePairLink(
      voiceLink(
        encodePairingUri({
          nonce: 'n',
          relay: { url: 'wss://relay.example', channel: 'c', serverKey: 'k' },
        }),
      ),
    );
    expect(asked(alert).message).toMatch(
      /through wss:\/\/relay\.example \(key fingerprint [0-9a-f]{4}( [0-9a-f]{4}){3}\)\.$/,
    );
    alert.mockRestore();
  });
  it('refuses a bad code without asking', () => {
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    useUiStore.setState({ errors: [] });
    expect(takeVoicePairLink(voiceLink('x'))).toBe(true);
    expect(alert).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors).toHaveLength(1);
    alert.mockRestore();
  });
  it('says why a link did not pair, and stops telling a listener that left', async () => {
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const seen = vi.fn();
    const off = onVoicePaired(seen);
    off();
    spies.pairWithCode.mockRejectedValue(new Error('expired'));
    takeVoicePairLink(directLink);
    asked(alert).buttons[1]!.onPress!();
    await actAsync(flush);
    expect(seen).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors.some((t) => JSON.stringify(t).includes('expired'))).toBe(
      true,
    );
    alert.mockRestore();
  });
});

describe('VoiceSettings', () => {
  it('has the server and Sign out, and asks first', async () => {
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    spies.deactivate.mockResolvedValue(null);
    const r = renderRN(<VoiceSettings />);
    expect(queryHost(r.root, byTestId('voice-server'))).not.toBeNull();
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-sign-out')).props.onPress();
      await flush();
    });
    const buttons = alert.mock.calls[0]![2] as { text: string; onPress?: () => void }[];
    expect(buttons.map((b) => b.text)).toEqual(['Cancel', 'Sign out']);
    await actAsync(async () => buttons[1]!.onPress!());
    expect(spies.deactivate).toHaveBeenCalled();
    expect(routerMock.replace).toHaveBeenCalledWith('/voice/first-run');
    expect(alert).toHaveBeenCalledTimes(1);
  });
  it('says when the server would not revoke it', async () => {
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    spies.deactivate.mockResolvedValue('server said no');
    const r = renderRN(<VoiceSettings />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-sign-out')).props.onPress();
      await flush();
    });
    const buttons = alert.mock.calls[0]![2] as { onPress?: () => void }[];
    await actAsync(async () => buttons[1]!.onPress!());
    expect(lastFailure()).toEqual({ title: 'Revoke failed', message: 'server said no' });
    void hasText;
  });
});

describe('the route files', () => {
  it('are the voice screens', () => {
    expect(VoiceChatsRoute).toBeTypeOf('function');
    expect(VoiceCallRoute).toBeTypeOf('function');
    expect(VoiceSettingsRoute).toBeTypeOf('function');
    expect(VoiceFirstRunRoute).toBeTypeOf('function');
  });
});

describe('call words and the call link', () => {
  const base = { seq: 5, at: 100 };
  it('skips what is not a spoken line', () => {
    const t = [
      { kind: 'tool' },
      { kind: 'message', role: 'system', content: 'x', seq: 9 },
      { kind: 'message', role: 'user', content: 'queued', queued: true, seq: 9 },
      { kind: 'message', role: 'user', content: '  ', seq: 9 },
      { kind: 'message', role: 'user', content: 'old', seq: 2 },
      { kind: 'message', role: 'user', content: 'early', messageAt: 50 },
      { kind: 'message', role: 'user', content: 'late', messageAt: 150, localId: 'l1' },
      { kind: 'message', role: 'assistant', content: undefined, seq: 7 },
      { kind: 'message', role: 'assistant', content: 'noid' },
    ] as never;
    expect(callWords(t, base).map((w) => [w.key, w.who])).toEqual([
      ['l1', 'you'],
      ['x-1', 'them'],
    ]);
  });
  it('lists equal times by id, and routes a call by variant', () => {
    const row = (id: string) =>
      ({
        chatId: id,
        status: 'active',
        hidden: false,
        snoozedUntil: null,
        lastUpdated: 1,
      }) as never;
    expect(voiceChatList({ b: row('b'), a: row('a') }).map((r) => r.chatId)).toEqual(['a', 'b']);
    expect(callChatHref('a ')).toBe('/voice/call?chatId=a%20');
    setId('dev.patchhq.app');
    expect(callChatHref('a')).toBe('/chats/a');
  });
});
