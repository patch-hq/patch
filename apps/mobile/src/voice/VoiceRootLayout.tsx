// Patch Voice's root layout (spec/07 § Voice-only app): what the phone app's
// layout sets up, minus everything a voice-only app has no use for — no push, no
// share intent, no ready chip or widgets, no handover, no incoming-call sheet. It
// keeps updating (OTA and new APKs), the call strip and the toasts, and sends
// anything that is not a voice screen back to Chats.

import { SettingsGate, gatedScreen } from '../components/SettingsGate';
import React from 'react';
import { View, useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Stack, useRouter, type Href } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { errorCopy } from '@patch/wire';
import { CallStrip } from '../components/CallStrip';
import { ErrorToasts } from '../components/ErrorToasts';
import { PermissionExplainerModal } from '../components/PermissionExplainerModal';
import { RootFrame, StatusBarStrip, useDefaultTextStyle } from '../components/RootFrame';
import { SignedOutRedirect } from '../components/SignedOutRedirect';
import { getRoute } from '../config';
import { bootstrap } from '../lib/bootstrap';
import { preloadCallSounds } from '../lib/callSounds';
import { startAppEventSinks } from '../lib/appEventSinks';
import { startCrashCapture } from '../lib/crashReport';
import { loadCredential } from '../lib/credential';
import { onCallScreen } from '../lib/appVariant';
import { useFollowCallSwitch } from '../lib/callSwitchFollow';
import { useCurrentRoute } from '../lib/currentRoute';
import { checkForOtaUpdate, startOtaUpdatePolling } from '../lib/otaUpdates';
import { startPublishedApkPolling } from '../lib/publishedApk';
import { installRelayTransport } from '../lib/relayTransport';
import { useTheme } from '../lib/theme';
import { pointUpdatesAtServer } from '../lib/updateSource';
import { useChatStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { useVoiceStore } from '../stores/voiceStore';
import { noteCallStart } from './callWords';
import { onVoicePaired } from './pairLink';
import { voiceRouteRedirect } from './routes';

// Before anything makes a request: a device paired through a relay reaches its
// server by a placeholder address this teaches `fetch` and `WebSocket` to carry.
installRelayTransport();

/** Remember where each call began, so its screen shows the words of that call only. */
function trackCallStarts(): () => void {
  const note = (): void => {
    const session = useVoiceStore.getState().activeSession;
    if (session === null) return;
    noteCallStart(session.callId, {
      seq: useChatStore.getState().chats[session.chatId]?.lastSeq ?? 0,
      at: session.startedAt,
    });
  };
  note();
  return useVoiceStore.subscribe((now, prev) => {
    if (now.activeSession?.callId !== prev.activeSession?.callId) note();
  });
}

function VoiceCallStrip(): React.ReactElement | null {
  const { pathname } = useCurrentRoute();
  const chatId = useVoiceStore((s) => s.activeSession?.chatId ?? null);
  if (chatId !== null && onCallScreen(pathname, chatId)) return null;
  return <CallStrip />;
}

export function VoiceRootLayout(): React.ReactElement {
  const colors = useTheme();
  const scheme = useColorScheme();
  const router = useRouter();
  useFollowCallSwitch();
  useDefaultTextStyle();

  React.useEffect(() => {
    startAppEventSinks();
    startCrashCapture();
    // Updates come from the paired server; set that before anything checks.
    pointUpdatesAtServer();
    void checkForOtaUpdate();
    void bootstrap().catch((e: Error) =>
      useUiStore.getState().pushError(errorCopy.title('connectionSetupFailed'), { detail: e }),
    );
    preloadCallSounds().catch((e: unknown) =>
      console.error('call sounds warm-up:', (e as Error).message),
    );
    const stopOta = startOtaUpdatePolling();
    const stopApk = startPublishedApkPolling();
    const stopCalls = trackCallStarts();
    // A pairing link has paired this app (app/+native-intent.tsx): land on Chats.
    const stopPaired = onVoicePaired(() => router.replace('/voice'));
    return () => {
      stopOta();
      stopApk();
      stopCalls();
      stopPaired();
    };
  }, [router]);

  // Anything that is not a voice screen goes home (src/voice/routes.ts).
  const { ready, pathname } = useCurrentRoute();
  React.useEffect(() => {
    if (!ready || pathname === '') return;
    const to = voiceRouteRedirect(pathname, loadCredential() !== null && getRoute() !== null);
    if (to !== null) router.replace(to as Href);
  }, [ready, pathname, router]);

  // "Patch Voice is ready to install", tapped: Settings' Updates gets the build
  // from the server, so a notification never names a download.
  const last = Notifications.useLastNotificationResponse();
  const handled = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!ready || !last) return;
    const id = last.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;
    if (last.notification.request.content.data?.['kind'] === 'app-update') {
      router.navigate('/voice/settings');
    }
  }, [ready, last, router]);

  return (
    <SafeAreaProvider>
      <RootFrame background={colors.paper}>
        <StatusBarStrip scheme={scheme} />
        {/* The call strip tops every other screen while a call runs; the call screen has its own panel. */}
        <SettingsGate quiet>
          <VoiceCallStrip />
        </SettingsGate>
        <View style={{ flex: 1 }}>
          <Stack screenOptions={{ headerShown: false }} screenLayout={gatedScreen} />
        </View>
        {/* A credential the server refused is terminal: leave for first run. */}
        <SignedOutRedirect />
        <ErrorToasts />
        <PermissionExplainerModal />
      </RootFrame>
    </SafeAreaProvider>
  );
}
