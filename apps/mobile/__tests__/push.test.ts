// lib/push.ts — Expo push registration (spec/09). NO FALLBACK: a denied
// permission or empty token throws. Exercises the full happy path,
// both throw branches, the foreground/backgrounded notification-handler
// policy, and the received/token-rotation listeners.
//
// push.ts guards on a module-level `_registered` flag, so each test needs a
// FRESH module instance (vi.resetModules) — and, because resetModules also
// gives a fresh instance of every module push.ts imports (the notifications
// stub, the mocked api/rest), each test re-imports those dynamically too and
// asserts against THAT instance, not a stale top-level one.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

vi.mock('../src/api/rest', () => ({
  api: { pushRegister: vi.fn(async () => undefined), pushUnregister: vi.fn(async () => undefined) },
}));

const syncReadySurfaces = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../src/lib/ready/readySurfaces', () => ({ syncReadySurfaces }));

beforeEach(async () => {
  syncReadySurfaces.mockClear();
  vi.resetModules();
  await import('../src/clientPlatform');
});

describe('initPush — happy path', () => {
  it('the main app on Android says it rings an agent call and a timer natively; Patch Voice does not', async () => {
    const rn = await import('react-native');
    rn.Platform.OS = 'android';
    try {
      const { api } = await import('../src/api/rest');
      const { initPush } = await import('../src/lib/push');
      await initPush();
      expect(api.pushRegister).toHaveBeenLastCalledWith(
        'ExponentPushToken[test-token]',
        false,
        true,
        true,
      );
      vi.resetModules();
      await import('../src/clientPlatform');
      vi.doMock('../src/lib/appVariant', () => ({ isVoiceApp: () => true }));
      const voice = await import('../src/api/rest');
      const { initPush: initVoice } = await import('../src/lib/push');
      await initVoice();
      expect(voice.api.pushRegister).toHaveBeenLastCalledWith(
        'ExponentPushToken[test-token]',
        false,
        false,
        false,
      );
    } finally {
      vi.doUnmock('../src/lib/appVariant');
      rn.Platform.OS = 'test';
      vi.clearAllMocks();
    }
  });

  it('sets up channels, requests permission, registers the device token, is idempotent', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const { api } = await import('../src/api/rest');
    const { initPush } = await import('../src/lib/push');
    // A phone upgrading from an APK that made the old channels, whose sounds Android has fixed.
    for (const old of ['patch_urgent', 'patch_urgent_alert', 'patch_question', 'patch_messages']) {
      await Notifications.setNotificationChannelAsync(old, { name: old });
    }
    await initPush();
    // spec/09 § Notification sounds — each sounding rung has its own bundled sound.
    expect(Notifications.__getChannel('patch_messages_v2')).toMatchObject({
      name: 'Messages',
      sound: 'patch_normal.wav',
    });
    expect(Notifications.__getChannel('patch_call')).toMatchObject({ name: 'Manager calls' });
    expect(Notifications.__getChannel('patch_urgent_v2')).toMatchObject({
      name: 'Urgent',
      sound: 'patch_urgent.wav',
    });
    expect(Notifications.__getChannel('patch_question_v2')).toMatchObject({
      name: 'Questions',
      sound: 'patch_question.wav',
    });
    expect(Notifications.__getChannel('patch_timer')).toMatchObject({
      name: 'Timers',
      sound: 'patch_timer.wav',
    });
    expect(Notifications.__getChannel('patch_quiet')).toMatchObject({ sound: null });
    for (const old of ['patch_urgent', 'patch_urgent_alert', 'patch_question', 'patch_messages']) {
      expect(Notifications.__getChannel(old)).toBeUndefined();
    }
    expect(api.pushRegister).toHaveBeenCalledWith(
      'ExponentPushToken[test-token]',
      false,
      false,
      false,
    );
    // Second call is a no-op (already registered).
    await initPush();
    expect(api.pushRegister).toHaveBeenCalledTimes(1);
  });

  describe('foreground notification handler', () => {
    type Shown = { shouldShowBanner: boolean; shouldPlaySound: boolean };
    async function setup() {
      const Notifications = await import('./stubs/expo-notifications');
      const { AppState } = await import('react-native');
      const { useActiveChatStore } = await import('../src/stores/activeChatStore');
      const { initPush } = await import('../src/lib/push');
      await initPush();
      const handler = Notifications.__getNotificationHandler() as {
        handleNotification: (n: unknown) => Promise<Shown>;
      };
      const show = (data: Record<string, unknown>) =>
        handler.handleNotification({ request: { content: { data } } });
      return { AppState, useActiveChatStore, show };
    }

    it.each([['silent'], ['normal'], [undefined]])(
      'drops a %s notification about the chat on screen, in the foreground',
      async (priority) => {
        const { AppState, useActiveChatStore, show } = await setup();
        AppState.currentState = 'active';
        useActiveChatStore.getState().setActiveChat('c1');
        await expect(show({ chatId: 'c1', priority })).resolves.toMatchObject({
          shouldShowBanner: false,
          shouldPlaySound: false,
        });
      },
    );

    it('shows an urgent notification about the chat on screen, with sound', async () => {
      const { AppState, useActiveChatStore, show } = await setup();
      AppState.currentState = 'active';
      useActiveChatStore.getState().setActiveChat('c1');
      await expect(show({ chatId: 'c1', priority: 'urgent' })).resolves.toMatchObject({
        shouldShowBanner: true,
        shouldPlaySound: true,
      });
    });

    it('shows a notification about another chat, or with the app in the background, with sound', async () => {
      const { AppState, useActiveChatStore, show } = await setup();
      AppState.currentState = 'active';
      useActiveChatStore.getState().setActiveChat('c1');
      await expect(show({ chatId: 'c2', priority: 'normal' })).resolves.toMatchObject({
        shouldShowBanner: true,
        shouldPlaySound: true,
      });
      AppState.currentState = 'background';
      await expect(show({ chatId: 'c1', priority: 'normal' })).resolves.toMatchObject({
        shouldShowBanner: true,
        shouldPlaySound: true,
      });
    });

    it('shows nothing for a handover push', async () => {
      const { show } = await setup();
      await expect(show({ kind: 'view_position', chatId: 'c2' })).resolves.toMatchObject({
        shouldShowBanner: false,
        shouldPlaySound: false,
      });
    });

    it('sounds a timer even with the app open', async () => {
      const { AppState, show } = await setup();
      AppState.currentState = 'active';
      await expect(show({ kind: 'timer' })).resolves.toMatchObject({
        shouldShowBanner: true,
        shouldPlaySound: true,
      });
    });

    it('holds back a push that needs its buttons re-presented, and shows the copy', async () => {
      const { show } = await setup();
      const actions = JSON.stringify({ kind: 'message', quickReplies: ['Yes', 'No'] });
      await expect(show({ chatId: 'c2', actions })).resolves.toMatchObject({
        shouldShowBanner: false,
        shouldPlaySound: false,
      });
      await expect(show({ chatId: 'c2', actions, represented: '1' })).resolves.toMatchObject({
        shouldShowBanner: true,
        shouldPlaySound: true,
      });
    });
  });
});

describe('initPush — re-pairing and retries', () => {
  it('registers the token again after resetPush (a re-pair), leaving one set of listeners', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    Notifications.__clearResponseListeners();
    const { api } = await import('../src/api/rest');
    const { initPush, resetPush } = await import('../src/lib/push');
    (api.pushRegister as ReturnType<typeof vi.fn>).mockClear();
    await initPush();
    resetPush();
    await initPush();
    expect(api.pushRegister).toHaveBeenCalledTimes(2);
    expect(Notifications.__responseListenerCount()).toBe(1);
    // One token-rotation listener: a rotation re-registers once, not twice.
    Notifications.__emitPushToken({ data: 'native' });
    await new Promise((r) => setTimeout(r, 0));
    expect(api.pushRegister).toHaveBeenCalledTimes(3);
  });

  it('registers once when reading the native token emits a token event, and again only for a different token', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const { api } = await import('../src/api/rest');
    const { initPush } = await import('../src/lib/push');
    vi.mocked(api.pushRegister).mockClear();
    await initPush();
    // The stub emits a token event after every native read, as Android does.
    await new Promise((r) => setTimeout(r, 20));
    expect(api.pushRegister).toHaveBeenCalledTimes(1);
    Notifications.__setNativeToken('native-rotated');
    Notifications.__emitPushToken({ data: 'native-rotated' });
    await new Promise((r) => setTimeout(r, 20));
    expect(api.pushRegister).toHaveBeenCalledTimes(2);
  });

  it('a failed registration is not retried by the token event its own native read emits', async () => {
    const { api } = await import('../src/api/rest');
    const { initPush } = await import('../src/lib/push');
    vi.mocked(api.pushRegister).mockClear();
    vi.mocked(api.pushRegister).mockRejectedValue(new Error('offline'));
    try {
      await expect(initPush()).rejects.toThrow(/offline/);
      await new Promise((r) => setTimeout(r, 20));
      expect(api.pushRegister).toHaveBeenCalledTimes(1);
    } finally {
      vi.mocked(api.pushRegister).mockResolvedValue(undefined);
    }
  });

  it('a retry after a failed initPush leaves a single notification-response listener', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    Notifications.__clearResponseListeners();
    const { api } = await import('../src/api/rest');
    (api.pushRegister as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline'));
    const { initPush } = await import('../src/lib/push');
    await expect(initPush()).rejects.toThrow(/offline/);
    await initPush();
    expect(Notifications.__responseListenerCount()).toBe(1);
  });
});

describe('initPush — a token the server has seen die', () => {
  const dead = Object.assign(new Error('push_token_dead'), {
    status: 409,
    body: { error: 'push_token_dead' },
  });

  it('deletes the native token and registers a freshly minted one', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const { api } = await import('../src/api/rest');
    (api.pushRegister as ReturnType<typeof vi.fn>).mockClear();
    (api.pushRegister as ReturnType<typeof vi.fn>).mockRejectedValueOnce(dead);
    const { initPush } = await import('../src/lib/push');
    await initPush();
    expect(Notifications.__unregisterCount()).toBe(1);
    expect(api.pushRegister).toHaveBeenCalledTimes(2);
    expect((api.pushRegister as ReturnType<typeof vi.fn>).mock.calls[1]?.[1]).toBe(true);
  });

  it('does not delete the native token for any other registration failure', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const before = Notifications.__unregisterCount();
    const { api } = await import('../src/api/rest');
    (api.pushRegister as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline'));
    const { initPush } = await import('../src/lib/push');
    await expect(initPush()).rejects.toThrow(/offline/);
    expect(Notifications.__unregisterCount()).toBe(before);
  });
});

describe('initPush — NO FALLBACK throws', () => {
  it('does not ask for notification permission at init, and registers no token without it', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    Notifications.__setPermission({ granted: false });
    const { initPush } = await import('../src/lib/push');
    const { api } = await import('../src/api/rest');
    (api.pushRegister as ReturnType<typeof vi.fn>).mockClear();
    await initPush();
    expect(api.pushRegister).not.toHaveBeenCalled();
  });

  it('enablePushNotifications explains first, registers the token on Continue, nothing on Not now', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    Notifications.__setPermission({ granted: false });
    const { enablePushNotifications } = await import('../src/lib/push');
    const { usePermissionGate, answerExplainer } = await import('../src/lib/permissionGate');
    const { api } = await import('../src/api/rest');
    (api.pushRegister as ReturnType<typeof vi.fn>).mockClear();
    const declined = enablePushNotifications();
    await vi.waitFor(() =>
      expect(usePermissionGate.getState().pending?.kind).toBe('notifications'),
    );
    answerExplainer(false);
    expect(await declined).toBe(false);
    expect(api.pushRegister).not.toHaveBeenCalled();
    // declined once: not re-asked this session
    expect(await enablePushNotifications()).toBe(false);
    expect(usePermissionGate.getState().pending).toBeNull();
  });

  it('throws when the Expo push token is empty', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    Notifications.__setExpoPushToken({ data: '' });
    const { initPush } = await import('../src/lib/push');
    await expect(initPush()).rejects.toThrow(/empty Expo push token/);
  });

  it('throws when there is no EAS project id in the app config', async () => {
    vi.doMock('expo-constants', () => ({ default: { expoConfig: { extra: {} } } }));
    try {
      const { initPush } = await import('../src/lib/push');
      await expect(initPush()).rejects.toThrow(/no EAS project id/);
    } finally {
      // vi.doMock outlives vi.resetModules() (it only clears the module
      // cache, not registered mock factories) — undo it so later tests in
      // this file get the real expo-constants stub back.
      vi.doUnmock('expo-constants');
    }
  });
});

describe('initPush — listeners', () => {
  it('a call push answered on its own is answered here, in hands-free', async () => {
    const answerOnItsOwn = vi.fn();
    vi.doMock('../src/lib/incomingRing', () => ({ answerOnItsOwn }));
    const Notifications = await import('./stubs/expo-notifications');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    Notifications.__emitNotificationReceived({
      request: {
        content: {
          body: 'The deploy failed; roll back?',
          data: { kind: 'call', callId: 'call1', chatId: 'chat1', autoAnswer: 'true' },
        },
      },
    });
    expect(answerOnItsOwn).toHaveBeenCalledWith({
      callId: 'call1',
      chatId: 'chat1',
      message: 'The deploy failed; roll back?',
    });
  });

  it('a ringing call push is not handled here: it rings natively', async () => {
    const answerOnItsOwn = vi.fn();
    vi.doMock('../src/lib/incomingRing', () => ({ answerOnItsOwn }));
    const Notifications = await import('./stubs/expo-notifications');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    Notifications.__emitNotificationReceived({
      request: { content: { body: '', data: { kind: 'call', callId: 'c', chatId: 'x' } } },
    });
    expect(answerOnItsOwn).not.toHaveBeenCalled();
  });

  it('an answered-on-its-own push missing its call or chat is ignored', async () => {
    const answerOnItsOwn = vi.fn();
    vi.doMock('../src/lib/incomingRing', () => ({ answerOnItsOwn }));
    const Notifications = await import('./stubs/expo-notifications');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    Notifications.__emitNotificationReceived({
      request: { content: { data: { kind: 'call', autoAnswer: 'true' } } },
    });
    expect(() =>
      Notifications.__emitNotificationReceived({ request: { content: {} } }),
    ).not.toThrow();
    expect(answerOnItsOwn).not.toHaveBeenCalled();
  });

  it('re-registers with the freshly-minted Expo push token on native token rotation', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const { api } = await import('../src/api/rest');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    vi.mocked(api.pushRegister).mockClear();
    // addPushTokenListener fires with the NATIVE device token, not the Expo
    // one — push.ts must re-derive the Expo token rather than forward this.
    Notifications.__setExpoPushToken({ data: 'ExponentPushToken[rotated]' });
    Notifications.__emitPushToken({ data: 'native-rotated-token' });
    await Promise.resolve();
    await Promise.resolve();
    expect(api.pushRegister).toHaveBeenCalledWith(
      'ExponentPushToken[rotated]',
      false,
      false,
      false,
    );
  });

  it('a token-rotation event that re-derives an empty Expo token does nothing', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const { api } = await import('../src/api/rest');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    vi.mocked(api.pushRegister).mockClear();
    Notifications.__setExpoPushToken({ data: '' });
    Notifications.__emitPushToken({ data: 'native-rotated-token' });
    await Promise.resolve();
    await Promise.resolve();
    expect(api.pushRegister).not.toHaveBeenCalled();
  });

  it('a rotation whose new Expo token cannot be minted is reported, not swallowed', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const { useUiStore } = await import('../src/stores/uiStore');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    useUiStore.setState({ errors: [] });
    Notifications.__setExpoPushTokenError(new Error('offline'));
    Notifications.__emitPushToken({ data: 'native-rotated-token' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    Notifications.__setExpoPushTokenError(null);
    expect(logged).toHaveBeenCalledWith('push token refresh:', 'offline');
    expect(useUiStore.getState().errors).toEqual([]);
  });

  it('a rotation the server refuses to register is reported, not swallowed', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const { api } = await import('../src/api/rest');
    const { useUiStore } = await import('../src/stores/uiStore');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    useUiStore.setState({ errors: [] });
    vi.mocked(api.pushRegister).mockRejectedValueOnce(new Error('server 500'));
    Notifications.__setExpoPushToken({ data: 'ExponentPushToken[rotated]' });
    Notifications.__emitPushToken({ data: 'native-rotated-token' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(logged).toHaveBeenCalledWith('push token refresh:', 'server 500');
    expect(useUiStore.getState().errors).toEqual([]);
  });
});

describe('master notifications switch', () => {
  it('off drops the token, is remembered, silences the handler and stops registration; on registers again', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const { api } = await import('../src/api/rest');
    const { initPush, setNotificationsOff, enablePushNotifications } =
      await import('../src/lib/push');
    const { notificationsOff } = await import('../src/lib/notificationsMaster');
    vi.mocked(api.pushRegister).mockClear();
    vi.mocked(api.pushUnregister).mockClear();
    await initPush();
    expect(api.pushRegister).toHaveBeenCalledTimes(1);

    await setNotificationsOff(true);
    expect(api.pushUnregister).toHaveBeenCalledTimes(1);
    expect(notificationsOff()).toBe(true);
    expect(syncReadySurfaces).toHaveBeenCalledTimes(1);
    const handler = Notifications.__getNotificationHandler() as {
      handleNotification: (n: unknown) => Promise<{ shouldShowBanner: boolean }>;
    };
    await expect(
      handler.handleNotification({ request: { content: { data: { chatId: 'x' } } } }),
    ).resolves.toMatchObject({ shouldShowBanner: false });
    await expect(enablePushNotifications()).resolves.toBe(false);
    expect(api.pushRegister).toHaveBeenCalledTimes(1);

    await setNotificationsOff(false);
    expect(notificationsOff()).toBe(false);
    expect(api.pushRegister).toHaveBeenCalledTimes(2);
    expect(syncReadySurfaces).toHaveBeenCalledTimes(2);
  });

  it('a failed unregister leaves the switch on and reports it', async () => {
    const { api } = await import('../src/api/rest');
    const { setNotificationsOff } = await import('../src/lib/push');
    const { notificationsOff } = await import('../src/lib/notificationsMaster');
    vi.mocked(api.pushUnregister).mockRejectedValueOnce(new Error('server 500'));
    await expect(setNotificationsOff(true)).rejects.toThrow('server 500');
    expect(notificationsOff()).toBe(false);
    expect(syncReadySurfaces).not.toHaveBeenCalled();
  });
});
