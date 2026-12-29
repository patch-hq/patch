// The editor of one file: a WebView page running CodeMirror, tied to the file's state in packages/client.
// Everything about files (content, version, saving, conflicts) is the store's; this renders, relays and
// leaves safely. `EditorBridge` holds the rules for what crosses between the two.

import { api, fileKey, useFilesStore } from '@patch/client';
import { errorCopy } from '@patch/wire';
import React from 'react';
import { AppState } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { EditorBridge } from '../../lib/editorBridge';
import {
  EDITOR_PAGE,
  editorTheme,
  pageCall,
  parsePageMessage,
  type PageCommand,
} from '../../lib/editorPage';
import { heldTo } from '../../lib/heldWebView';
import { useTheme } from '../../lib/theme';
import { useUiStore } from '../../stores/uiStore';

export interface FileEditorHandle {
  find(): void;
  /** Bring a line into view, with the cursor on it. */
  goTo(line: number): void;
  /** Leaving: resolves once the page's latest text is held, ready to be saved. */
  flush(): Promise<void>;
}

export const FileEditor = React.forwardRef<
  FileEditorHandle,
  {
    hostId: string;
    path: string;
    at?: { line?: number; find?: string; top?: number };
    /** How far the page is scrolled, once it settles. */
    onScroll(top: number): void;
    onCursor(position: { line: number; col: number }): void;
  }
>(function FileEditor({ hostId, path, at, onCursor, onScroll }, ref) {
  const colors = useTheme();
  const web = React.useRef<React.ComponentRef<typeof WebView>>(null);
  const ready = React.useRef(false);
  const file = useFilesStore((s) => s.files[fileKey(hostId, path)]);

  const send = React.useCallback((command: PageCommand): void => {
    web.current?.injectJavaScript(pageCall(command));
  }, []);

  // One bridge per opened file: the screen is keyed by it.
  const bridge = React.useMemo(
    () =>
      new EditorBridge({
        path,
        ...(at && { at }),
        send,
        edit: (source) => useFilesStore.getState().edit(hostId, path, source),
        onCursor,
        onScroll,
        onChunks: () => {},
        onError: (message) =>
          useUiStore
            .getState()
            .pushError(errorCopy.title('fileEditorFailed'), { detail: new Error(message) }),
      }),
    [hostId, path],
  );

  React.useImperativeHandle(
    ref,
    () => ({
      find: () => send({ type: 'find' }),
      goTo: (line) => send({ type: 'goto', line }),
      flush: () => bridge.flush(),
    }),
    [send, bridge],
  );

  React.useEffect(() => {
    void useFilesStore.getState().open(hostId, path, { mounted: true });
    void api
      .hostFileHead(hostId, path)
      .then((head) => bridge.setHead(head.hasBaseline ? (head.content ?? null) : null));
    // The text is the store's to keep once the screen is gone.
    return () => void useFilesStore.getState().release(hostId, path);
  }, [hostId, path, bridge]);

  const content = file?.content ?? null;
  const dirty = file?.dirty ?? false;
  const conflict = file?.conflict ?? null;
  const draft = file?.draft ?? null;
  React.useEffect(() => {
    bridge.update({ content, dirty, draft, conflict });
  }, [bridge, content, dirty, draft, conflict]);

  React.useEffect(() => {
    if (ready.current) send(editorTheme(colors));
  }, [colors, send]);

  React.useEffect(() => {
    const app = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        void bridge.flush().then(() => useFilesStore.getState().save(hostId, path));
      }
    });
    return () => app.remove();
  }, [bridge, hostId, path]);

  const onMessage = (event: WebViewMessageEvent): void => {
    const msg = parsePageMessage(event.nativeEvent.data);
    if (msg.type === 'ready') {
      ready.current = true;
      send(editorTheme(colors));
    }
    bridge.message(msg);
  };

  return (
    <WebView
      ref={web}
      testID="file-editor"
      source={{ html: EDITOR_PAGE }}
      {...heldTo(null)}
      onMessage={onMessage}
      keyboardDisplayRequiresUserAction={false}
      hideKeyboardAccessoryView
      overScrollMode="never"
      style={{ flex: 1, backgroundColor: colors.paperRaised }}
    />
  );
});
