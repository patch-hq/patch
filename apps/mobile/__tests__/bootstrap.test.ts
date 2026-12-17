// lib/bootstrap.ts — app-wide bootstrap (spec/11/12/15). NO FALLBACK: a
// missing credential short-circuits (the auth gate redirects to /pair);
// push / callkeep failures are surfaced as banners but
// must not abort bootstrap; the cold-start chat/folder fetches are
// independently best-effort.
//
// `_booted` is module-level, so every test needs a fresh module instance —
// each test resetModules()s and re-imports bootstrap.ts AND every module it
// reads mutable state from (credential store, chat/folder/ui/voice stores,
// the mocked api) so assertions land on the same instances bootstrap.ts used.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { toastText } from './helpers/errorTitle';

const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

const apiMocks = {
  me: vi.fn(),
  listChats: vi.fn(async () => ({ chats: [] })),
  folders: vi.fn(async () => ({ hosts: [] })),
  settings: vi.fn(),
};
vi.mock('../src/api/rest', () => ({ api: apiMocks }));

const wsMock = {
  connect: vi.fn(),
  send: vi.fn(),
  safeSend: vi.fn(),
  requestHistory: vi.fn(),
  reportFocus: vi.fn(),
  restoreFromCache: vi.fn(),
};
vi.mock('../src/api/ws', () => ({
  getWs: () => wsMock,
  resetWs: vi.fn(),
}));

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  apiMocks.listChats.mockResolvedValue({ chats: [] });
  apiMocks.folders.mockResolvedValue({ hosts: [] });
  // The MMKV stub persists by id across resetModules() (matching real MMKV's
  // disk-backed persistence) — clear it so each test starts with no saved
  // credential, matching a fresh install.
  const { __clearAllMmkv } = await import('./stubs/mmkv');
  __clearAllMmkv();
});

describe('expoExtra', () => {
  it('reads a key out of Constants.expoConfig.extra', async () => {
    const { expoExtra } = await import('../src/lib/bootstrap');
    expect(expoExtra('sample')).toBe('value');
  });

  it('returns undefined for a missing key', async () => {
    const { expoExtra } = await import('../src/lib/bootstrap');
    expect(expoExtra('nope')).toBeUndefined();
  });

  it('falls back to {} when expoConfig itself is missing (no crash)', async () => {
    vi.doMock('expo-constants', () => ({ default: {} }));
    const { expoExtra } = await import('../src/lib/bootstrap');
    expect(expoExtra('anything')).toBeUndefined();
  });
});

describe('bootstrap()', () => {
  it('returns early (no WS connect) when there is no saved credential', async () => {
    const { bootstrap } = await import('../src/lib/bootstrap');
    await bootstrap();
    expect(wsMock.connect).not.toHaveBeenCalled();
  });

  it('connects the WS, hydrates chats + folders when credentialed', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    apiMocks.listChats.mockResolvedValue({
      chats: [
        {
          chatId: 'c1',
          name: 'One',
          folder: '~/x',
          chatStatus: { state: 'idle', since: 0 },
          status: 'active',
          pinned: false,
          pinnedAt: null,
          lastUpdated: 1,
        },
      ],
    });
    // `GET /api/folders` is grouped BY HOST (spec/04 § Folders) — a flat
    // union would make two hosts' identical paths indistinguishable.
    apiMocks.folders.mockResolvedValue({
      hosts: [{ hostId: 'd1', roots: ['~/x'], recent: ['~/y'] }],
    });
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useChatStore } = await import('../src/stores/chatStore');
    const { useFolderStore } = await import('../src/stores/folderStore');
    await bootstrap();
    expect(wsMock.connect).toHaveBeenCalled();
    expect(useChatStore.getState().chats['c1']).toBeDefined();
    expect(useFolderStore.getState().foldersFor('d1')).toEqual(['~/x', '~/y']);
  });

  it('is idempotent — a second call does nothing further', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    const { bootstrap } = await import('../src/lib/bootstrap');
    await bootstrap();
    await bootstrap();
    expect(wsMock.connect).toHaveBeenCalledTimes(1);
  });

  it('surfaces a push-init failure as a banner but still boots', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    vi.doMock('../src/lib/push', () => ({
      resetPush: vi.fn(),
      initPush: vi.fn(async () => {
        throw new Error('push boom');
      }),
    }));
    const { bootstrap } = await import('../src/lib/bootstrap');
    await bootstrap();
    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith('push init:', 'push boom'));
  });

  it('surfaces a callkeep-init failure as a banner but still boots', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    vi.doMock('../src/lib/callkeep', () => ({
      initCallKeep: vi.fn(async () => {
        throw new Error('callkeep boom');
      }),
      showIncomingCall: vi.fn(),
    }));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useUiStore } = await import('../src/stores/uiStore');
    await bootstrap();
    await vi.waitFor(() =>
      expect(useUiStore.getState().errors.some((e) => toastText(e).includes('Call failed'))).toBe(
        true,
      ),
    );
  });

  it('surfaces a listChats failure as a banner but still boots (folders still fetched)', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    apiMocks.listChats.mockRejectedValue(new Error('chats boom'));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useUiStore } = await import('../src/stores/uiStore');
    const { useFolderStore } = await import('../src/stores/folderStore');
    await bootstrap();
    expect(
      useUiStore.getState().errors.some((e) => toastText(e).includes('Couldn’t load chats')),
    ).toBe(true);
    expect(useFolderStore.getState().byHost).toEqual({});
  });

  it('surfaces a folders failure as a banner but still boots', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    apiMocks.folders.mockRejectedValue(new Error('folders boom'));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useUiStore } = await import('../src/stores/uiStore');
    await bootstrap();
    expect(
      useUiStore.getState().errors.some((e) => toastText(e).includes('Couldn’t load projects')),
    ).toBe(true);
  });

  it('bridges a new incoming call into CallKeep via the voice-store subscription', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    const showIncomingCall = vi.fn();
    vi.doMock('../src/lib/callkeep', () => ({
      initCallKeep: vi.fn(async () => undefined),
      showIncomingCall,
    }));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useVoiceStore } = await import('../src/stores/voiceStore');
    await bootstrap();
    useVoiceStore.getState().setIncoming({
      callId: 'call1',
      chatId: 'chat1',
      message: undefined,
      receivedAt: Date.now(),
    });
    expect(showIncomingCall).toHaveBeenCalledWith(
      expect.objectContaining({ callId: 'call1', chatId: 'chat1' }),
    );
  });

  it('bootstrapping again after a teardown (re-pair) bridges an incoming call once, not twice', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    const showIncomingCall = vi.fn();
    vi.doMock('../src/lib/callkeep', () => ({
      initCallKeep: vi.fn(async () => undefined),
      showIncomingCall,
    }));
    const { bootstrap, teardown } = await import('../src/lib/bootstrap');
    const { useVoiceStore } = await import('../src/stores/voiceStore');
    await bootstrap();
    teardown();
    await bootstrap();
    useVoiceStore.getState().setIncoming({
      callId: 'call1',
      chatId: 'chat1',
      message: undefined,
      receivedAt: Date.now(),
    });
    expect(showIncomingCall).toHaveBeenCalledTimes(1);
  });

  it('a showIncomingCall failure from the bridge is surfaced as a banner', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    vi.doMock('../src/lib/callkeep', () => ({
      initCallKeep: vi.fn(async () => undefined),
      showIncomingCall: vi.fn(() => {
        throw new Error('callkeep not ready');
      }),
    }));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useVoiceStore } = await import('../src/stores/voiceStore');
    const { useUiStore } = await import('../src/stores/uiStore');
    await bootstrap();
    useVoiceStore.getState().setIncoming({
      callId: 'call1',
      chatId: 'chat1',
      message: undefined,
      receivedAt: Date.now(),
    });
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('Call failed'))).toBe(
      true,
    );
  });

  it('does not re-trigger the CallKeep bridge when incomingCall is unchanged', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    const showIncomingCall = vi.fn();
    vi.doMock('../src/lib/callkeep', () => ({
      initCallKeep: vi.fn(async () => undefined),
      showIncomingCall,
    }));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useVoiceStore } = await import('../src/stores/voiceStore');
    await bootstrap();
    const call = { callId: 'call1', chatId: 'chat1', message: undefined, receivedAt: Date.now() };
    useVoiceStore.getState().setIncoming(call);
    expect(showIncomingCall).toHaveBeenCalledTimes(1);
    // Re-set to the exact same object reference (e.g. an unrelated field in
    // the store changes) — must not fire again.
    useVoiceStore.setState({ incomingCall: call });
    expect(showIncomingCall).toHaveBeenCalledTimes(1);
  });
});

describe('teardown()', () => {
  it('resets the WS and allows bootstrap() to run again', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    const { bootstrap, teardown } = await import('../src/lib/bootstrap');
    await bootstrap();
    expect(wsMock.connect).toHaveBeenCalledTimes(1);
    teardown();
    await bootstrap();
    expect(wsMock.connect).toHaveBeenCalledTimes(2);
  });
});

describe('teardown() — the next account starts from nothing', () => {
  it("forgets the previous account's cached address word and voice config", async () => {
    apiMocks.settings.mockResolvedValue({
      preferences: {
        addressWord: 'jarvis',
        voiceConfig: { call: 'engine-a' },
        suppressProviderSwitchWarning: true,
        providerContextVerbosity: 'full',
      },
    });
    const prefs = await import('../src/lib/preferences');
    const { useSettingsStore } = await import('../src/stores/settingsStore');
    const { teardown } = await import('../src/lib/bootstrap');
    await prefs.loadPreferences();
    await useSettingsStore.getState().load();
    expect(prefs.addressWordOrNull()).toBe('jarvis');
    expect(useSettingsStore.getState().data).not.toBeNull();

    teardown();

    expect(useSettingsStore.getState().data).toBeNull();
    expect(prefs.addressWordOrNull()).toBeNull();
    expect(prefs.voiceConfigOrNull()).toBeNull();
  });
});

it('does not start network services with a saved credential but no server route', async () => {
  const { saveCredential } = await import('../src/lib/credential');
  const { clearRoute } = await import('../src/config');
  const { bootstrap } = await import('../src/lib/bootstrap');
  saveCredential('a.b.c');
  clearRoute();
  await bootstrap();
  expect(wsMock.connect).not.toHaveBeenCalled();
  expect(apiMocks.listChats).not.toHaveBeenCalled();
});

describe('bootstrap() in Patch Voice', () => {
  const asVoice = async () => {
    const App = (await import('expo-application')) as unknown as {
      __setApplicationId(id: string): void;
    };
    App.__setApplicationId('dev.patchhq.voice');
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
  };
  afterEach(async () => {
    (
      (await import('expo-application')) as unknown as { __setApplicationId(id: string): void }
    ).__setApplicationId('dev.patchhq.app');
  });

  it('connects, loads the settings and lists the chats — and nothing else', async () => {
    await asVoice();
    apiMocks.settings.mockResolvedValue({ preferences: {}, devices: [] });
    apiMocks.listChats.mockResolvedValue({ chats: [] });
    const { bootstrap } = await import('../src/lib/bootstrap');
    await bootstrap();
    await vi.waitFor(() => expect(apiMocks.settings).toHaveBeenCalled());
    expect(wsMock.connect).toHaveBeenCalled();
    expect(apiMocks.listChats).toHaveBeenCalled();
    expect(apiMocks.folders).not.toHaveBeenCalled();
    await bootstrap();
    expect(apiMocks.listChats).toHaveBeenCalledTimes(1);
  });

  it('aims at the account address once the settings are in, then lists the chats from there', async () => {
    await asVoice();
    const { setRoute, getRoute } = await import('../src/config');
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    apiMocks.settings.mockResolvedValue({
      preferences: { voiceAppAddress: 'https://voice.example' },
      devices: [],
    });
    apiMocks.listChats.mockImplementation(async () => {
      expect(getRoute()).toEqual({ kind: 'direct', url: 'https://voice.example' });
      return { chats: [] };
    });
    const { bootstrap } = await import('../src/lib/bootstrap');
    await bootstrap();
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://voice.example' });
    expect(apiMocks.listChats).toHaveBeenCalledTimes(1);
  });

  it('says when the chats or the settings could not be loaded', async () => {
    await asVoice();
    apiMocks.settings.mockRejectedValue(new Error('settings down'));
    apiMocks.listChats.mockRejectedValue(new Error('chats down'));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useUiStore } = await import('../src/stores/uiStore');
    await bootstrap();
    await vi.waitFor(() => expect(useUiStore.getState().errors.length).toBe(2));
  });
});
