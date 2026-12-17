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

beforeEach(() => {
  syncReadySurfaces.mockClear();
  vi.resetModules();
});

describe('initPush — happy path', () => {
  it('sets up channels, requests permission, registers the device token, is idempotent', async () => {
    const Notifications = await import('./stubs/expo-notifications');
    const { api } = await import('../src/api/rest');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    expect(Notifications.__getChannel('patch_messages')).toMatchObject({ name: 'Messages' });
    expect(Notifications.__getChannel('patch_call')).toMatchObject({ name: 'Manager calls' });
    // spec/09 § Reaching the user — urgent is normal with the bundled urgent sound.
    expect(Notifications.__getChannel('patch_urgent_alert')).toMatchObject({
      name: 'Urgent',
      sound: 'patch_urgent.wav',
    });
    expect(Notifications.__getChannel('patch_question')).toMatchObject({
      name: 'Questions',
      sound: 'patch_question.wav',
    });
    expect(Notifications.__getChannel('patch_urgent')).toBeUndefined();
    expect(api.pushRegister).toHaveBeenCalledWith('ExponentPushToken[test-token]', false);
    // Second call is a no-op (already registered).
    await initPush();
    expect(api.pushRegister).toHaveBeenCalledTimes(1);
  });

  describe('foreground notification handler', () => {
    type Shown = { shouldShowBanner: boolean; shouldPlaySound: boolean };
    async function setup() {
      const Notifications = await import('./stubs/expo-notifications');
      const { AppState } = await import('react-native');
      const { useChatStore } = await import('../src/stores/chatStore');
      const { initPush } = await import('../src/lib/push');
      await initPush();
      const handler = Notifications.__getNotificationHandler() as {
        handleNotification: (n: unknown) => Promise<Shown>;
      };
      const show = (data: Record<string, unknown>) =>
        handler.handleNotification({ request: { content: { data } } });
      return { AppState, useChatStore, show };
    }

    it.each([['silent'], ['normal'], [undefined]])(
      'drops a %s notification about the chat on screen, in the foreground',
      async (priority) => {
        const { AppState, useChatStore, show } = await setup();
        AppState.currentState = 'active';
        useChatStore.getState().setActiveChat('c1');
        await expect(show({ chatId: 'c1', priority })).resolves.toMatchObject({
          shouldShowBanner: false,
          shouldPlaySound: false,
        });
      },
    );

    it('shows an urgent notification about the chat on screen, with sound', async () => {
      const { AppState, useChatStore, show } = await setup();
      AppState.currentState = 'active';
      useChatStore.getState().setActiveChat('c1');
      await expect(show({ chatId: 'c1', priority: 'urgent' })).resolves.toMatchObject({
        shouldShowBanner: true,
        shouldPlaySound: true,
      });
    });

    it('shows a notification about another chat, or with the app in the background, with sound', async () => {
      const { AppState, useChatStore, show } = await setup();
      AppState.currentState = 'active';
      useChatStore.getState().setActiveChat('c1');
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
  it('a call notification triggers showIncomingCall via callkeep', async () => {
    const showIncomingCall = vi.fn();
    vi.doMock('../src/lib/callkeep', () => ({ showIncomingCall }));
    const Notifications = await import('./stubs/expo-notifications');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    Notifications.__emitNotificationReceived({
      request: {
        content: {
          body: 'The deploy failed; roll back?',
          data: { kind: 'call', callId: 'call1', chatId: 'chat1' },
        },
      },
    });
    // The body is the agent's reason, which the call opens with.
    expect(showIncomingCall).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: 'call1',
        chatId: 'chat1',
        message: 'The deploy failed; roll back?',
      }),
    );
    expect(showIncomingCall.mock.calls[0]![0].autoAnswer).toBeUndefined();
  });

  it('a call notification with no data at all is ignored (data ?? {} branch)', async () => {
    const showIncomingCall = vi.fn();
    vi.doMock('../src/lib/callkeep', () => ({ showIncomingCall }));
    const Notifications = await import('./stubs/expo-notifications');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    expect(() =>
      Notifications.__emitNotificationReceived({ request: { content: {} } }),
    ).not.toThrow();
    expect(showIncomingCall).not.toHaveBeenCalled();
  });

  it('a call push with no reason and answer-automatically set answers it on its own', async () => {
    const showIncomingCall = vi.fn();
    vi.doMock('../src/lib/callkeep', () => ({ showIncomingCall }));
    const Notifications = await import('./stubs/expo-notifications');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    Notifications.__emitNotificationReceived({
      request: {
        content: {
          body: '',
          data: { kind: 'call', callId: 'call1', chatId: 'chat1', autoAnswer: 'true' },
        },
      },
    });
    expect(showIncomingCall).toHaveBeenCalledWith(
      expect.objectContaining({ callId: 'call1', message: undefined, autoAnswer: true }),
    );
  });

  it('a call notification missing callId/chatId is ignored', async () => {
    const showIncomingCall = vi.fn();
    vi.doMock('../src/lib/callkeep', () => ({ showIncomingCall }));
    const Notifications = await import('./stubs/expo-notifications');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    Notifications.__emitNotificationReceived({
      request: { content: { data: { kind: 'call' } } },
    });
    expect(showIncomingCall).not.toHaveBeenCalled();
  });

  it('a non-call notification does not trigger showIncomingCall', async () => {
    const showIncomingCall = vi.fn();
    vi.doMock('../src/lib/callkeep', () => ({ showIncomingCall }));
    const Notifications = await import('./stubs/expo-notifications');
    const { initPush } = await import('../src/lib/push');
    await initPush();
    Notifications.__emitNotificationReceived({
      request: { content: { data: { kind: 'message' } } },
    });
    expect(showIncomingCall).not.toHaveBeenCalled();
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
    expect(api.pushRegister).toHaveBeenCalledWith('ExponentPushToken[rotated]', false);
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
