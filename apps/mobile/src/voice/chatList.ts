// The chats Patch Voice lists (spec/07 § Voice-only app → What it shows): the
// account's chats, latest activity first. Hidden, snoozed and archived chats are
// left out, and so is the Manager (it has its card) and a chat that a newer one
// continues (the Chats tab lists a thread once, as its newest chat).

import { SPECIAL_THREAD_IDS, folderName } from '@patch/wire';
import { isHidden, isSnoozed, type ChatRow } from '../stores/types';

/** Whether Patch Voice lists `row`. */
export function listedInVoice(row: ChatRow, now: number): boolean {
  return (
    row.chatId !== SPECIAL_THREAD_IDS.manager &&
    // A live chat, errored or not; archived and deleted chats are not listed.
    row.status !== 'archived' &&
    row.status !== 'deleted' &&
    !isHidden(row) &&
    !isSnoozed(row, now) &&
    row.continuedIn === undefined
  );
}

/** The listed chats, latest activity first. */
export function voiceChatList(
  rows: Readonly<Record<string, ChatRow>>,
  now: number = Date.now(),
): ChatRow[] {
  return Object.values(rows)
    .filter((row) => listedInVoice(row, now))
    .sort((a, b) => b.lastUpdated - a.lastUpdated || a.chatId.localeCompare(b.chatId));
}

/** `folder · host`, the line under a chat's title. */
export function chatSubtitle(
  row: Pick<ChatRow, 'folder' | 'hostId'>,
  hostNames: Record<string, string>,
): string {
  const host = (hostNames[row.hostId] ?? '').trim();
  const folder = folderName(row.folder);
  return host === '' ? folder : `${folder} · ${host}`;
}
