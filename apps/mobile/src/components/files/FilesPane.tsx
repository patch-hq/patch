// The first tab of the Files workspace (spec/15 § Files): the folder at the end of the trail the phone keeps,
// or the top level when the trail is empty. Back cuts the trail by one; each folder opens at its own scroll.

import { hostNameOf, useNavStore, usePresenceStore } from '@patch/client';
import { useFocusEffect } from 'expo-router';
import React from 'react';
import { BackHandler, View } from 'react-native';
import { Search } from 'lucide-react-native';
import { FilesOverview, useFilesHost } from './FilesOverview';
import { FolderMenu } from './FolderMenu';
import { FolderView } from './FolderView';
import { HeaderButton, ScreenHeader } from '../ScreenHeader';
import { TabRow } from '../workspace/TabRow';
import { baseName } from '../../lib/filePaths';
import { useTheme } from '../../lib/theme';
import { usePaneActive, useOpenFile, useOpenFileScreen } from '../../lib/workspace';

export function FilesPane(): React.ReactElement {
  const colors = useTheme();
  const trail = useNavStore((s) => s.trail);
  const host = useFilesHost();
  const showing = usePaneActive();
  const openFile = useOpenFile();
  const openFileScreen = useOpenFileScreen();
  const step = trail.at(-1);
  const index = trail.length - 1;
  const hostName = usePresenceStore((s) => (step ? hostNameOf(s.hosts[step.hostId]) : null));

  useFocusEffect(
    React.useCallback(() => {
      if (!showing || trail.length === 0) return;
      const press = BackHandler.addEventListener('hardwareBackPress', () => {
        useNavStore.getState().trailCutTo(index - 1);
        return true;
      });
      return () => press.remove();
    }, [showing, trail.length, index]),
  );

  if (!step) {
    return (
      <View style={{ flex: 1 }}>
        <TabRow />
        <FilesOverview hostId={host} />
      </View>
    );
  }
  const { hostId, path } = step;
  return (
    <View testID="folder-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
      <ScreenHeader
        title={baseName(path)}
        {...(hostName === null ? {} : { above: hostName })}
        onBack={() => useNavStore.getState().trailCutTo(index - 1)}
        actions={
          <>
            <HeaderButton
              testID="folder-open"
              label="Open a file"
              icon={<Search size={21} color={colors.ink} />}
              onPress={() => openFileScreen({ hostId, typing: true })}
            />
            <FolderMenu
              hostId={hostId}
              path={path}
              onCreated={(madeOn, made, kind) =>
                kind === 'file'
                  ? openFile(madeOn, made)
                  : useNavStore.getState().trailPush(madeOn, made)
              }
            />
          </>
        }
      />
      <TabRow />
      <FolderView
        key={`${index}:${path}`}
        hostId={hostId}
        path={path}
        top={step.top}
        onTop={(top) => useNavStore.getState().trailSetTop(index, top)}
        onFolder={(to) => {
          // A crumb already beneath is returned to, not stacked again.
          const beneath = trail.findIndex((s) => s.hostId === hostId && s.path === to);
          if (beneath >= 0) useNavStore.getState().trailCutTo(beneath);
          else useNavStore.getState().trailPush(hostId, to);
        }}
        onFile={(to) => openFile(hostId, to)}
      />
    </View>
  );
}
