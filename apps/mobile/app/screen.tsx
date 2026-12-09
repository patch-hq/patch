// The display (spec/16 § Screens): Patch's display page, full-screen. The
// screen follows the sensor between portrait and landscape, stays awake, and the system navigation bar stays where it is, with the
// page kept clear of it (the shell already clears the status bar). Back asks before leaving, since a screen is meant to
// stay up.

import React from 'react';
import { Alert, BackHandler, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import * as ScreenOrientation from 'expo-screen-orientation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { fixed } from '../src/lib/theme';
import { useUiStore } from '../src/stores/uiStore';
import { clearScreenToken, getScreenToken, screenUrl } from '../src/lib/screenMode';
import { ScreenCallHolder } from '../src/lib/screenCall';
import { callEnds } from '../src/lib/callEnds';
import { forgetCallSession, rememberCallSession } from '../src/lib/callRecord';
import {
  onVoiceServiceAction,
  startVoiceAudioService,
  stopVoiceAudioService,
  updateVoiceAudioService,
} from '../src/lib/voiceAudioService';
import { errorCopy } from '@patch/wire';

export default function ScreenRoute(): React.ReactElement {
  useKeepAwake();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const token = getScreenToken();
  const webView = React.useRef<React.ComponentRef<typeof WebView>>(null);

  // A call the page holds gets the call notification and its foreground
  // service, and ends if the display goes away holding it (screenCall.ts).
  const [calls] = React.useState(
    () =>
      new ScreenCallHolder({
        start: startVoiceAudioService,
        update: updateVoiceAudioService,
        stop: stopVoiceAudioService,
        inject: (script) => webView.current?.injectJavaScript(script),
        endSession: (chatId, sessionId) => callEnds.end(chatId, sessionId),
        remember: rememberCallSession,
        forget: forgetCallSession,
        onAction: onVoiceServiceAction,
        fail: (message) =>
          useUiStore.getState().pushError(errorCopy.title('callFailed'), { detail: message }),
      }),
  );
  React.useEffect(() => () => calls.close(), [calls]);

  // A display follows the sensor (its layouts are landscape-first); the rest of
  // the app is portrait (app.config.ts), so leaving puts that back.
  React.useEffect(() => {
    const fail = (e: unknown): void =>
      useUiStore.getState().pushError(errorCopy.failed('update'), { detail: String(e) });
    ScreenOrientation.unlockAsync().catch(fail);
    return () => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(fail);
    };
  }, []);

  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      Alert.alert('Stop using this device as a screen?', undefined, [
        { text: 'Keep showing', style: 'cancel' },
        {
          text: 'Stop',
          style: 'destructive',
          onPress: () => {
            clearScreenToken();
            router.replace('/');
          },
        },
      ]);
      return true;
    });
    return () => sub.remove();
  }, [router]);

  if (token === null) {
    return (
      <View testID="screen-missing" style={{ flex: 1, justifyContent: 'center', padding: 24 }}>
        <Text>This device is not set up as a screen.</Text>
      </View>
    );
  }
  let uri: string;
  try {
    uri = screenUrl(token);
  } catch (e) {
    return (
      <View testID="screen-error" style={{ flex: 1, justifyContent: 'center', padding: 24 }}>
        <Text>{(e as Error).message}</Text>
      </View>
    );
  }
  return (
    <View
      testID="screen-display"
      style={{
        flex: 1,
        backgroundColor: fixed.displayGround,
        paddingBottom: insets.bottom,
      }}
    >
      <WebView
        ref={webView}
        source={{ uri }}
        onMessage={(e) => calls.onMessage(e.nativeEvent.data)}
        style={{ flex: 1, backgroundColor: fixed.displayGround }}
        javaScriptEnabled
        domStorageEnabled
        mediaPlaybackRequiresUserAction={false}
        onError={(e) => Alert.alert('The screen could not load', e.nativeEvent.description)}
      />
    </View>
  );
}
