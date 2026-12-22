// Duplicate a chat: a new chat on the same host, folder and model. The account is not copied: a pin is only ever a person's choice.
// The transcript is not copied — the host has no way to clone a session — so
// this is "another chat like this one", opened empty beside the original.
import { submitChange, type ChatRow } from '@patch/client';
import { openRef } from './open.js';

export async function duplicateChat(row: ChatRow): Promise<void> {
  const chatId = crypto.randomUUID();
  await submitChange('chat.spawn', {
    chatId,
    hostId: row.hostId,
    folder: row.folder,
    ...(row.name ? { name: `${row.name} (copy)` } : {}),
    ...(row.model ? { model: row.model } : {}),
  });
  openRef({ kind: 'chat', chatId }, 'group');
}
