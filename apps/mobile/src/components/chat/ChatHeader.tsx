import React from 'react';
import { type ChatRow, useChatStore, useHostName } from '@patch/client';
import { ChatActionsMenu } from '../ChatActionsMenu';
import { ChatCallButton } from './ChatCallButton';
import { useRouter } from 'expo-router';
import { Text } from 'react-native';
import { folderName, isReservedSpecialThread } from '@patch/wire';
import { typography, useTheme } from '../../lib/theme';
import { Dialog } from '../ui/Dialog';
import { ScreenHeader } from '../ScreenHeader';
import { SheetHeader } from '../ui/SheetHeader';
import { goHome } from '../../lib/goBack';
import { deriveChatTitle } from '../../lib/labels';

/** The chat screen's top bar: back, folder · host crumb over the title, Call and the actions menu; plus the full-title modal. */
export function ChatHeader({
  chatId,
  row,
  title,
  onFind,
}: {
  chatId: string;
  row: ChatRow | undefined;
  title: string;
  onFind: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [titleModalOpen, setTitleModalOpen] = React.useState(false);
  const hostLabel = useHostName(row?.hostId ?? '')?.trim() ?? null;
  // A subagent's crumb names the chat it reports to.
  const parent = useChatStore((s) => (row?.subagentOf ? s.chats[row.subagentOf] : undefined));
  const crumb = parent
    ? deriveChatTitle(parent)
    : [row?.folder ? folderName(row.folder) : null, hostLabel]
        .filter((p): p is string => p !== null)
        .join(' · ');
  return (
    <>
      <ScreenHeader
        testID="chat-header"
        titleTestID="chat-title"
        title={title}
        {...(isReservedSpecialThread(chatId)
          ? {}
          : {
              above: (
                <Text
                  testID="chat-folder"
                  style={{ ...typography.meta, color: colors.ink3 }}
                  numberOfLines={1}
                >
                  {crumb || '—'}
                </Text>
              ),
            })}
        onBack={() => goHome(router)}
        onTitle={{ label: 'Chat name — tap to view in full', press: () => setTitleModalOpen(true) }}
        actions={
          <>
            <ChatCallButton chatId={chatId} />
            <ChatActionsMenu chatId={chatId} row={row} onFind={onFind} />
          </>
        }
      />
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
