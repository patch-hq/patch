// The name of the chat whose agent is editing `path` now, or null when none is (spec/02 § Agent changes).

import { fileKey, useChangesStore, useChatStore, useFilesStore } from '@patch/client';
import { deriveChatTitle } from './labels';

export function useEditingChat(hostId: string, path: string): string | null {
  const editing = useFilesStore((s) => s.files[fileKey(hostId, path)]?.agentEditing === true);
  const chatId = useChangesStore(
    (s) => s.byHost[hostId]?.find((c) => c.path === path && c.state === 'editing')?.chatId,
  );
  const chat = useChatStore((s) => (chatId ? s.chats[chatId] : undefined));
  if (!editing) return null;
  return chat ? deriveChatTitle(chat) : 'An agent';
}
