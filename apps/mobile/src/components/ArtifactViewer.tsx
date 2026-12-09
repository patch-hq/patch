// ArtifactViewer — full-screen in-app view of a published artifact (spec/15 §
// Artifacts; mirrors web's panel/new-tab choice in
// `packages/web/src/lib/openArtifact.ts`, except mobile has no desktop web
// panel to dock into, so the in-app view IS where every artifact opens). A
// sandboxed WebView loads the artifact's served URL; Open in browser hands
// the same URL to the OS browser for anyone who wants it there instead.
//
// Wiring: call `openArtifactViewer(url, title)` from the transcript card or
// the artifact bar's chip, and mount `<ArtifactViewerHost />` once on the
// chat-detail screen (mirrors MessageActions.tsx's store + Host split, so
// both triggers share one modal instance).

import React from 'react';
import {
  ActivityIndicator,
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
import { ExternalLink, X } from 'lucide-react-native';
import { create } from 'zustand';
import { space, typography, useTheme } from '../lib/theme';
import { forgetServed, isRelayed, useLocalUri } from '../lib/servedFile';

interface ArtifactViewerState {
  artifact: { url: string; title: string } | null;
  /** Bumped when the agent republishes the open artifact, to reload it. */
  rev: number;
  open(url: string, title: string): void;
  close(): void;
}

const useArtifactViewerStore = create<ArtifactViewerState>((set) => ({
  artifact: null,
  rev: 0,
  open(url, title) {
    set({ artifact: { url, title } });
  },
  close() {
    set({ artifact: null });
  },
}));

/** Open the full-screen artifact viewer for the artifact served at `url`. */
export function openArtifactViewer(url: string, title: string): void {
  useArtifactViewerStore.getState().open(url, title);
}

/** The agent republished `url`'s artifact: reload the viewer if it is showing it. */
export function refreshArtifactViewer(url: string): void {
  const { artifact, rev } = useArtifactViewerStore.getState();
  if (artifact === null) return;
  const path = (u: string): string => u.split('?')[0] ?? u;
  if (path(artifact.url) !== path(url)) return;
  forgetServed(artifact.url);
  useArtifactViewerStore.setState({ artifact: { ...artifact, url }, rev: rev + 1 });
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
  if (artifact === null) return null;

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
          {isRelayed() ? null : (
            <Pressable
              testID="artifact-viewer-open-browser"
              onPress={() => void Linking.openURL(artifact.url)}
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
      <ActivityIndicator size="large" color={colors.ink2} />
    </View>
  );
}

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
      originWhitelist={['*']}
      allowFileAccess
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
