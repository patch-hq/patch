// The Recent folders list's data (spec/04 § Folder roster): every folder holding a non-deleted chat,
// archived included, so a project whose chats are all archived is still offered. The roster holds only the
// folders of listed chats, so the server is asked again whenever that set changes — and only then. The
// device's last answer is what shows until a newer one arrives.

import React from 'react';
import { chatFoldersCopy } from '@patch/client';
import { roster, useRoster } from '../stores/rosterIndex';

export type ChatFolder = { folder: string; hostId: string; lastUpdated: number };

export function useChatFolders(): ChatFolder[] | null {
  const listed = useRoster(() =>
    roster
      .folders()
      .map(([{ key }]) => key)
      .join('\n'),
  );
  const folders = chatFoldersCopy().use((c) => c.value?.folders ?? null);
  React.useEffect(() => void chatFoldersCopy().refresh(), [listed]);
  return folders;
}
