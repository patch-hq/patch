// One folder as a list screen (spec/15 § Files): the path on top with every segment tappable, folders
// first. A folder opens as the next screen, so Back walks back the way the user came.

import {
  hostNameOf,
  useDirStore,
  useNavStore,
  usePlacesStore,
  usePresenceStore,
} from '@patch/client';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { FolderList } from '../../src/components/files/FolderList';
import { FolderMenu } from '../../src/components/files/FolderMenu';
import { FilesHeader } from '../../src/components/files/FilesHeader';
import { PathCrumbs } from '../../src/components/files/PathCrumbs';
import { Spinner } from '../../src/components/ui/Spinner';
import { baseName } from '../../src/lib/filePaths';
import { fileRoute, folderRoute } from '../../src/lib/filesRoutes';
import { useGoBack } from '../../src/lib/goBack';
import { fonts, space, typography, useTheme } from '../../src/lib/theme';
import { useFolderView } from '../../src/lib/useFolderView';

export default function FolderScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const { hostId, path } = useLocalSearchParams<{ hostId: string; path: string }>();
  const goBack = useGoBack('/(tabs)/files');
  const hostName = usePresenceStore((s) => hostNameOf(s.hosts[hostId], hostId));
  const home = usePlacesStore((s) => s.byHost[hostId]?.home ?? null);
  const { listing, changed, live } = useFolderView(hostId, path);

  React.useEffect(() => {
    useNavStore.getState().setLocation(hostId, path);
    useNavStore.getState().setLast({ hostId, path, kind: 'dir' });
    void usePlacesStore.getState().load(hostId);
  }, [hostId, path]);

  const crumbs =
    path === '/' ? undefined : (
      <PathCrumbs path={path} home={home} onOpen={(to) => router.push(folderRoute(hostId, to))} />
    );
  const empty = listing && listing.entries.length === 0 && !listing.loading && !listing.error;
  return (
    <View testID="folder-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
      <FilesHeader
        title={baseName(path)}
        above={hostName}
        onBack={goBack}
        actions={
          <FolderMenu
            hostId={hostId}
            path={path}
            onCreated={(made, kind) =>
              router.push(kind === 'file' ? fileRoute(hostId, made) : folderRoute(hostId, made))
            }
          />
        }
      />
      {crumbs}
      {!listing || (listing.loading && listing.entries.length === 0 && !listing.error) ? (
        <Spinner color={colors.ink3} style={{ alignSelf: 'center', marginTop: space.xl }} />
      ) : (
        <>
          {listing.error ? (
            <Pressable
              testID="folder-error"
              onPress={() => void useDirStore.getState().list(hostId, path)}
              style={{ padding: space.lg }}
            >
              <Text style={{ ...typography.body, color: colors.red }}>{listing.error}</Text>
              <Text style={{ ...typography.meta, color: colors.ink3 }}>Tap to try again</Text>
            </Pressable>
          ) : null}
          {empty ? (
            <Text style={{ fontFamily: fonts.body, color: colors.ink3, padding: space.lg }}>
              Empty folder
            </Text>
          ) : null}
          <FolderList
            dir={path}
            entries={listing.entries}
            changed={changed}
            live={live}
            onOpen={(to, entry) =>
              router.push(entry.type === 'dir' ? folderRoute(hostId, to) : fileRoute(hostId, to))
            }
          />
        </>
      )}
    </View>
  );
}
