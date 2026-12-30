import { useChatStore } from '@patch/client';
import { FileText, Folder } from 'lucide-react-native';
import React from 'react';
import { baseName } from '../lib/filePaths';
import { useOpenReference } from '../lib/workspace';
import { MessagePill } from './MessagePill';
import { SkillChipChatContext } from './SkillChip';

/** A file or folder named in a sent message: a pill with its name that opens it (spec/15 § File references). */
export function FileChip({ path }: { path: string }): React.ReactElement {
  const chatId = React.useContext(SkillChipChatContext) ?? '';
  const chat = useChatStore((s) => s.chats[chatId]);
  const open = useOpenReference();
  const name = baseName(path.replace(/\/$/, ''));
  return (
    <MessagePill
      testID="msg-file-chip"
      icon={path.endsWith('/') ? Folder : FileText}
      label={name}
      hint={`Open ${name}`}
      onPress={() => {
        if (chat?.hostId) open(chat.hostId, chat.folder, path);
      }}
    />
  );
}
