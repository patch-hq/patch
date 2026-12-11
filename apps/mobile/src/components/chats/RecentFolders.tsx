// Recent projects (spec/14 § Sidebar 4b, spec/15 ## Chats tab): the folders that have
// a chat but no card above, most recently active first. Each is an entry point:
// tapping it starts a new chat there.

import React from 'react';
import { Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { folderGroupKey, projectLabel } from '@patch/wire';
import { cardPos } from '../../lib/chatList';
import { useChatFolders } from '../../lib/chatFolders';
import { typography, useTheme } from '../../lib/theme';
import { useHostNames } from '../../stores/presenceStore';
import { CardRow } from './Card';
import { ProjectHeader } from './ProjectCard';

const RECENT_FOLDERS = 5;

export function RecentFolders({ shown }: { shown: readonly string[] }): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  const folders = useChatFolders();
  const hostNames = useHostNames();
  const recent = (folders ?? [])
    .filter((f) => !shown.includes(folderGroupKey(f.hostId, f.folder)))
    .sort((a, b) => b.lastUpdated - a.lastUpdated)
    .slice(0, RECENT_FOLDERS);
  if (recent.length === 0) return null;
  return (
    <View testID="recent-folders">
      <ProjectHeader label="Recent projects" />
      {recent.map((f, i) => (
        <CardRow
          key={`${f.hostId}:${f.folder}`}
          pos={cardPos(i, recent.length)}
          testID={`recent-folder-${f.folder}`}
          onPress={() =>
            router.push({
              pathname: '/new-chat',
              params: { folder: f.folder, hostId: f.hostId },
            } as Href)
          }
        >
          <Text numberOfLines={1} style={{ ...typography.rowTitle, color: colors.ink, flex: 1 }}>
            {projectLabel(f.folder, f.hostId, [...recent], hostNames)}
          </Text>
        </CardRow>
      ))}
    </View>
  );
}
