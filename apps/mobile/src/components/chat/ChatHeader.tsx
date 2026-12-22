import React from 'react';
import { type ChatRow, hostNameOf, useChatStore, usePresenceStore } from '@patch/client';
import { ChatActionsMenu } from '../ChatActionsMenu';
import { ChatCallButton } from './ChatCallButton';
import { ChevronLeft, Folder, Search, Settings } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { SPECIAL_THREAD_IDS, folderName, isReservedSpecialThread } from '@patch/wire';
import { space, typography, useTheme } from '../../lib/theme';
import { Dialog } from '../ui/Dialog';
import { SheetHeader } from '../ui/SheetHeader';
import { folderRoute } from '../../lib/filesRoutes';
import { goHome } from '../../lib/goBack';
import { GoalHeaderButton } from '../goal/GoalHeaderButton';
import { deriveChatTitle } from '../../lib/labels';

/** The chat screen's top bar: back, folder · host crumb over the title, find and the actions menu; plus the full-title modal. */
export function ChatHeader({
  chatId,
  row,
  title,
  onToggleFind,
}: {
  chatId: string;
  row: ChatRow | undefined;
  title: string;
  onToggleFind: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [titleModalOpen, setTitleModalOpen] = React.useState(false);
  const hostLabel = usePresenceStore((s) =>
    row?.hostId ? hostNameOf(s.hosts[row.hostId], row.hostId).trim() : '',
  );
  // A subagent's crumb names the chat it reports to.
  const parent = useChatStore((s) => (row?.subagentOf ? s.chats[row.subagentOf] : undefined));
  const crumb = parent
    ? deriveChatTitle(parent)
    : [row?.folder ? folderName(row.folder) : null, hostLabel !== '' ? hostLabel : null]
        .filter((p): p is string => p !== null)
        .join(' · ');
  return (
    <>
      <View
        testID="chat-header"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          height: 56,
          paddingHorizontal: space.md,
          backgroundColor: colors.paper,
        }}
      >
        <Pressable
          onPress={() => goHome(router)}
          style={{ padding: space.sm }}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <ChevronLeft size={22} color={colors.ink} />
        </Pressable>
        <Pressable
          onPress={() => setTitleModalOpen(true)}
          style={{ flex: 1, paddingHorizontal: space.sm }}
          accessibilityRole="button"
          accessibilityLabel="Chat name — tap to view in full"
        >
          {isReservedSpecialThread(chatId) ? null : (
            <Text
              testID="chat-folder"
              style={{ ...typography.meta, color: colors.ink3 }}
              numberOfLines={1}
            >
              {crumb || '—'}
            </Text>
          )}
          <Text style={{ ...typography.title, color: colors.ink }} numberOfLines={1}>
            {title}
          </Text>
        </Pressable>
        <GoalHeaderButton row={row} />
        {chatId === SPECIAL_THREAD_IDS.manager ? (
          <Pressable
            testID="manager-settings"
            onPress={() => router.push('/settings/manager')}
            style={{ padding: space.sm }}
            accessibilityRole="button"
            accessibilityLabel="Manager settings"
          >
            <Settings size={20} color={colors.ink} />
          </Pressable>
        ) : null}
        <ChatCallButton chatId={chatId} />
        {row?.folder && row.hostId ? (
          <Pressable
            testID="chat-folder-open"
            onPress={() => router.push(folderRoute(row.hostId, row.folder))}
            style={{ padding: space.sm }}
            accessibilityRole="button"
            accessibilityLabel="Open the chat's folder"
          >
            <Folder size={20} color={colors.ink} />
          </Pressable>
        ) : null}
        <Pressable
          testID="chat-find-toggle"
          onPress={onToggleFind}
          style={{ padding: space.sm }}
          accessibilityRole="button"
          accessibilityLabel="Find in chat"
        >
          <Search size={20} color={colors.ink} />
        </Pressable>
        <ChatActionsMenu chatId={chatId} row={row} />
      </View>
      <Dialog
        testID="chat-title-modal"
        visible={titleModalOpen}
        onClose={() => setTitleModalOpen(false)}
      >
        <Text testID="chat-title-modal-folder" style={{ ...typography.meta, color: colors.ink3 }}>
          {row?.folder ?? '—'}
        </Text>
        <SheetHeader title={title} />
      </Dialog>
    </>
  );
}
