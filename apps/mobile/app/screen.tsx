// The display (spec/16 § Screens): Patch's display page, full-screen. The
// screen follows the sensor between portrait and landscape, stays awake, and the system navigation bar stays where it is, with the
// page kept clear of it (the shell already clears the status bar). Back asks before leaving, since a screen is meant to
// stay up.

import React from 'react';
import { Appearance, BackHandler, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { useKeepAwake } from 'expo-keep-awake';
import * as ScreenOrientation from 'expo-screen-orientation';
import { WebView } from 'react-native-webview';
import { useTheme } from '../src/lib/theme';
import { useUiStore } from '../src/stores/uiStore';
import { clearScreenToken, getScreenToken, screenUrl } from '../src/lib/screenMode';
import { useFootColor } from '../src/lib/statusBarTone';
import { heldTo } from '../src/lib/heldWebView';
import { ScreenCallHolder } from '../src/lib/screenCall';
import {
  onVoiceServiceAction,
  startVoiceAudioService,
  stopVoiceAudioService,
  updateVoiceAudioService,
} from '../src/lib/voiceAudioService';
import { errorCopy } from '@patch/wire';
import { displaySchemeAt } from '@patch/wire/screen-call';
import { confirmDestructive, reportFailure } from '../src/lib/dialogs';

export default function ScreenRoute(): React.ReactElement {
  useKeepAwake();
  const router = useRouter();
  const colors = useTheme();
  const token = getScreenToken();
  const webView = React.useRef<React.ComponentRef<typeof WebView>>(null);

  // A call the page holds gets the call notification and its foreground
  // service for as long as it holds it (screenCall.ts).
  const [calls] = React.useState(
    () =>
      new ScreenCallHolder(
        {
          start: startVoiceAudioService,
          update: updateVoiceAudioService,
          stop: stopVoiceAudioService,
          inject: (script) => webView.current?.injectJavaScript(script),
          onAction: onVoiceServiceAction,
          foot: (color) => useFootColor.setState({ color }),
          fail: (message) =>
            useUiStore.getState().pushError(errorCopy.title('callFailed'), { detail: message }),
        },
        randomUUID(),
      ),
  );
  React.useEffect(
    () => () => {
      calls.close();
      useFootColor.setState({ color: null });
    },
    [calls],
  );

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

  // The page is dark from 19:00 to 07:00; the app's own scheme goes with it, so the status
  // and navigation bars around the page match it. Leaving gives the scheme back to the OS.
  React.useEffect(() => {
    const follow = (): void => Appearance.setColorScheme(displaySchemeAt(new Date()));
    follow();
    const every = setInterval(follow, 30_000);
    return () => {
      clearInterval(every);
      Appearance.setColorScheme('unspecified');
    };
  }, []);

  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      confirmDestructive({
        title: 'Stop using this device as a screen?',
        cancel: 'Keep showing',
        action: 'Stop',
        onConfirm: () => {
          clearScreenToken();
          router.replace('/');
        },
      });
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
        backgroundColor: colors.paper,
      }}
    >
      <WebView
        ref={webView}
        source={{ uri }}
        {...heldTo(uri.slice(0, uri.indexOf('/app/') + 1))}
        onMessage={(e) => calls.onMessage(e.nativeEvent.data)}
        injectedJavaScriptBeforeContentLoaded={calls.keyScript(uri.split('#')[0]!)}
        injectedJavaScriptBeforeContentLoadedForMainFrameOnly
        style={{ flex: 1, backgroundColor: colors.paper }}
        javaScriptEnabled
        domStorageEnabled
        mediaPlaybackRequiresUserAction={false}
        onError={(e) => reportFailure('load', e.nativeEvent.description)}
      />
    </View>
  );
}
