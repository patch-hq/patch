// ArtifactViewer — full-screen in-app view of a published artifact (spec/15 §
// Artifacts). Mobile has no desktop web panel to dock into, so the in-app view
// IS where every artifact opens. A
// sandboxed WebView loads the artifact with a link on it (lib/servedFile.ts);
// Open in browser hands it to the OS browser for anyone who wants it there.
//
// Wiring: call `openArtifactViewer(path, title)` from the transcript card or
// the artifact bar's chip, and mount `<ArtifactViewerHost />` once on the
// chat-detail screen (the same store + Host split as MessageActions.tsx, so
// both triggers share one modal instance).

import React, { useEffect, useRef, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { QuickMessageBox } from './QuickMessageBox';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { useCoveredBottom } from '../lib/keyboardInset';
import { PINCH_ZOOM_JS } from '../lib/pinchZoom';
import { ExternalLink, Share2, X } from 'lucide-react-native';
import { PageAskBar, PageSendsLine } from './PageAskBar';
import { ArtifactSharePanel } from './ArtifactSharePanel';
import type { ArtifactKey } from '../lib/pads';
import { space, typography, useTheme } from '../lib/theme';
import {
  asksForLink,
  keepPageScroll,
  pageAskIn,
  pageLink,
  restorePageScroll,
  useRetryView,
  usePageAsks,
} from '@patch/client';
import { NotLoaded } from './NotLoaded';
import { errorCopy } from '@patch/wire';
import {
  absoluteUrl,
  isRelayed,
  servedUrl,
  usePageSource,
  type PageSource,
} from '../lib/servedFile';
import { heldTo } from '../lib/heldWebView';
import { useUiStore } from '../stores/uiStore';
import { artifactAddress, useArtifactViewerStore } from '../stores/artifactViewerStore';
import { Spinner } from './ui/Spinner';
import { Viewer } from './ui/Viewer';

/** Open the full-screen artifact viewer for the file at the server path `url`. */
export function openArtifactViewer(
  url: string,
  title: string,
  key?: ArtifactKey,
  page?: boolean,
): void {
  useArtifactViewerStore.getState().open(url, title, key, page);
}

/** Hand the file at `address` to the OS, with a link on it; `page` as in the viewer. */
export function openOutside(address: string, page = false): void {
  const url =
    page && address.startsWith('/') ? pageLink(address).then(absoluteUrl) : servedUrl(address);
  url
    .then((u) => Linking.openURL(u))
    .catch((e: Error) => useUiStore.getState().pushError(errorCopy.failed('open'), { detail: e }));
}

/**
 * Open a served file the best way this route allows: handed to the OS on a
 * direct route, shown in the in-app viewer on a relayed one (the OS cannot reach
 * a server that is only there through the tunnel).
 */
export function openServed(url: string, title: string): void {
  if (isRelayed()) openArtifactViewer(url, title, undefined, false);
  else openOutside(url);
}

/** Test seam: back to closed. */
export function __resetArtifactViewer(): void {
  useArtifactViewerStore.setState({ artifact: null, rev: 0 });
}

/**
 * `chatId` is the chat the viewer was opened from: messages typed under the page go there. Opened
 * from outside a chat, they go to the artifact's own.
 */
export function ArtifactViewerHost({ chatId }: { chatId?: string }): React.ReactElement | null {
  const colors = useTheme();
  const top = useSafeAreaInsets().top;
  const covered = useCoveredBottom();
  const artifact = useArtifactViewerStore((s) => s.artifact);
  const close = useArtifactViewerStore((s) => s.close);
  const rev = useArtifactViewerStore((s) => s.rev);
  const { source, error } = usePageSource(artifact?.url ?? null, artifact?.page === true, rev);
  const webView = useRef<React.ComponentRef<typeof WebView>>(null);
  const gate = usePageAsks(artifact?.page ? artifact.url : null, (e) =>
    useUiStore.getState().pushError(errorCopy.failed('send'), { detail: e }),
  );
  const { ask, flush } = gate;
  // The app may be stopped once it is put away, before what waits has gone.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') flush();
    });
    return () => sub.remove();
  }, [flush]);
  // A WebView page has no parent window: its own is where it listens for what the app says.
  const tellPage = (message: object): void =>
    webView.current?.injectJavaScript(`window.postMessage(${JSON.stringify(message)},'*');true;`);
  // Any frame inside the page can post here too, so nothing it says is more than a request.
  const onPageMessage = (e: WebViewMessageEvent): void => {
    let said: unknown;
    try {
      said = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    const asked = pageAskIn(said, tellPage);
    if (asked) ask(asked);
    if (asksForLink(said)) useArtifactViewerStore.setState({ rev: rev + 1 });
    if (artifact) keepPageScroll(artifact.url, said);
  };
  const [sharing, setSharing] = useState(false);
  const [shared, setShared] = useState(false);
  const key = artifact?.key;
  const talkTo = chatId ?? key?.chatId;
  useEffect(() => {
    setSharing(false);
    setShared(false);
  }, [key?.chatId, key?.artifactId]);
  if (artifact === null) return null;
  // A published artifact opens outside the app at the address that needs sign-in.
  const openInBrowser = (): void => {
    if (key) void Linking.openURL(absoluteUrl(artifactAddress(artifact.url)));
    else openOutside(artifact.url, artifact.page);
  };

  return (
    <Viewer testID="artifact-viewer" animationType="slide" onClose={close}>
      {/* A Modal is its own window: the keyboard does not resize it (pad past it) and
          it draws under the status and navigation bars (pad past both). */}
      <View
        testID="artifact-viewer-frame"
        style={{
          flex: 1,
          backgroundColor: colors.paper,
          paddingTop: top,
          paddingBottom: covered,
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
              onPress={openInBrowser}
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
        <PageAskBar {...gate} />
        <ArtifactBody
          key={`${artifact.url}#${rev}`}
          source={source}
          error={error}
          rev={rev}
          webView={webView}
          onMessage={onPageMessage}
          onLoad={() => {
            const restore = restorePageScroll(artifact.url);
            if (restore) tellPage(restore);
          }}
        />
        <PageSendsLine {...gate} />
        {talkTo === undefined ? null : <QuickMessageBox chatId={talkTo} />}
      </View>
    </Viewer>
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

/** The scheme and host of a URL. */
const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i;

/** The page area: spinner while fetching or loading, a message if either fails. */
function ArtifactBody({
  source,
  error,
  rev,
  webView,
  onMessage,
  onLoad,
}: {
  source: PageSource | null;
  error: string | null;
  rev: number;
  webView: React.Ref<React.ComponentRef<typeof WebView>>;
  onMessage: (e: WebViewMessageEvent) => void;
  onLoad: () => void;
}): React.ReactElement {
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const message = error ?? loadError;
  const { view, retry } = useRetryView(
    {
      hasValue: !!source && loadError === null,
      pending: message === null,
      error: message === null ? null : `Could not load this file: ${message}`,
    },
    () => useArtifactViewerStore.setState({ rev: rev + 1 }),
  );
  if (view === 'failed' || view === 'waiting' || view === 'slow') {
    return (
      <View testID={view === 'failed' ? 'artifact-viewer-error' : 'artifact-viewer-waiting'}>
        <NotLoaded
          view={view}
          error={message === null ? null : `Could not load this file: ${message}`}
          onRetry={retry}
        />
      </View>
    );
  }
  if (!source) return <Loading />;
  const uri = 'uri' in source ? source.uri : null;
  // A copy in this app's cache (servedFile.ts), beside every other file the app was served.
  const isCopy = uri?.startsWith('file:') === true;
  return (
    <WebView
      key={rev}
      ref={webView}
      onMessage={onMessage}
      onLoad={onLoad}
      testID="artifact-viewer-webview"
      source={source}
      {...heldTo(uri === null ? null : `${ORIGIN.exec(uri)![0]}/`)}
      // Nothing that may read files may run script (an SVG can carry one).
      allowFileAccess={isCopy}
      javaScriptEnabled={!isCopy}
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
