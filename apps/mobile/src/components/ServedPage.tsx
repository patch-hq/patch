// A page or file the server serves, in a sandboxed WebView with a link on it (lib/servedFile.ts), and what
// the page asks to send its agent. The artifact viewer and the preview viewer both show one.

import React, { useEffect, useRef } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import {
  asksForLink,
  keepPageScroll,
  pageAskIn,
  restorePageScroll,
  usePageAsks,
  useRetryView,
} from '@patch/client';
import { errorCopy } from '@patch/wire';
import { heldTo } from '../lib/heldWebView';
import { PINCH_ZOOM_JS } from '../lib/pinchZoom';
import { usePageSource, type PageSource } from '../lib/servedFile';
import { useTheme } from '../lib/theme';
import { useUiStore } from '../stores/uiStore';
import { NotLoaded } from './NotLoaded';
import { PageAskBar, PageSendsLine } from './PageAskBar';
import { Spinner } from './ui/Spinner';

export function ServedPage({
  url,
  page,
  rev,
  onReload,
  onGone = onReload,
}: {
  /** The server's bare path. */
  url: string;
  /** An agent's HTML page, which may save its state and ask to send to the chat. */
  page: boolean;
  /** Counts the loads: a new one loads the page again. */
  rev: number;
  onReload: () => void;
  /** The system took the page's memory back, which leaves it blank. */
  onGone?: () => void;
}): React.ReactElement {
  const { source, error } = usePageSource(url, page, rev);
  const webView = useRef<React.ComponentRef<typeof WebView>>(null);
  const gate = usePageAsks(page ? url : null, (e) =>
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
    if (asksForLink(said)) onReload();
    keepPageScroll(url, said);
  };
  return (
    <>
      <PageAskBar {...gate} />
      <PageBody
        key={`${url}#${rev}`}
        source={source}
        error={error}
        rev={rev}
        onReload={onReload}
        onGone={onGone}
        webView={webView}
        onMessage={onPageMessage}
        onLoad={() => {
          const restore = restorePageScroll(url);
          if (restore) tellPage(restore);
        }}
      />
      <PageSendsLine {...gate} />
    </>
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
function PageBody({
  source,
  error,
  rev,
  onReload,
  onGone,
  webView,
  onMessage,
  onLoad,
}: {
  source: PageSource | null;
  error: string | null;
  rev: number;
  onReload: () => void;
  onGone: () => void;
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
    onReload,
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
      onRenderProcessGone={onGone}
      onContentProcessDidTerminate={onGone}
      style={{ flex: 1 }}
    />
  );
}
