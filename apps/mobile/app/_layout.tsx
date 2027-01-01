// Root layout: bootstraps services, mounts persistent overlays.

import { useBatchStore, useBatchWatcher } from '@patch/client';
import { CallStrip } from '../src/components/CallStrip';
import { useFollowCallSwitch } from '../src/lib/callSwitchFollow';
import { CallCamera } from '../src/components/CallCamera';
import { RemoteCallPill } from '../src/components/RemoteCallPill';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { RootFrame, StatusBarStrip, useDefaultTextStyle } from '../src/components/RootFrame';
import { isVoiceApp } from '../src/lib/appVariant';
import { SettingsGate, gatedScreen } from '../src/components/SettingsGate';
import { VoiceRootLayout } from '../src/voice/VoiceRootLayout';
import { Stack, useRootNavigationState, useRouter, type ErrorBoundaryProps } from 'expo-router';
import { AppErrorScreen } from '../src/components/AppErrorScreen';
import * as Notifications from 'expo-notifications';
import * as Linking from 'expo-linking';
import { Platform, View, useColorScheme } from 'react-native';
import { startReadySurfaces } from '../src/lib/ready/readySurfaces';
import { onVoiceChatTap } from '../src/lib/ready/homeWidgets';
import { bootstrap } from '../src/lib/bootstrap';
import { getScreenToken } from '../src/lib/screenMode';
import { preloadCallSounds } from '../src/lib/callSounds';
import { useCurrentRoute } from '../src/lib/currentRoute';
import { useShakeToCapture } from '../src/lib/shakeToCapture';
import { startAppEventSinks } from '../src/lib/appEventSinks';
import { startCrashCapture } from '../src/lib/crashReport';
import { checkForOtaUpdate, startOtaUpdatePolling } from '../src/lib/otaUpdates';
import { startPublishedApkPolling } from '../src/lib/publishedApk';
import { pointUpdatesAtServer } from '../src/lib/updateSource';
import { resolveNotificationAction } from '../src/lib/notificationLink';
import { routeLink } from '../src/lib/linkRouter';
import { openUntappedLink } from '../src/lib/openLink';
import { closeViewers } from '../src/lib/openViewers';
import { initShareIntent } from '../src/lib/nativeShare';
import { useShareStore } from '../src/stores/shareStore';
import { VoiceNoteOverlay } from '../src/components/VoiceNoteOverlay';
import { DeviceAskSheet } from '../src/components/DeviceAskSheet';
import { SignInApprovalSheet } from '../src/components/SignInApprovalSheet';
import { ArtifactViewerHost } from '../src/components/ArtifactViewer';
import { ChatLongPressSheet } from '../src/components/ChatLongPressSheet';
import { TaskSheets } from '../src/components/TaskSheets';
import { NotificationsDrawer } from '../src/components/NotificationsDrawer';
import { SnoozeSheet } from '../src/components/SnoozeSheet';
import { GoalEditorSheet } from '../src/components/goal/GoalEditorSheet';
import { ContextSheet } from '../src/components/chat/ContextSheet';
import { OfflineLine } from '../src/components/OfflineLine';
import { SignedOutRedirect } from '../src/components/SignedOutRedirect';
import { TimeZoneOffer } from '../src/components/TimeZoneOffer';
import {
  ViewPositionSync,
  noteExplicitNavigation,
  noteUserInput,
} from '../src/components/ViewPositionSync';
import { HandoverChip } from '../src/components/HandoverChip';
import { ErrorToasts } from '../src/components/ErrorToasts';
import { DictationPill } from '../src/components/DictationPill';
import { UnreadRecordings } from '../src/components/UnreadRecordings';
import { TimersBar } from '../src/components/TimersBar';
import { CardsBar } from '../src/components/CardsBar';
import { PermissionExplainerModal } from '../src/components/PermissionExplainerModal';
import { useTheme } from '../src/lib/theme';
import { useUiStore } from '../src/stores/uiStore';
import { useVoiceStore } from '../src/stores/voiceStore';
import { showFirstTab } from '../src/lib/workspace';
import { errorCopy } from '@patch/wire';

/** expo-router renders this instead of a white screen when the route tree throws. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps): React.ReactElement {
  return <AppErrorScreen error={error} retry={retry} />;
}

/** Every in-app destination this layout can be asked to open. */
type NavTarget =
  | `/chats/${string}`
  | `/reports/${string}`
  | `/settings/hosts?hostId=${string}`
  | '/new-chat'
  | '/new-chat?call=call'
  | '/share'
  | '/(tabs)/chats'
  | '/(tabs)/settings'
  | '/settings/updates';

/**
 * How long a held navigation waits for the root navigator. Fonts load and the
 * navigator mounts far inside this on a cold start; blowing through it means
 * the app never finished starting, and the destination is genuinely lost.
 */
export const PENDING_NAVIGATION_TIMEOUT_MS = 10_000;

/**
 * Patch Voice (spec/07 § Voice-only app) is this same bundle on another application id:
 * it mounts its own root layout, which sets up and routes to the voice-only screens
 * and nothing of the phone app's. Which app this is never changes while it runs.
 */
export default function Root(): React.ReactElement | null {
  return isVoiceApp() ? <VoiceRootLayout /> : <RootLayout />;
}

function RootLayout(): React.ReactElement | null {
  const router = useRouter();
  useFollowCallSwitch();
  const colors = useTheme();
  const scheme = useColorScheme();
  React.useEffect(() => {
    // Fetch any OTA JS update in the background (no-op in dev / Expo Go). It is
    // only DOWNLOADED — it launches at the next cold start, so startup is never
    // interrupted by a reload (spec/11 § Mobile OTA "NO automatic reload").
    startAppEventSinks();
    startCrashCapture();
    // Updates come from the paired server; set that before anything checks.
    pointUpdatesAtServer();
    void checkForOtaUpdate();
    void bootstrap();
    // Warm the native call-sound player so the first press has no delay.
    preloadCallSounds().catch((e: unknown) =>
      console.error('call sounds warm-up:', (e as Error).message),
    );
    // Android share-sheet entry point (spec/15 ## Mobile equivalent of the
    // menu bar): reads a share that launched the app and subscribes to ones
    // that arrive while it's already running (src/lib/nativeShare.ts).
    initShareIntent();
    // Keep checking while the app stays open — a launch-only check leaves a
    // long-lived app on old JS indefinitely. And keep reading the published
    // APK, which is how a build that needs INSTALLING is noticed.
    const stopOta = startOtaUpdatePolling();
    const stopApk = startPublishedApkPolling();
    return () => {
      stopOta();
      stopApk();
    };
  }, []);

  // Navigation readiness (spec/15 § Push notifications — a tap that arrives
  // before the app can navigate is held, never dropped).
  //
  // The <Stack> below renders on the very first commit, but the navigator is
  // only MARKED ready by the NavigationContainer's own effect, which runs after
  // this component's effects in that same commit — and until then expo-router
  // THROWS ("Attempted to navigate before mounting the Root Layout component")
  // rather than queueing. Both a tapped push and a patch:// launch URL can
  // resolve inside that window, which is why a notification tapped from a
  // killed app used to land on the default screen instead of its chat while a
  // warm tap worked fine.
  //
  // The test is on `.key`, not truthiness: `store.initialize()` pre-seeds
  // `rootState` from the launch URL before anything mounts, and that partial
  // state carries no key.
  //
  // So nothing here navigates directly: destinations go through
  // `navigateWhenReady`, which hands over immediately if the navigator is up
  // and otherwise holds them until it is.
  const rootNavState = useRootNavigationState();
  const navReady = rootNavState?.key !== undefined;
  const navReadyRef = React.useRef(false);
  const heldRoutes = React.useRef<NavTarget[]>([]);
  const heldTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const navigateWhenReady = React.useCallback(
    (route: NavTarget): void => {
      // The user asked for this screen; handover must not replace it.
      noteExplicitNavigation();
      closeViewers();
      // A chat already on screen may have a file in front of it.
      const chatId = /^\/chats\/([^/?#]+)/.exec(route)?.[1];
      if (chatId) showFirstTab({ kind: 'chat', chatId: decodeURIComponent(chatId) });
      if (navReadyRef.current) {
        // `navigate`, not `push`: tapping a notification for the chat already
        // on screen must land on it, not stack a second copy to back out of.
        router.navigate(route);
        return;
      }
      heldRoutes.current.push(route);
      if (heldTimer.current !== null) return;
      heldTimer.current = setTimeout(() => {
        heldTimer.current = null;
        // NO FALLBACK: the destination is lost, so say which one rather than
        // leaving the user on whatever screen the app happened to open.
        for (const lost of heldRoutes.current.splice(0)) {
          useUiStore.getState().pushError(errorCopy.title('couldntOpen'), { detail: lost });
        }
      }, PENDING_NAVIGATION_TIMEOUT_MS);
    },
    [router],
  );

  // A link from the system (launcher shortcut, widget, another app). The
  // intent handler (+native-intent.tsx) carries out or shows every decision
  // that is not a screen; here a screen is opened once the navigator can.
  React.useEffect(() => {
    const act = (url: string | null): void => {
      if (url === null) return;
      const decision = routeLink(url);
      if (decision.kind !== 'screen') return;
      // A device that is a screen shows only its display (spec/16 § Screens):
      // a link, such as a tap on the call notification of the call the display
      // holds, brings the app forward and leaves the display where it is.
      if (getScreenToken() !== null) return;
      navigateWhenReady(decision.route as NavTarget);
    };
    void Linking.getInitialURL().then(act);
    const sub = Linking.addEventListener('url', (e) => act(e.url));
    return () => sub.remove();
  }, [navigateWhenReady]);

  // A share landing in shareStore (cold-start or already-running — see
  // src/lib/nativeShare.ts) routes to the destination picker. Keyed on the
  // pending TEXT itself, not just truthiness, so a second share while the
  // first is still being acted on is not dropped for looking unchanged.
  const pendingShare = useShareStore((s) => s.pending);
  React.useEffect(() => {
    if (pendingShare !== null) navigateWhenReady('/share');
  }, [pendingShare, navigateWhenReady]);

  // Notification-tap deep-link (spec/09 § `### push`, spec/15 § Push
  // notifications). useLastNotificationResponse fires for both a cold-start tap
  // (app killed) and a warm tap, and returns the last response so we navigate
  // to the source chat — or, when the push carried a `deepLink` that the
  // notification's own text names, hand off to the OS to open that external URI
  // instead. A link the text does not name is refused and logged rather than
  // followed; the tap opens the chat. A `kind: 'call'` payload is handled by the
  // push listener / Connection service, not here, so we only act on message
  // notifications.
  const lastResponse = Notifications.useLastNotificationResponse();
  const handledResponseRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!lastResponse) return;
    const id = lastResponse.notification.request.identifier;
    if (handledResponseRef.current === id) return;
    // Safe to mark handled up front only because `navigateWhenReady` cannot
    // drop a destination — it either navigates or holds. Marking it handled
    // ahead of a navigation that could FAIL is what stopped the cold-start tap
    // ever being retried once the navigator did arrive.
    handledResponseRef.current = id;
    const content = lastResponse.notification.request.content;
    const data = content.data ?? {};
    const { action, rejectedDeepLink } = resolveNotificationAction(data, {
      title: content.title,
      body: content.body,
    });
    if (rejectedDeepLink) {
      console.warn(
        `[patch-push] deepLink refused (${rejectedDeepLink.reason}): ${rejectedDeepLink.url} — looked for [${rejectedDeepLink.words.join(', ')}] in "${content.title ?? ''} ${content.body ?? ''}"`,
      );
    }
    if (!action) return;
    if (action.type === 'external') {
      openUntappedLink(action.url);
    } else if (action.type === 'install') {
      // Updates reads the build from the server; a push never names a download.
      navigateWhenReady('/settings/updates');
    } else if (action.type === 'report') {
      navigateWhenReady(`/reports/${encodeURIComponent(action.reportId)}`);
    } else if (action.type === 'host') {
      navigateWhenReady(`/settings/hosts?hostId=${encodeURIComponent(action.hostId)}`);
    } else if (action.type === 'settings') {
      // Account sign-in expired — the accounts live in Settings.
      navigateWhenReady('/(tabs)/settings');
    } else if (action.type === 'batch') {
      // Batch notification (spec/15 § Batch view) — land on the Batch tab,
      // not a chat; setting the mode is what BatchView reads to draw itself.
      useBatchStore.getState().setMode('batch');
      navigateWhenReady('/(tabs)/chats');
    } else {
      navigateWhenReady(action.route as `/chats/${string}`);
    }
  }, [lastResponse, navigateWhenReady]);

  // Polls the server-held batch (spec/15 § Batch view) for the app's whole
  // lifetime, not just while the Chats tab is mounted — the count on the view
  // dropdown has to stay live wherever the user is in the app. The check-in
  // notification itself is a real push, handled above like any other.
  useBatchWatcher();
  const pathname = useCurrentRoute().pathname;
  const onScreen = pathname === '/screen';
  useShakeToCapture(pathname);

  // The New chat widget's mic (spec/15 § Home-screen widgets). A link may only open a
  // screen, so the tap arrives from this app's own widget and not as one.
  React.useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    return onVoiceChatTap(() => navigateWhenReady('/new-chat?call=call'));
  }, [navigateWhenReady]);

  // The status-bar "N ready" chip and the home-screen widgets (spec/15 § Ready chip).
  // Android only; a tablet used as a screen is a display, not the user's phone.
  React.useEffect(() => {
    if (Platform.OS !== 'android' || onScreen) return undefined;
    return startReadySurfaces();
  }, [onScreen]);

  // An answered incoming call opens its chat (spec/15 § Manager incoming-call
  // UX): the call lives inside the chat — its stream is the transcript and its
  // control bar docks there — so answering must land the user on it. Answering
  // the native ring starts the call and then clears `incomingCall`; a decline
  // clears it with no call.
  React.useEffect(
    () =>
      useVoiceStore.subscribe((state, prev) => {
        const answered = prev.incomingCall;
        if (answered === null || state.incomingCall !== null) return;
        if (state.activeSession?.chatId !== answered.chatId) return;
        navigateWhenReady(`/chats/${answered.chatId}`);
      }),
    [navigateWhenReady],
  );

  // Declared AFTER both producers above so that on the very first commit —
  // where `navReadyRef` is still false even on a warm start — anything they
  // hand over is released in that same commit rather than a frame later.
  React.useEffect(() => {
    navReadyRef.current = navReady;
    if (!navReady) return;
    if (heldTimer.current !== null) {
      clearTimeout(heldTimer.current);
      heldTimer.current = null;
    }
    for (const route of heldRoutes.current.splice(0)) router.navigate(route);
  }, [navReady, router]);

  // A held destination outlives the effect above (it is keyed on readiness, not
  // on unmount), so its timer needs clearing separately or it fires into a torn
  // down tree.
  React.useEffect(
    () => () => {
      if (heldTimer.current !== null) clearTimeout(heldTimer.current);
    },
    [],
  );

  useDefaultTextStyle();

  return (
    <SafeAreaProvider>
      {/* Any touch marks the surface in use (spec/05 § Handover). */}
      <View
        style={{ flex: 1 }}
        onStartShouldSetResponderCapture={() => {
          noteUserInput();
          return false;
        }}
      >
        {/* Top-edge safe-area inset applied ONCE, app-wide (spec/15 § Safe area):
          the app draws its own header with headerShown off, so without this the
          wordmark/title/back-bar collide with the status bar on every screen.
          Screens keep their normal space.* gap on top of this inset. The bottom
          inset is claimed here too, once, for every in-tree screen (the tab bar
          and chat composer included): the app draws edge-to-edge, so without it
          the bottom row sits under the system navigation buttons. Nothing
          below this view pads for the nav bar again; a Modal is its own window
          and pads itself. */}
        {/* The bottom inset also grows to the keyboard's height on Android: an
          edge-to-edge window is never resized for the keyboard, so this is what
          keeps the field being typed in above it (lib/keyboardInset.ts). */}
        <RootFrame background={colors.paper}>
          {/* System bars adapt to the scheme: light glyphs on the dark paper,
            dark glyphs on the light paper (spec/15 § Dark mode). */}
          {/* Edge-to-edge: the strip paints the status-bar area, the style picks the glyphs. */}
          <StatusBarStrip scheme={scheme} />
          {/* Pinned above every screen while a call runs (spec/15 § Voice states). */}
          {/* A screen is a display, not a phone (spec/16 § Screens): it draws the
            timers itself and shows no call or handover UI. */}
          {onScreen ? null : <OfflineLine />}
          {onScreen ? null : (
            <SettingsGate quiet>
              <CallStrip />
              <RemoteCallPill />
              <TimersBar />
              <CardsBar />
              <UnreadRecordings />
            </SettingsGate>
          )}
          {/* The call's self-preview floats over the screens, below the call bar (spec/07 § Video on a call). */}
          <View style={{ flex: 1 }}>
            <Stack screenOptions={{ headerShown: false }} screenLayout={gatedScreen}>
              {/* New-chat is an INLINE flow — no slide-up-from-the-bottom animation
                and no dimmed/black overlay. It appears instantly, matching the
                web new-chat's "rendered immediately, no flash" feel (spec/15
                ## New chat flow). */}
              <Stack.Screen name="new-chat" options={{ animation: 'none' }} />
            </Stack>
            <SettingsGate quiet>
              <CallCamera />
            </SettingsGate>
          </View>
          <SettingsGate quiet>
            {onScreen ? null : (
              <>
                <ArtifactViewerHost />
                <ViewPositionSync />
                <HandoverChip />
              </>
            )}
            <TimeZoneOffer />
            <SignInApprovalSheet />
            <DeviceAskSheet />
            <VoiceNoteOverlay />
            <ChatLongPressSheet />
            <TaskSheets />
            <SnoozeSheet />
            <GoalEditorSheet />
            <ContextSheet />
            <NotificationsDrawer />
          </SettingsGate>
          {/* A credential the server REFUSED is terminal, not a link that might
            come back — leave for pairing rather than sit in a shell that can
            never load anything (spec/10 § Surface). */}
          <SignedOutRedirect />
          {/* Queued errors from every failing path (uploads, REST, WS). Without
            this the app pushes errors nowhere and a failure reads as a dead
            control (NO SILENT FAILURE). Mounted last so it draws on top. */}
          {/* A dictation whose input is not on screen: the pill, spec/07. */}
          <SettingsGate quiet>
            <DictationPill />
          </SettingsGate>
          <ErrorToasts />
          {/* A ringing call goes over the toasts: nothing may cover Accept and Decline. */}
          <PermissionExplainerModal />
        </RootFrame>
      </View>
    </SafeAreaProvider>
  );
}
