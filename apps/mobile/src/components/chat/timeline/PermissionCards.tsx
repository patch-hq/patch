import React from 'react';
import { requestCard } from '@patch/wire';
import { askedOf, requestRecord, useChatLevels, type ChatEventEntry } from '@patch/client';
import { QuestionPermission } from './QuestionPermission';
import { RequestRecordCard } from './RequestRecordCard';

/** The groups the chat has been given a level for, read once for the transcript; its records offer Undo by it. */
const ChatLevels = React.createContext<ReturnType<typeof useChatLevels> | null>(null);

export function ChatLevelsProvider({
  chatId,
  changed,
  children,
}: {
  chatId: string;
  /** Reads again when this does: a level given or taken off. */
  changed: unknown;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <ChatLevels.Provider value={useChatLevels(chatId, changed)}>{children}</ChatLevels.Provider>
  );
}

/**
 * A permission entry in the transcript. A question is answered here. A request waits in the dock, not here, and once
 * settled is a record.
 */
export function PermissionItem({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement | null {
  const levels = React.useContext(ChatLevels);
  if (requestCard(askedOf(entry)) === 'question')
    return <QuestionPermission chatId={chatId} entry={entry} />;
  const record = requestRecord(entry, levels?.inForce);
  return record ? <RequestRecordCard record={record} undo={(g) => void levels?.undo(g)} /> : null;
}
