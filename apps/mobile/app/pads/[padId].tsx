// One Pad (spec/14 § Pads). The editor — View/Edit,
// Select/Note/Draw, the screen list, the numbered changes and Send — is the
// Pad's own page, served by the server from a signed URL and shown in a
// WebView. The header around it is Patch's: the Pad's name (tap to rename), the
// app and chat it belongs to, a way to that chat, and Delete (confirmed).
//
// The editor is a live page holding the design in a sandboxed frame it talks to
// by messages, so it needs a direct route to the server; over a relay there is
// no origin for the WebView to load, and the screen says so rather than
// showing a blank frame.

import React from 'react';
import {
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { randomUUID } from 'expo-crypto';
import { ArrowLeft, MessageSquare, Trash2 } from 'lucide-react-native';
import { api } from '../../src/api/rest';
import { apiUrl } from '../../src/config';
import { isRelayed } from '../../src/lib/servedFile';
import {
  answerPadEditor,
  usePadFrameUrl,
  padCopy,
  submitChange,
  useChatStore,
  useLaneChanges,
  useLinkDown,
  useLoad,
  usePresenceStore,
} from '@patch/client';
import { NotLoaded } from '../../src/components/NotLoaded';
import { hasOpenedPad, markPadOpened } from '../../src/lib/padOpened';
import { heldTo } from '../../src/lib/heldWebView';
import { useUiStore } from '../../src/stores/uiStore';
import { useGoBack } from '../../src/lib/goBack';
import { QuickMessageBox } from '../../src/components/QuickMessageBox';
import { padBadge, padLinkTarget } from '../../src/lib/pads';
import { space, textMin, typography, useTheme } from '../../src/lib/theme';
import { errorCopy } from '@patch/wire';
import { confirmDestructive } from '../../src/lib/dialogs';

export const PAD_POLL_MS = 5000;

/**
 * Runs in the editor's page before anything else. A WebView page has no parent
 * window, so what the editor says to its surface arrives at its own window:
 * this passes those messages to the app. Every frame in a WebView can reach the
 * app's message channel, the design's included, so each message carries a key
 * only this script holds, and it runs in the Pad's editor alone: `pad` and then one
 * link, whichever link that is. The design's own files are deeper under the same address.
 */
export const padBridge = (key: string, pad: string): string => `(function(){
var pad=${JSON.stringify(pad)};
if(location.href.indexOf(pad)!==0||!/^[^/?#]+\\/([?#]|$)/.test(location.href.slice(pad.length)))return;
var key=${JSON.stringify(key)};
window.addEventListener('message',function(e){
  if(e.source!==window||!e.data)return;
  window.ReactNativeWebView.postMessage(JSON.stringify({key:key,message:e.data}));
});
})();true;`;

/** Everything the editor loads is under this address: itself, and the design it frames. */
const PAD_PAGES = '/api/padx/';
const padPages = (uri: string): string => uri.slice(0, uri.indexOf(PAD_PAGES) + PAD_PAGES.length);

export default function PadScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const { padId } = useLocalSearchParams<{ padId: string }>();
  const goBack = useGoBack('/pads' as Href);
  const copy = useLoad(padCopy(padId));
  const [name, setName] = React.useState<string | null>(null);
  const [frameError, setFrameError] = React.useState<string | null>(null);
  const webView = React.useRef<React.ComponentRef<typeof WebView>>(null);
  const bridgeKey = React.useMemo(() => randomUUID(), []);
  const { frameUrl, relink } = usePadFrameUrl(padId, copy.value?.frameUrl);
  // Any frame in the WebView can post here, the design's included: what does
  // not carry the bridge's key, in the bridge's shape, is not the editor's.
  const onEditorMessage = (e: WebViewMessageEvent): void => {
    let said: { key?: unknown; message?: unknown } | null;
    try {
      said = JSON.parse(e.nativeEvent.data) as typeof said;
    } catch {
      return;
    }
    if (typeof said !== 'object' || said?.key !== bridgeKey) return;
    const message = said.message as { type?: unknown; id?: unknown } | null;
    if (message?.type === 'pad:relink' && message.id === padId) {
      relink();
      void padCopy(padId).refresh();
      return;
    }
    void answerPadEditor(padId, said.message, api.sendPad)?.then((reply) =>
      webView.current?.injectJavaScript(`window.postMessage(${JSON.stringify(reply)},'*');true;`),
    );
  };
  const linkDown = useLinkDown();
  const hasInternet = usePresenceStore((s) => s.hasInternet);
  // The same notion of offline as the quiet line: no internet. A link down with internet is still tried.
  const offline = linkDown && !hasInternet;
  const renamed = useLaneChanges(padId).flatMap(({ entry }) => {
    const to = entry.kind === 'change' ? (entry.body as { name?: string }).name : undefined;
    return to === undefined ? [] : [to];
  });
  const pad =
    copy.value === undefined ? null : { ...copy.value, name: renamed.at(-1) ?? copy.value.name };
  const chatName = useChatStore((s) => (pad ? (s.chats[pad.chatId]?.name ?? pad.chatId) : ''));

  // A page that could not load while the link was down is tried again when it returns.
  React.useEffect(() => {
    if (!linkDown) setFrameError(null);
  }, [linkDown]);

  React.useEffect(() => {
    void padCopy(padId).refresh();
    const t = setInterval(() => void padCopy(padId).refresh(), PAD_POLL_MS);
    return () => clearInterval(t);
  }, [padId]);

  const rename = (next: string): void => {
    setName(null);
    const trimmed = next.trim();
    if (!pad || trimmed === '' || trimmed === pad.name) return;
    void submitChange('pad.patch', { id: padId, name: trimmed });
  };

  const remove = (): void => {
    confirmDestructive({
      title: 'Delete this Pad?',
      message: 'Its screens and any changes not yet sent are removed.',
      action: 'Delete',
      onConfirm: () => {
        api
          .deletePad(padId)
          .then(goBack, (e: Error) =>
            useUiStore.getState().pushError(errorCopy.failed('delete'), { detail: e }),
          );
      },
    });
  };

  if (pad === null) {
    return (
      <View testID="pad-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            paddingTop: space.md,
            paddingHorizontal: space.md,
            paddingBottom: space.sm,
          }}
        >
          <Pressable
            testID="pad-back"
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={goBack}
            hitSlop={space.sm}
          >
            <ArrowLeft size={22} color={colors.ink2} />
          </Pressable>
          <Text numberOfLines={1} style={{ ...typography.title, color: colors.ink }}>
            Pad
          </Text>
        </View>
        <NotLoaded
          view={copy.view}
          error={copy.view === 'failed' ? `Failed to load this pad: ${copy.error}` : null}
          onRetry={() => void copy.retry()}
        />
      </View>
    );
  }

  const badge = padBadge(pad);
  const uri = apiUrl(frameUrl ?? pad.frameUrl);
  return (
    <KeyboardAvoidingView
      testID="pad-screen"
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: colors.paper }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingTop: space.md,
          paddingHorizontal: space.md,
          paddingBottom: space.sm,
        }}
      >
        <Pressable
          testID="pad-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={goBack}
          hitSlop={space.sm}
        >
          <ArrowLeft size={22} color={colors.ink2} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          {name !== null ? (
            <TextInput
              testID="pad-name-input"
              accessibilityLabel="Pad name"
              value={name}
              autoFocus
              onChangeText={setName}
              onSubmitEditing={() => rename(name)}
              onBlur={() => rename(name)}
              style={{
                color: colors.ink,
                borderBottomWidth: 1,
                borderColor: colors.divider,
                ...typography.title,
              }}
            />
          ) : (
            <Pressable
              testID="pad-name"
              accessibilityRole="button"
              accessibilityLabel="Rename pad"
              onPress={() => setName(pad.name)}
            >
              <Text numberOfLines={1} style={{ ...typography.title, color: colors.ink }}>
                {pad.name}
              </Text>
            </Pressable>
          )}
          <Text numberOfLines={1} style={{ color: colors.ink3, fontSize: textMin }}>
            {[pad.app, chatName, badge].filter(Boolean).join(' · ')}
          </Text>
        </View>
        <Pressable
          testID="pad-open-chat"
          accessibilityRole="button"
          accessibilityLabel="Open chat"
          onPress={() => router.push(`/chats/${pad.chatId}` as Href)}
          hitSlop={space.sm}
        >
          <MessageSquare size={20} color={colors.ink2} />
        </Pressable>
        <Pressable
          testID="pad-delete"
          accessibilityRole="button"
          accessibilityLabel="Delete pad"
          onPress={remove}
          disabled={linkDown}
          hitSlop={space.sm}
        >
          <Trash2 size={20} color={colors.ink2} />
        </Pressable>
      </View>
      {pad.screensError ? (
        <Text testID="pad-screens-error" style={{ color: colors.red, padding: space.md }}>
          This pad&apos;s screens could not be read: {pad.screensError}
        </Text>
      ) : isRelayed() ? (
        <Text testID="pad-relayed" style={{ color: colors.red, padding: space.md }}>
          The Pad editor needs a direct connection to the server; this phone reaches it through a
          relay.
        </Text>
      ) : offline && (frameError !== null || !hasOpenedPad(padId)) ? (
        <NotLoaded view="waiting" />
      ) : frameError !== null ? (
        <Text testID="pad-frame-error" style={{ color: colors.red, padding: space.md }}>
          The Pad editor failed to load: {frameError}
        </Text>
      ) : (
        // No borderRadius: on Android it makes the WebView paint white.
        <WebView
          testID="pad-webview"
          ref={webView}
          source={{ uri }}
          injectedJavaScriptBeforeContentLoaded={padBridge(bridgeKey, uri.replace(/[^/]+\/$/, ''))}
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly
          onMessage={onEditorMessage}
          {...heldTo(padPages(uri))}
          javaScriptEnabled
          domStorageEnabled
          // A link in a screen asks for a new window; it opens in the browser, not in here.
          onOpenWindow={(e) => {
            try {
              void Linking.openURL(padLinkTarget(e.nativeEvent.targetUrl)).catch((err: Error) =>
                useUiStore.getState().pushError(errorCopy.failed('share'), { detail: err }),
              );
            } catch (err) {
              useUiStore.getState().pushError(errorCopy.failed('share'), { detail: err as Error });
            }
          }}
          onLoad={() => markPadOpened(padId)}
          onError={(e) => setFrameError(e.nativeEvent.description)}
          onHttpError={(e) =>
            setFrameError(`HTTP ${e.nativeEvent.statusCode} from ${e.nativeEvent.url}`)
          }
          onRenderProcessGone={() => setFrameError('the WebView process was killed')}
          style={{ flex: 1 }}
        />
      )}
      <QuickMessageBox chatId={pad.chatId} />
    </KeyboardAvoidingView>
  );
}
