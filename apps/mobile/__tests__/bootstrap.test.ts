// lib/bootstrap.ts — app-wide bootstrap (spec/11/12/15). NO FALLBACK: a
// missing credential short-circuits (the auth gate redirects to /pair);
// push and native-ring failures are surfaced as banners but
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

const wsMock = {
  connect: vi.fn(),
  send: vi.fn(),
  safeSend: vi.fn(),
  requestHistory: vi.fn(),
};
vi.mock('../src/api/ws', () => ({
  getWs: () => wsMock,
  resetWs: vi.fn(),
}));

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  await import('../src/clientPlatform');
  (await import('./testUtils/mockClientApi')).mockClientApi(apiMocks);
  apiMocks.listChats.mockResolvedValue({ chats: [] });
  apiMocks.folders.mockResolvedValue({ hosts: [] });
  // The MMKV stub persists by id across resetModules() (matching real MMKV's
  // disk-backed persistence) — clear it so each test starts with no saved
  // credential, matching a fresh install.
  const { __clearAllMmkv } = await import('./stubs/mmkv');
  __clearAllMmkv();
});

// Mocks a test sets with doMock outlast resetModules: drop them.
afterEach(() => {
  vi.doUnmock('../src/lib/permissionGate');
  vi.doUnmock('../src/lib/ringModule');
  vi.doUnmock('../src/lib/preferences');
  vi.doUnmock('../src/lib/dictationSession');
  vi.doUnmock('../src/lib/push');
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
    const { useChatStore } = await import('@patch/client');
    const { useFolderStore } = await import('../src/stores/folderStore');
    await bootstrap();
    expect(wsMock.connect).toHaveBeenCalled();
    expect(useChatStore.getState().chats['c1']).toBeDefined();
    await vi.waitFor(() =>
      expect(useFolderStore.getState().foldersFor('d1')).toEqual(['~/x', '~/y']),
    );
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

  it('a recording that cannot be taken up is said, and push still sets up', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    const initPush = vi.fn(async () => undefined);
    vi.doMock('../src/lib/push', () => ({ resetPush: vi.fn(), initPush }));
    vi.doMock('../src/lib/dictationSession', () => ({
      resumeRecordings: vi.fn(async () => {
        throw new Error('the recordings folder cannot be read');
      }),
    }));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useUiStore } = await import('../src/stores/uiStore');
    await bootstrap();
    expect(initPush).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(
        useUiStore.getState().errors.some((e) => toastText(e).includes('Recording failed')),
      ).toBe(true),
    );
  });

  it('surfaces a native-ring start failure as a banner but still boots', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    vi.doMock('../src/lib/incomingRing', () => ({
      startIncomingRing: vi.fn(() => {
        throw new Error('ring module missing');
      }),
    }));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useUiStore } = await import('../src/stores/uiStore');
    await bootstrap();
    expect(useUiStore.getState().errors.some((e) => toastText(e).includes('Call failed'))).toBe(
      true,
    );
  });

  it('surfaces a listChats failure as a banner but still boots (folders still fetched)', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    apiMocks.listChats.mockRejectedValue(new Error('chats boom'));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useUiStore } = await import('../src/stores/uiStore');
    const { useFolderStore } = await import('../src/stores/folderStore');
    // A refusal is reported only when there is no roster to show, and the store opens from the device's
    // cached roster. The previous test's debounced cache write can land after beforeEach cleared it, so
    // start from an empty roster rather than from whatever that write left.
    const { useChatStore } = await import('@patch/client');
    useChatStore.getState().hydrate([]);
    await bootstrap();
    await vi.waitFor(
      () =>
        expect(
          useUiStore.getState().errors.some((e) => toastText(e).includes('Couldn’t load chats')),
        ).toBe(true),
      { timeout: 5000 },
    );
    expect(useFolderStore.getState().byHost).toEqual({});
  });

  it('a refused folders read raises no banner and still boots', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    apiMocks.folders.mockRejectedValue(new Error('folders boom'));
    const { bootstrap } = await import('../src/lib/bootstrap');
    const { useUiStore } = await import('../src/stores/uiStore');
    await bootstrap();
    expect(
      useUiStore.getState().errors.some((e) => toastText(e).includes('Couldn’t load projects')),
    ).toBe(false);
  });

  it('starts the native ring once the chat list is in', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    const startIncomingRing = vi.fn(() => () => undefined);
    vi.doMock('../src/lib/incomingRing', () => ({ startIncomingRing }));
    const { bootstrap } = await import('../src/lib/bootstrap');
    await bootstrap();
    expect(startIncomingRing).toHaveBeenCalledTimes(1);
    expect(apiMocks.listChats).toHaveBeenCalled();
  });

  it('bootstrapping again after a teardown (re-pair) leaves one ring bridge, not two', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    const stops: ReturnType<typeof vi.fn>[] = [];
    const startIncomingRing = vi.fn(() => {
      const stop = vi.fn();
      stops.push(stop);
      return stop;
    });
    vi.doMock('../src/lib/incomingRing', () => ({ startIncomingRing }));
    const { bootstrap, teardown } = await import('../src/lib/bootstrap');
    await bootstrap();
    teardown();
    await bootstrap();
    expect(startIncomingRing).toHaveBeenCalledTimes(2);
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(stops[1]).not.toHaveBeenCalled();
  });

  it('asks for no permission on open, even with agent calls on and no full-screen ringing (spec/15 § Ringing full screen)', async () => {
    const { saveCredential } = await import('../src/lib/credential');
    saveCredential('a.b.c');
    const ensurePermission = vi.fn(async () => true);
    vi.doMock('../src/lib/permissionGate', () => ({ ensurePermission }));
    vi.doMock('../src/lib/ringModule', () => ({ canRingFullScreen: async () => false }));
    const loadPreferences = vi.fn(async () => ({ agentsCanCall: true }));
    vi.doMock('../src/lib/preferences', () => ({ loadPreferences }));
    const { bootstrap } = await import('../src/lib/bootstrap');
    await bootstrap();
    await vi.waitFor(() => expect(loadPreferences).toHaveBeenCalled());
    expect(ensurePermission).not.toHaveBeenCalled();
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

describe('leaveAccount() — the next account starts from nothing', () => {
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
    const { usePreferencesStore, addressWordOrNull } = await import('@patch/client');
    const { leaveAccount } = await import('../src/lib/accountData');
    await prefs.loadPreferences();
    expect(addressWordOrNull()).toBe('jarvis');
    expect(usePreferencesStore.getState().preferences).not.toBeNull();

    await leaveAccount();

    expect(usePreferencesStore.getState().preferences).toBeNull();
    expect(addressWordOrNull()).toBeNull();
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
