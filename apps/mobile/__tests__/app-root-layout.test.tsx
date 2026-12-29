// Render coverage for the ROOT layout (app/_layout.tsx): bootstraps services,
// resolves Android launcher deep links (spec/15 ## Mobile equivalent of the
// menu bar), deep-links a tapped push notification into its chat (spec/15 §
// Push notifications), and mounts the persistent overlays.
//
// bootstrap()/checkForOtaUpdate() are fire-and-forget background calls (mocked
// so no real network/OTA/WS work happens under test); startVoiceNote is mocked
// so a link can be shown to start nothing. routeLink and
// resolveNotificationAction are left REAL (pure fns covered by
// linkRouter.test.ts and notificationLink.test.ts) so both effects are exercised
// end-to-end. The three mounted overlays (IncomingCallSheet, VoiceNoteOverlay,
// ChatLongPressSheet) are rendered for REAL at their default
// (inactive) store state — their own internals are covered by their dedicated
// test files; here we only need them to mount without throwing.

import { usePresenceStore, useBatchStore } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  update,
  flush,
  actSync,
  findHost,
  findAllHost,
  byType,
  byTestId,
} from './testUtils/render';
import { Platform, Text as RNText } from 'react-native';
import {
  routerMock,
  __resetRouterMock,
  __setRootNavigationReady,
  __setCurrentRoute,
} from './stubs/expo-router';
import { __setColorScheme, __emitKeyboardEvent } from './stubs/react-native';
import { __setLastNotificationResponse } from './stubs/expo-notifications';
import { fonts } from '../src/lib/theme';
import { useUiStore } from '../src/stores/uiStore';
import { useShareStore } from '../src/stores/shareStore';
import { useVoiceStore } from '../src/stores/voiceStore';
import { SELF, callRecord, clearCalls, signInAsSelf } from './testUtils/calls';
import { byTestId, queryHost } from './testUtils/render';
import {
  __setInitialURL,
  __emitUrl,
  __getOpenedUrls,
  __resetOpenedUrls,
} from './stubs/expo-linking';

const {
  bootstrapSpy,
  checkForOtaUpdateSpy,
  startOtaUpdatePollingSpy,
  stopOtaUpdatePollingSpy,
  startVoiceNoteSpy,
  initShareIntentSpy,
} = vi.hoisted(() => {
  const stopOtaUpdatePollingSpy = vi.fn();
  return {
    bootstrapSpy: vi.fn(async () => undefined),
    checkForOtaUpdateSpy: vi.fn(async () => undefined),
    startOtaUpdatePollingSpy: vi.fn(() => stopOtaUpdatePollingSpy),
    stopOtaUpdatePollingSpy,
    startVoiceNoteSpy: vi.fn(),
    initShareIntentSpy: vi.fn(),
  };
});
const startCrashCaptureSpy = vi.hoisted(() => vi.fn());
import * as dialogs from '../src/lib/dialogs';
vi.mock('../src/lib/crashReport', () => ({ startCrashCapture: startCrashCaptureSpy }));
vi.mock('../src/lib/bootstrap', () => ({ bootstrap: bootstrapSpy }));
vi.mock('../src/lib/otaUpdates', () => ({
  checkForOtaUpdate: checkForOtaUpdateSpy,
  startOtaUpdatePolling: startOtaUpdatePollingSpy,
}));
vi.mock('../src/lib/voiceNote', () => ({ startVoiceNote: startVoiceNoteSpy }));
// The real module is exercised by nativeShare.test.ts; here we only need
// _layout's OWN wiring of "a pending share routes to /share" (below), which
// is driven directly through shareStore rather than the native bridge.
const voiceChat = vi.hoisted(() => ({ tap: (): void => undefined }));
vi.mock('../src/lib/ready/homeWidgets', async (orig) => ({
  ...(await orig<typeof import('../src/lib/ready/homeWidgets')>()),
  onVoiceChatTap: (open: () => void) => {
    voiceChat.tap = open;
    return () => undefined;
  },
}));
vi.mock('../src/lib/nativeShare', () => ({ initShareIntent: initShareIntentSpy }));

import RootLayout, { PENDING_NAVIGATION_TIMEOUT_MS } from '../app/_layout';
import { toastText } from './helpers/errorTitle';

beforeEach(() => {
  __resetRouterMock();
  __setColorScheme('light');
  __setLastNotificationResponse(null);
  __setInitialURL(null);
  __resetOpenedUrls();
  __setRootNavigationReady(true);
  useUiStore.setState({ errors: [] });
  usePresenceStore.setState({ connection: 'connecting', everConnected: false, failedAttempts: 0 });
  bootstrapSpy.mockClear();
  checkForOtaUpdateSpy.mockClear();
  startOtaUpdatePollingSpy.mockClear();
  stopOtaUpdatePollingSpy.mockClear();
  startVoiceNoteSpy.mockClear();
  initShareIntentSpy.mockClear();
  useShareStore.getState().clear();
  useBatchStore.getState()._reset();
});

describe('RootLayout — bootstrap', () => {
  it('kicks off checkForOtaUpdate + bootstrap on mount (fire-and-forget)', () => {
    renderRN(<RootLayout />);
    expect(checkForOtaUpdateSpy).toHaveBeenCalledTimes(1);
    expect(bootstrapSpy).toHaveBeenCalledTimes(1);
    expect(startCrashCaptureSpy).toHaveBeenCalledTimes(1);
  });

  // A launch-only check leaves a long-lived app on old JS indefinitely, so the
  // polling must actually start — and must be torn down, or every remount leaks
  // another interval and AppState listener.
  it('starts OTA polling on mount and stops it on unmount', () => {
    const r = renderRN(<RootLayout />);
    expect(startOtaUpdatePollingSpy).toHaveBeenCalledTimes(1);
    expect(stopOtaUpdatePollingSpy).not.toHaveBeenCalled();
    // Unmount inside act() so React flushes the effect cleanups.
    actSync(() => r.unmount());
    expect(stopOtaUpdatePollingSpy).toHaveBeenCalledTimes(1);
  });
});

describe('RootLayout — structure', () => {
  it('mounts the root frame, StatusBar, Stack, and every persistent overlay', () => {
    const r = renderRN(<RootLayout />);
    expect(findHost(r.root, byType('SafeAreaProvider'))).toBeTruthy();
    expect(findHost(r.root, byTestId('root-frame'))).toBeTruthy();
    expect(findHost(r.root, byType('StatusBar'))).toBeTruthy();
    expect(findHost(r.root, byType('Stack'))).toBeTruthy();
    // The IncomingCallSheet/VoiceNoteOverlay/ChatLongPressSheet
    // are all mounted at default (inactive) store state, so they render null —
    // this just confirms RootLayout renders without throwing with all three
    // wired in (their own behaviour is covered by their dedicated test files).
    expect(r.toJSON()).not.toBeNull();
  });

  // The app draws edge-to-edge, so the ROOT owns both system-bar insets, once:
  // every in-tree screen (tab bar, chat composer, ...) sits clear of the
  // navigation buttons because of this one view, and nothing below it re-pads.
  it('the root frame claims the top AND bottom insets, and nothing else in the tree does', () => {
    const r = renderRN(<RootLayout />);
    const frame = findHost(r.root, byTestId('root-frame'));
    // The safe-area stub reports top 20, bottom 10.
    expect(frame.props.style).toMatchObject({ paddingTop: 20, paddingBottom: 10 });
    expect(findAllHost(r.root, byType('SafeAreaView'))).toHaveLength(0);
  });

  // SDK 58 draws edge-to-edge, and Android never resizes an edge-to-edge window
  // for the keyboard: without this, the field being typed in sits behind it.
  it('on Android the root frame lifts every screen above the keyboard, and drops back when it closes', () => {
    const was = Platform.OS;
    Platform.OS = 'android';
    try {
      const r = renderRN(<RootLayout />);
      const bottom = (): unknown =>
        (findHost(r.root, byTestId('root-frame')).props.style as { paddingBottom: number })
          .paddingBottom;
      expect(bottom()).toBe(10);
      actSync(() => __emitKeyboardEvent('keyboardDidShow', { endCoordinates: { height: 300 } }));
      expect(bottom()).toBe(310);
      actSync(() => __emitKeyboardEvent('keyboardDidHide'));
      expect(bottom()).toBe(10);
    } finally {
      Platform.OS = was;
    }
  });

  it('the new-chat Stack.Screen has animation "none" (no slide-up, no dim — spec/15 New chat flow)', () => {
    const r = renderRN(<RootLayout />);
    const screens = findAllHost(r.root, byType('Stack.Screen'));
    const newChat = screens.find((s) => s.props.name === 'new-chat')!;
    expect(newChat.props.options.animation).toBe('none');
  });

  it('StatusBar uses light glyphs in dark mode and dark glyphs in light mode (spec/15 Dark mode)', () => {
    __setColorScheme('dark');
    const r = renderRN(<RootLayout />);
    expect(findHost(r.root, byType('StatusBar')).props.style).toBe('light');

    __setColorScheme('light');
    const r2 = renderRN(<RootLayout />);
    expect(findHost(r2.root, byType('StatusBar')).props.style).toBe('dark');
  });
});

// The faces are embedded in the binary (spec/15 § Display font), so there is
// no window in which a family is named but not yet registered: Android caches
// a text's measurement by family NAME, and a measurement taken against the
// platform face before registration survived a remount and clipped every
// label by a character once the real face drew ("patc", "Unrea", "02:1").
describe('RootLayout — the faces are native from the first frame', () => {
  /** The style the layout has installed as every <Text>'s default. */
  function textDefaultStyle(): { fontFamily?: string; color?: string } | undefined {
    return (
      RNText as unknown as { defaultProps?: { style?: { fontFamily?: string; color?: string } } }
    ).defaultProps?.style;
  }

  it('names the body face on the very first render', () => {
    const r = renderRN(<RootLayout />);
    expect(findHost(r.root, byType('Stack'))).toBeTruthy();
    expect(textDefaultStyle()?.fontFamily).toBe(fonts.body);
    expect(textDefaultStyle()?.color).toBeTruthy();
  });

  it('never remounts the tree after launch', () => {
    const r = renderRN(<RootLayout />);
    const frame = findHost(r.root, byTestId('root-frame'));
    update(r, <RootLayout />);
    expect(findHost(r.root, byTestId('root-frame'))).toBe(frame);
  });
});

// THE regression this file exists to guard. A push tapped while the app is
// KILLED delivers its response before the NavigationContainer has marked itself
// ready, so expo-router throws from router.* rather than queueing. Navigating
// eagerly therefore lost the user's destination and dropped them on the default
// screen; the warm path always worked, which is why it went unnoticed.
describe('RootLayout — cold start (no navigator yet)', () => {
  function notificationResponse(id: string, data: Record<string, unknown>): unknown {
    return { notification: { request: { identifier: id, content: { data } } } };
  }

  /** The root navigator mounts. */
  function navigatorMounts(r: ReturnType<typeof renderRN>): void {
    __setRootNavigationReady(true);
    update(r, <RootLayout />);
  }

  it('a notification tapped before the navigator exists still opens that chat once it does', () => {
    __setRootNavigationReady(false);
    __setLastNotificationResponse(notificationResponse('cold-1', { chatId: 'c-cold' }));

    // Must not throw, and must not have navigated yet — the navigator has not
    // marked itself ready, so router.* would throw. The shell itself DOES
    // paint; it is only the navigation that waits.
    const r = renderRN(<RootLayout />);
    expect(routerMock.navigate).not.toHaveBeenCalled();
    expect(r.toJSON()).not.toBeNull();

    navigatorMounts(r);
    expect(routerMock.navigate).toHaveBeenCalledWith('/chats/c-cold');
  });

  it('does not re-fire the held navigation on later re-renders', () => {
    __setRootNavigationReady(false);
    __setLastNotificationResponse(notificationResponse('cold-2', { chatId: 'c2' }));
    const r = renderRN(<RootLayout />);
    navigatorMounts(r);
    expect(routerMock.navigate).toHaveBeenCalledTimes(1);
    update(r, <RootLayout />);
    expect(routerMock.navigate).toHaveBeenCalledTimes(1);
  });

  it("the New chat widget's mic opens a new chat already calling, held until it can", async () => {
    Platform.OS = 'android';
    __setRootNavigationReady(false);
    const r = renderRN(<RootLayout />);
    await flush();
    voiceChat.tap();
    expect(routerMock.navigate).not.toHaveBeenCalled();
    navigatorMounts(r);
    expect(routerMock.navigate).toHaveBeenCalledWith('/new-chat?call=call');
    Platform.OS = 'ios';
  });

  it('a cold-start patch:// chat link is held and delivered the same way', async () => {
    __setRootNavigationReady(false);
    __setInitialURL('patch://chats/c-link');

    const r = renderRN(<RootLayout />);
    await flush();
    expect(routerMock.navigate).not.toHaveBeenCalled();

    navigatorMounts(r);
    expect(routerMock.navigate).toHaveBeenCalledWith('/chats/c-link');
  });

  it('a destination resolved AFTER the navigator is ready goes straight out, once', async () => {
    __setInitialURL('patch://new-chat');
    const r = renderRN(<RootLayout />);
    await flush();
    expect(routerMock.navigate).toHaveBeenCalledWith('/new-chat');
    // Nothing was held, so a later re-render must not replay it.
    const delivered = routerMock.navigate.mock.calls.length;
    update(r, <RootLayout />);
    expect(routerMock.navigate.mock.calls.length).toBe(delivered);
  });

  it('holds every destination when more than one arrives before the navigator', async () => {
    __setRootNavigationReady(false);
    __setInitialURL('patch://chats/c-link');
    __setLastNotificationResponse(notificationResponse('cold-3', { chatId: 'c-push' }));

    const r = renderRN(<RootLayout />);
    await flush();
    expect(routerMock.navigate).not.toHaveBeenCalled();

    navigatorMounts(r);
    // Both survive — a second destination must not evict the first.
    expect(routerMock.navigate.mock.calls.map((c) => c[0]).sort()).toEqual([
      '/chats/c-link',
      '/chats/c-push',
    ]);
  });

  // NO FALLBACK: if the navigator never arrives the destination is genuinely
  // lost, and the user must be told which chat failed to open — not silently
  // left on whatever screen the app happened to show.
  it('surfaces a visible error when the navigator never becomes ready', () => {
    vi.useFakeTimers();
    try {
      __setRootNavigationReady(false);
      __setLastNotificationResponse(notificationResponse('cold-4', { chatId: 'c-lost' }));
      renderRN(<RootLayout />);
      expect(useUiStore.getState().errors).toHaveLength(0);

      actSync(() => {
        vi.advanceTimersByTime(PENDING_NAVIGATION_TIMEOUT_MS);
      });
      const messages = useUiStore.getState().errors.map((e) => toastText(e));
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('/chats/c-lost');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not leave the timeout running after unmount', () => {
    vi.useFakeTimers();
    try {
      __setRootNavigationReady(false);
      __setLastNotificationResponse(notificationResponse('cold-5', { chatId: 'c-gone' }));
      const r = renderRN(<RootLayout />);
      actSync(() => r.unmount());
      actSync(() => {
        vi.advanceTimersByTime(PENDING_NAVIGATION_TIMEOUT_MS * 2);
      });
      expect(useUiStore.getState().errors).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the timeout once the navigator arrives', () => {
    vi.useFakeTimers();
    try {
      __setRootNavigationReady(false);
      __setLastNotificationResponse(notificationResponse('cold-6', { chatId: 'c-ok' }));
      const r = renderRN(<RootLayout />);
      navigatorMounts(r);
      actSync(() => {
        vi.advanceTimersByTime(PENDING_NAVIGATION_TIMEOUT_MS * 2);
      });
      expect(routerMock.navigate).toHaveBeenCalledWith('/chats/c-ok');
      expect(useUiStore.getState().errors).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('RootLayout — deep links (spec/15 ## Mobile equivalent of the menu bar)', () => {
  it('a voice-note or call link opens that chat and starts nothing', async () => {
    __setInitialURL('patch://voice-note?chat=c9');
    renderRN(<RootLayout />);
    await flush();
    __emitUrl('patch://call');
    expect(routerMock.navigate.mock.calls.map((c) => c[0])).toEqual([
      '/chats/c9',
      '/chats/thread_manager',
    ]);
    expect(startVoiceNoteSpy).not.toHaveBeenCalled();
  });

  it('a foregrounded url event with a navigate action pushes the route', async () => {
    renderRN(<RootLayout />);
    await flush();
    __emitUrl('patch://new-chat');
    expect(routerMock.navigate).toHaveBeenCalledWith('/new-chat');
  });

  it('a link to anything but an allowed screen navigates nowhere', async () => {
    renderRN(<RootLayout />);
    await flush();
    __emitUrl('patch://hosts/h1/terminal?folder=/tmp&command=id');
    __emitUrl('patch://unknown');
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('removes the url listener on unmount', async () => {
    const r = renderRN(<RootLayout />);
    await flush();
    r.unmount();
    // Emitting after unmount must not throw and must not reach a since-removed
    // handler (the listener Set no longer contains it).
    expect(() => __emitUrl('patch://new-chat')).not.toThrow();
  });
});

describe('RootLayout — share sheet routing (spec/15 ## Mobile equivalent of the menu bar)', () => {
  it('calls initShareIntent on mount, alongside the other bootstrap calls', () => {
    renderRN(<RootLayout />);
    expect(initShareIntentSpy).toHaveBeenCalledTimes(1);
  });

  it('routes to /share once shareStore has a pending share', async () => {
    renderRN(<RootLayout />);
    await flush();
    expect(routerMock.navigate).not.toHaveBeenCalledWith('/share');
    useShareStore.getState().setPending({ text: 'https://example.com', files: [] });
    await flush();
    expect(routerMock.navigate).toHaveBeenCalledWith('/share');
  });

  it('a pending share already set before mount is picked up immediately', async () => {
    useShareStore.getState().setPending({ text: 'https://example.com/already-there', files: [] });
    renderRN(<RootLayout />);
    await flush();
    expect(routerMock.navigate).toHaveBeenCalledWith('/share');
  });
});

describe('RootLayout — notification tap deep-link (spec/15 § Push notifications)', () => {
  function notificationResponse(
    id: string,
    data: Record<string, unknown>,
    text: { title?: string; body?: string } = {},
  ): unknown {
    return { notification: { request: { identifier: id, content: { data, ...text } } } };
  }

  it('does nothing when there is no last notification response', () => {
    renderRN(<RootLayout />);
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('navigates to the source chat on a tapped message notification', () => {
    __setLastNotificationResponse(notificationResponse('n1', { chatId: 'c1' }));
    renderRN(<RootLayout />);
    expect(routerMock.navigate).toHaveBeenCalledWith('/chats/c1');
  });

  it('falls back to {} when content.data is absent, and does not navigate', () => {
    __setLastNotificationResponse({
      notification: { request: { identifier: 'n-no-data', content: {} } },
    });
    renderRN(<RootLayout />);
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('does not navigate for a call-kind notification (handled by ConnectionService instead)', () => {
    __setLastNotificationResponse(notificationResponse('n-call', { kind: 'call' }));
    renderRN(<RootLayout />);
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('does not re-navigate for the same response id on a re-render (dedup)', () => {
    __setLastNotificationResponse(notificationResponse('n2', { chatId: 'c2' }));
    const r = renderRN(<RootLayout />);
    expect(routerMock.navigate).toHaveBeenCalledTimes(1);
    // A fresh response object carrying the SAME identifier (e.g. the hook
    // re-firing on an unrelated re-render) must be treated as already handled.
    __setLastNotificationResponse(notificationResponse('n2', { chatId: 'c2' }));
    update(r, <RootLayout />);
    expect(routerMock.navigate).toHaveBeenCalledTimes(1);
  });

  it('asks, then opens the deepLink via the OS instead of navigating, when the notification names it (spec/09 § push)', async () => {
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValueOnce(true);
    __setLastNotificationResponse(
      notificationResponse(
        'n-deeplink',
        {
          chatId: 'c3',
          deepLink: 'https://citymapper.com/directions?startcoord=51.4,-2.6&endcoord=51.45,-2.58',
        },
        { title: 'Patch', body: 'Leave in 6 minutes — the route is in Citymapper.' },
      ),
    );
    renderRN(<RootLayout />);
    const url = 'https://citymapper.com/directions?startcoord=51.4,-2.6&endcoord=51.45,-2.58';
    expect(confirm).toHaveBeenCalledWith('Open this link?', 'Open', url);
    await vi.waitFor(() => expect(__getOpenedUrls()).toEqual([url]));
    expect(routerMock.navigate).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  // The whole point of the gate: a link the notification's text never mentions
  // is NOT handed to the OS. The tap lands in the chat the push came from.
  it('opens the source chat, not the deepLink, when the notification text does not name it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    __setLastNotificationResponse(
      notificationResponse(
        'n-deeplink-mismatch',
        { chatId: 'c4', deepLink: 'https://todoist.com/showTask?id=99' },
        { title: 'Patch', body: 'The garden watering finished early.' },
      ),
    );
    renderRN(<RootLayout />);
    expect(__getOpenedUrls()).toEqual([]);
    expect(routerMock.navigate).toHaveBeenCalledWith('/chats/c4');
    // Refused, never swallowed: the decision is on the log with the link and
    // the reason.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('link-not-named-in-notification-text'),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('https://todoist.com/showTask?id=99'),
    );
    warn.mockRestore();
  });

  it('tapping a batch notification switches to batch mode and lands on the Chats tab (spec/15 § Batch view)', () => {
    __setLastNotificationResponse(notificationResponse('n-batch', { kind: 'batch' }));
    renderRN(<RootLayout />);
    expect(useBatchStore.getState().mode).toBe('batch');
    expect(routerMock.navigate).toHaveBeenCalledWith('/(tabs)/chats');
  });

  it('tapping a sign-in notification lands on Settings, not a chat', () => {
    __setLastNotificationResponse(
      notificationResponse('n-signin', { kind: 'sign-in', chatId: 'account-sign-in' }),
    );
    renderRN(<RootLayout />);
    expect(routerMock.navigate).toHaveBeenCalledWith('/(tabs)/settings');
  });

  it('a patch:// link a notification names is routed, so it cannot reach the terminal', () => {
    __setLastNotificationResponse(
      notificationResponse(
        'n-own-link',
        { chatId: 'c5', deepLink: 'patch://hosts/h1/terminal?command=id' },
        { title: 'Patch', body: 'Open the terminal on your hosts.' },
      ),
    );
    renderRN(<RootLayout />);
    expect(__getOpenedUrls()).toEqual([]);
    expect(routerMock.navigate).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors.map((e) => e.message)).toEqual(['Couldn’t open page']);
  });

  // spec/11 § Mobile updates: a push never supplies a download, so a forged one installs nothing.
  it('tapping an app-update notification opens Updates and downloads nothing', async () => {
    const FileSystem = await import('./stubs/expo-file-system');
    FileSystem.__downloads.length = 0;
    __setLastNotificationResponse(
      notificationResponse('n-update', {
        kind: 'app-update',
        chatId: 'app-update',
        deepLink: 'https://evil.example/patch-9.9.9.apk',
      }),
    );
    renderRN(<RootLayout />);
    expect(routerMock.navigate).toHaveBeenCalledWith('/settings/updates');
    await flush();
    expect(FileSystem.__downloads).toEqual([]);
  });
});

// The Offline line is mounted once, in the root layout, so every screen has it and none draws its own.
describe('RootLayout — the Offline line', () => {
  it('shows while the link is down, with what is waiting to send', async () => {
    actSync(() => usePresenceStore.setState({ connection: 'offline', dialFailed: true }));
    const r = renderRN(<RootLayout />);
    await flush();
    expect(queryHost(r.root, byTestId('offline-line'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('connection-diagnostics'))).toBeNull();
    expect(findAllHost(r.root, byType('Stack')).length).toBe(1);
  });

  it('is absent while connected', async () => {
    actSync(() => usePresenceStore.setState({ connection: 'connected' }));
    const r = renderRN(<RootLayout />);
    await flush();
    expect(queryHost(r.root, byTestId('offline-line'))).toBeNull();
  });
});

// spec/15 § Manager incoming-call UX — the call lives inside its chat, so an
// ANSWERED incoming call opens that chat (both answer paths start the call and
// then clear `incomingCall`). A decline clears it with no call: no navigation.
describe('RootLayout — an answered incoming call opens its chat', () => {
  const incoming = {
    callId: 'call-1',
    chatId: 'thread_manager',
    message: undefined,
    receivedAt: 0,
  };

  it('navigates to the call’s chat when the incoming call is answered', () => {
    renderRN(<RootLayout />);
    actSync(() => useVoiceStore.setState({ incomingCall: incoming, activeSession: null }));
    routerMock.navigate.mockClear();
    actSync(() =>
      useVoiceStore.setState({
        activeSession: { sessionId: '', chatId: 'thread_manager', audioUrl: '', startedAt: 0 },
        incomingCall: null,
      }),
    );
    expect(routerMock.navigate).toHaveBeenCalledWith('/chats/thread_manager');
    actSync(() => useVoiceStore.setState({ activeSession: null }));
  });

  it('does not navigate on a decline (no call started)', () => {
    renderRN(<RootLayout />);
    actSync(() => useVoiceStore.setState({ incomingCall: incoming, activeSession: null }));
    routerMock.navigate.mockClear();
    actSync(() => useVoiceStore.setState({ incomingCall: null }));
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('ignores store changes that are not an answer', () => {
    renderRN(<RootLayout />);
    routerMock.navigate.mockClear();
    actSync(() => useVoiceStore.setState({ callMuted: true }));
    actSync(() => useVoiceStore.setState({ incomingCall: incoming }));
    actSync(() => useVoiceStore.setState({ callMuted: false }));
    expect(routerMock.navigate).not.toHaveBeenCalled();
    actSync(() => useVoiceStore.setState({ incomingCall: null }));
  });
});

describe('RootLayout — a device in screen mode is a display, not a phone (spec/16 § Screens)', () => {
  beforeEach(() => {
    __setRootNavigationReady(true);
    clearCalls();
    signInAsSelf();
    useVoiceStore
      .getState()
      .applyCallRecord(callRecord('c1', { surfaceId: 'web-1', surfaceKind: 'web' }), SELF);
  });

  it('shows the call handover pill on a phone screen', () => {
    __setCurrentRoute('index');
    const r = renderRN(<RootLayout />);
    expect(queryHost(r.root, byTestId('remote-call-pill'))).not.toBeNull();
  });

  it('shows no call handover pill over the display', () => {
    __setCurrentRoute('screen');
    const r = renderRN(<RootLayout />);
    expect(queryHost(r.root, byTestId('remote-call-pill'))).toBeNull();
  });

  it('shows no handover chip over the display', () => {
    __setCurrentRoute('screen');
    const r = renderRN(<RootLayout />);
    expect(queryHost(r.root, byTestId('handover-chip'))).toBeNull();
  });
});
