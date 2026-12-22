// One file, full screen (spec/15 § Files): CodeMirror in a WebView for text, the picture for an image.
// Opening shows the last known text at once and re-reads in place; saving is automatic.

import { fileKey, parentOf, useFilesStore, useNavStore, usePlacesStore } from '@patch/client';
import React from 'react';
import { BackHandler, ScrollView, View } from 'react-native';
import { Search } from 'lucide-react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { apiUrl } from '../../src/config';
import { FileEditor, type FileEditorHandle } from '../../src/components/files/FileEditor';
import { FileMenu } from '../../src/components/files/FileMenu';
import { FileStatusBar } from '../../src/components/files/FileStatusBar';
import { FilesHeader, HeaderButton } from '../../src/components/files/FilesHeader';
import { ServedImage } from '../../src/components/chat/timeline/FileCards';
import { baseName, folderOf, isImagePath } from '../../src/lib/filePaths';
import { folderRoute } from '../../src/lib/filesRoutes';
import { useGoBack } from '../../src/lib/goBack';
import { space, useTheme } from '../../src/lib/theme';
import { useEditingChat } from '../../src/lib/useEditingChat';

export default function FileScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const { hostId, path, line, find } = useLocalSearchParams<{
    hostId: string;
    path: string;
    line?: string;
    find?: string;
  }>();
  const back = useGoBack(folderRoute(hostId, parentOf(path)));
  const home = usePlacesStore((s) => s.byHost[hostId]?.home ?? null);
  const editor = React.useRef<FileEditorHandle>(null);
  const [cursor, setCursor] = React.useState<{ line: number; col: number } | null>(null);
  const image = isImagePath(path);
  const goBack = React.useCallback((): void => {
    void (editor.current?.flush() ?? Promise.resolve()).then(back);
  }, [back]);
  React.useEffect(() => {
    const press = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => press.remove();
  }, [goBack]);

  React.useEffect(() => {
    useNavStore.getState().noteOpened(hostId, path);
    useNavStore.getState().setLast({ hostId, path, kind: 'file' });
    void usePlacesStore.getState().load(hostId);
  }, [hostId, path]);

  const file = useFilesStore((s) => s.files[fileKey(hostId, path)]);
  const agent = useEditingChat(hostId, path);

  return (
    <View testID="file-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
      <FilesHeader
        title={baseName(path)}
        below={folderOf(path, home)}
        onBack={goBack}
        actions={
          <>
            {image ? null : (
              <HeaderButton
                testID="file-find"
                label="Find"
                icon={<Search size={21} color={colors.ink} />}
                onPress={() => editor.current?.find()}
              />
            )}
            <FileMenu
              hostId={hostId}
              path={path}
              onRenamed={(to) =>
                // What the page last sent goes with the file, and is saved at its new name.
                void (editor.current?.flush() ?? Promise.resolve())
                  .then(() => useFilesStore.getState().rename(hostId, path, to))
                  .then(() =>
                    router.replace({ pathname: '/files/file', params: { hostId, path: to } }),
                  )
              }
              onDeleted={() => {
                useFilesStore.getState().forget(hostId, path);
                goBack();
              }}
            />
          </>
        }
      />
      {image ? (
        <ScrollView contentContainerStyle={{ padding: space.lg }}>
          <ServedImage
            url={apiUrl(
              `/api/hosts/${encodeURIComponent(hostId)}/files/raw?path=${encodeURIComponent(path)}`,
            )}
            style={{ width: '100%', aspectRatio: 1 }}
            resizeMode="contain"
            accessibilityLabel={baseName(path)}
          />
        </ScrollView>
      ) : (
        <>
          <FileEditor
            ref={editor}
            key={fileKey(hostId, path)}
            hostId={hostId}
            path={path}
            {...((line !== undefined || find !== undefined) && {
              at: {
                ...(line !== undefined && { line: Number(line) }),
                ...(find !== undefined && { find }),
              },
            })}
            onCursor={setCursor}
          />
          <FileStatusBar
            cursor={cursor}
            onKeepMine={() =>
              void (editor.current?.flush() ?? Promise.resolve()).then(() =>
                useFilesStore.getState().keepMine(hostId, path),
              )
            }
            status={{
              error: file?.content == null ? (file?.error ?? null) : null,
              saveError: file?.saveError ?? null,
              conflict: file?.conflict != null,
              saving: file?.saving ?? false,
              dirty: file?.dirty ?? false,
              agent,
            }}
          />
        </>
      )}
    </View>
  );
}
