// ArtifactViewer — full-screen in-app view of a published artifact (spec/15 §
// Artifacts). Mobile has no desktop web panel to dock into, so the in-app view
// IS where every artifact opens. A
// sandboxed WebView loads the artifact's served URL; Open in browser hands
// the same URL to the OS browser for anyone who wants it there instead.
//
// Wiring: call `openArtifactViewer(url, title)` from the transcript card or
// the artifact bar's chip, and mount `<ArtifactViewerHost />` once on the
// chat-detail screen (the same store + Host split as MessageActions.tsx, so
// both triggers share one modal instance).

import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { QuickMessageBox } from './QuickMessageBox';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { PINCH_ZOOM_JS } from '../lib/pinchZoom';
import { ExternalLink, Share2, X } from 'lucide-react-native';
import { ArtifactSharePanel } from './ArtifactSharePanel';
import type { ArtifactKey } from '../lib/pads';
import { space, typography, useTheme } from '../lib/theme';
import { isRelayed, useLocalUri } from '../lib/servedFile';
import { artifactAddress, useArtifactViewerStore } from '../stores/artifactViewerStore';
import { Spinner } from './ui/Spinner';

/** Open the full-screen artifact viewer for the artifact served at `url`. */
export function openArtifactViewer(url: string, title: string, key?: ArtifactKey): void {
  useArtifactViewerStore.getState().open(url, title, key);
}

/**
 * Open a served file the best way this route allows: handed to the OS on a
 * direct route, shown in the in-app viewer on a relayed one (the OS cannot reach
 * a server that is only there through the tunnel).
 */
export function openServed(url: string, title: string): void {
  if (isRelayed()) openArtifactViewer(url, title);
  else void Linking.openURL(url);
}

/** Test seam: back to closed. */
export function __resetArtifactViewer(): void {
  useArtifactViewerStore.setState({ artifact: null, rev: 0 });
}

/** `chatId` is the chat the viewer was opened from: messages typed under the page go there. */
export function ArtifactViewerHost({ chatId }: { chatId: string }): React.ReactElement | null {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const artifact = useArtifactViewerStore((s) => s.artifact);
  const close = useArtifactViewerStore((s) => s.close);
  const rev = useArtifactViewerStore((s) => s.rev);
  const { uri: shown, error } = useLocalUri(artifact?.url ?? null, rev);
  const [sharing, setSharing] = useState(false);
  const [shared, setShared] = useState(false);
  const key = artifact?.key;
  useEffect(() => {
    setSharing(false);
    setShared(false);
  }, [key?.chatId, key?.artifactId]);
  if (artifact === null) return null;
  // A published artifact opens outside the app at the address that needs sign-in.
  const browserUrl = key ? artifactAddress(artifact.url) : artifact.url;

  return (
    <Modal testID="artifact-viewer" visible animationType="slide" onRequestClose={close}>
      {/* A Modal is its own window: the keyboard does not resize it (pad past it) and
          it draws under the status and navigation bars (pad past both). */}
      <KeyboardAvoidingView
        behavior="padding"
        style={{
          flex: 1,
          backgroundColor: colors.paper,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: space.sm,
            paddingVertical: space.sm,
            borderBottomWidth: 1,
            borderColor: colors.divider,
          }}
        >
          <Text
            testID="artifact-viewer-title"
            numberOfLines={1}
            style={{ ...typography.title, color: colors.ink, flex: 1 }}
          >
            {artifact.title}
          </Text>
          {key ? (
            <Pressable
              testID="artifact-viewer-share"
              onPress={() => setSharing((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel="Share"
              accessibilityState={{ expanded: sharing }}
              hitSlop={space.sm}
              style={{ padding: space.sm }}
            >
              <Share2 size={20} color={shared ? colors.leaf : colors.ink} />
            </Pressable>
          ) : null}
          {isRelayed() ? null : (
            <Pressable
              testID="artifact-viewer-open-browser"
              onPress={() => void Linking.openURL(browserUrl)}
              accessibilityRole="button"
              accessibilityLabel="Open in browser"
              hitSlop={space.sm}
              style={{ padding: space.sm }}
            >
              <ExternalLink size={20} color={colors.ink} />
            </Pressable>
          )}
          <Pressable
            testID="artifact-viewer-close"
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel="Close artifact"
            hitSlop={space.sm}
            style={{ padding: space.sm }}
          >
            <X size={22} color={colors.ink} />
          </Pressable>
        </View>
        {key && sharing ? <ArtifactSharePanel artifact={key} onShared={setShared} /> : null}
        <ArtifactBody key={`${artifact.url}#${rev}`} shown={shown} error={error} rev={rev} />
        <QuickMessageBox chatId={chatId} />
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Loading(): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="artifact-viewer-loading"
      style={{ ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' }}
    >
      <Spinner color={colors.ink2} size={32} />
    </View>
  );
}

/** The scheme and host of a URL: what react-native-webview matches `originWhitelist` against. */
const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i;

/** The page area: spinner while fetching or loading, a message if either fails. */
function ArtifactBody({
  shown,
  error,
  rev,
}: {
  shown: string | null;
  error: string | null;
  rev: number;
}): React.ReactElement {
  const colors = useTheme();
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const message = error ?? loadError;
  if (message !== null) {
    return (
      <Text testID="artifact-viewer-error" style={{ color: colors.red, padding: space.md }}>
        Could not load this file: {message}
      </Text>
    );
  }
  if (!shown) return <Loading />;
  return (
    <WebView
      key={rev}
      testID="artifact-viewer-webview"
      source={{ uri: shown }}
      // Only the page itself loads in here: a link to anywhere else goes to the OS.
      originWhitelist={[ORIGIN.exec(shown)![0]]}
      // On a relayed route the page is a copy in this app's cache (servedFile.ts).
      allowFileAccess={isRelayed()}
      scalesPageToFit
      injectedJavaScriptBeforeContentLoaded={PINCH_ZOOM_JS}
      injectedJavaScript={PINCH_ZOOM_JS}
      startInLoadingState
      renderLoading={() => <Loading />}
      onError={(e) => setLoadError(e.nativeEvent.description)}
      onHttpError={(e) => setLoadError(`HTTP ${e.nativeEvent.statusCode}`)}
      style={{ flex: 1 }}
    />
  );
}
