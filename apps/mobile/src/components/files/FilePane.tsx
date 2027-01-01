// One open file as a tab (spec/15 § Files): CodeMirror in a WebView for text, the picture for an image.
// Opening shows the last known text at once and re-reads in place; saving is automatic, and leaving the
// file by any route — another tab, closing, Back — saves it first.

import {
  FIRST_TAB,
  fileKey,
  parentOf,
  useFilesStore,
  useHostAway,
  useRetryView,
  useNavStore,
  usePlacesStore,
  useTabsStore,
  type Subject,
  type View as FileView,
} from '@patch/client';
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Folder, Search } from 'lucide-react-native';
import { FileEditor, type FileEditorHandle } from './FileEditor';
import { FileMenu } from './FileMenu';
import { FileStatusBar } from './FileStatusBar';
import { NotLoaded } from '../NotLoaded';
import { HeaderButton, ScreenHeader } from '../ScreenHeader';
import { ImageWait } from '../chat/timeline/ImageWait';
import { ServedImage } from '../chat/timeline/ServedImage';
import { TabRow } from '../workspace/TabRow';
import { baseName, folderOf, isImagePath } from '../../lib/filePaths';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { useHostImage } from '../../lib/servedFile';
import { useEditingChat } from '../../lib/useEditingChat';
import { PaneActiveContext, useOpenFileScreen, useOpenFolder } from '../../lib/workspace';

/** The line holding `find` in `text`, 1-based; null when there is none. */
function lineOf(text: string | null | undefined, find: string): number | null {
  const at = text ? text.indexOf(find) : -1;
  return at < 0 ? null : text!.slice(0, at).split('\n').length;
}

function HostImage(file: { hostId: string; path: string }): React.ReactElement {
  const [attempt, setAttempt] = React.useState(0);
  return <HostPicture key={attempt} {...file} onRetry={() => setAttempt((n) => n + 1)} />;
}

function HostPicture({
  hostId,
  path,
  onRetry,
}: {
  hostId: string;
  path: string;
  onRetry: () => void;
}): React.ReactElement {
  const { uri, error } = useHostImage(hostId, path);
  const style = { width: '100%', aspectRatio: 1 } as const;
  if (uri === null) {
    return (
      <View style={style}>
        <ImageWait error={error} small={false} onRetry={onRetry} />
      </View>
    );
  }
  const name = baseName(path);
  return (
    <ServedImage
      url={uri}
      name={name}
      style={style}
      resizeMode="contain"
      accessibilityLabel={name}
    />
  );
}

function FilePaneView({
  subject,
  tabId,
  hostId,
  path,
  line,
  find,
  active,
}: {
  subject: Subject;
  tabId: string;
  hostId: string;
  path: string;
  /** A link's jump, taken once. */
  line: number | undefined;
  find: string | undefined;
  active: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const editor = React.useRef<FileEditorHandle>(null);
  const home = usePlacesStore((s) => s.byHost[hostId]?.home ?? null);
  const openFolder = useOpenFolder();
  const openFileScreen = useOpenFileScreen();
  const image = isImagePath(path);
  const file = useFilesStore((s) => s.files[fileKey(hostId, path)]);
  const agent = useEditingChat(hostId, path);
  const { view, retry } = useRetryView(
    {
      hasValue: file?.content != null || file?.draft != null,
      pending: !file || file.loading,
      error: file?.error ?? null,
    },
    () => useFilesStore.getState().open(hostId, path),
  );
  const away = useHostAway(hostId);
  // Where this file was left when its page was last torn down; the page opens there.
  const [opened] = React.useState(
    () =>
      useTabsStore
        .getState()
        .workspaces.flatMap((w) => w.tabs)
        .find((t) => t.id === tabId)?.view,
  );
  const [cursor, setCursor] = React.useState<{ line: number; col: number } | null>(null);
  const place = React.useRef(opened);
  const moved = (part: Partial<FileView>): void => {
    place.current = { line: 1, col: 1, top: 0, ...place.current, ...part };
  };

  React.useEffect(() => {
    useNavStore.getState().noteOpened(hostId, path);
  }, [hostId, path]);

  const first = React.useRef(true);
  React.useEffect(() => {
    const jump = line ?? (find === undefined ? null : lineOf(file?.content, find));
    if (!first.current && jump !== null) editor.current?.goTo(jump);
    if (line !== undefined || find !== undefined) useTabsStore.getState().clearJump(subject, tabId);
    first.current = false;
  }, [line, find]);

  const saveNow = React.useCallback(async (): Promise<void> => {
    await editor.current?.flush();
    await useFilesStore.getState().save(hostId, path);
  }, [hostId, path]);
  // Leaving the tab saves it and keeps where it was.
  React.useEffect(() => {
    if (!active) return;
    return () => {
      if (place.current) useTabsStore.getState().setView(subject, tabId, place.current);
      void saveNow();
    };
  }, [active, subject, tabId, saveNow]);

  const back = (): void => useTabsStore.getState().activate(subject, FIRST_TAB);
  // Closing takes the page away, so its last text is asked for before it goes.
  const close = (): void =>
    void (editor.current?.flush() ?? Promise.resolve()).then(() =>
      useTabsStore.getState().close(subject, tabId),
    );
  const at =
    line !== undefined
      ? { line }
      : find !== undefined
        ? { find }
        : opened && { line: opened.line, top: opened.top };
  return (
    <PaneActiveContext.Provider value={active}>
      <View
        testID="file-screen"
        style={{ flex: 1, backgroundColor: colors.paper, display: active ? 'flex' : 'none' }}
      >
        <ScreenHeader
          title={baseName(path)}
          below={
            <Pressable
              testID="file-folder"
              accessibilityRole="button"
              accessibilityLabel="Open this file's folder"
              onPress={() => openFolder(hostId, parentOf(path))}
              hitSlop={8}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.xs,
                maxWidth: '100%',
                paddingHorizontal: space.sm,
                paddingVertical: 2,
                borderRadius: radii.pill,
                backgroundColor: colors.lineSoft,
              }}
            >
              <Folder size={14} color={colors.ink3} />
              <Text
                numberOfLines={1}
                ellipsizeMode="head"
                style={{ ...typography.meta, color: colors.ink2, flexShrink: 1 }}
              >
                {folderOf(path, home)}
              </Text>
            </Pressable>
          }
          onBack={back}
          actions={
            <>
              <HeaderButton
                testID="file-open"
                label="Open a file"
                icon={<Search size={21} color={colors.ink} />}
                onPress={() => openFileScreen({ hostId, typing: true })}
              />
              <FileMenu
                hostId={hostId}
                path={path}
                {...(image ? {} : { onFind: () => editor.current?.find() })}
                onRenamed={(to) =>
                  // What the page last sent goes with the file, and is saved at its new name.
                  void (editor.current?.flush() ?? Promise.resolve()).then(() =>
                    useFilesStore.getState().rename(hostId, path, to),
                  )
                }
                onDeleted={() => useFilesStore.getState().forget(hostId, path)}
              />
            </>
          }
        />
        <TabRow onClose={close} />
        {image ? (
          <ScrollView contentContainerStyle={{ padding: space.lg }}>
            <HostImage hostId={hostId} path={path} />
          </ScrollView>
        ) : (
          <>
            <View style={{ flex: 1 }}>
              <FileEditor
                ref={editor}
                key={fileKey(hostId, path)}
                hostId={hostId}
                path={path}
                {...(at && { at })}
                onCursor={(to) => {
                  setCursor(to);
                  moved(to);
                }}
                onScroll={(top) => moved({ top })}
              />
              {view === 'shown' ? null : (
                // The editor stays mounted under this: it is what asks for the file.
                <View style={{ ...StyleSheet.absoluteFill, backgroundColor: colors.paper }}>
                  <NotLoaded
                    view={view}
                    error={view === 'failed' ? (file?.error ?? null) : null}
                    away={away}
                    onRetry={retry}
                  />
                </View>
              )}
            </View>
            {view === 'shown' ? (
              <FileStatusBar
                cursor={cursor}
                onKeepMine={() =>
                  void (editor.current?.flush() ?? Promise.resolve()).then(() =>
                    useFilesStore.getState().keepMine(hostId, path),
                  )
                }
                status={{
                  saveError: file?.saveError ?? null,
                  conflict: file?.conflict != null,
                  saving: file?.saving ?? false,
                  dirty: file?.dirty ?? false,
                  agent,
                }}
              />
            ) : null}
          </>
        )}
      </View>
    </PaneActiveContext.Provider>
  );
}

/** Held by its own props only, so what the chat or another tab does to the store never redraws it. */
export const FilePane = React.memo(FilePaneView);
