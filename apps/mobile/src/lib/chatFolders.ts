// The Recent folders list's data (spec/04 § Folder roster): every folder holding a
// non-deleted chat, archived included, so a project whose chats are all archived is
// still offered. The roster holds only the folders of listed chats, so the server is
// asked again whenever that set changes — and only then.

import React from 'react';
import { errorCopy } from '@patch/wire';
import { api } from '../api/rest';
import { roster, useRoster } from '../stores/rosterIndex';
import { useUiStore } from '../stores/uiStore';

export type ChatFolder = { folder: string; hostId: string; lastUpdated: number };

export function useChatFolders(): ChatFolder[] | null {
  const listed = useRoster(() =>
    roster
      .folders()
      .map(([folder]) => folder)
      .join('\n'),
  );
  const [folders, setFolders] = React.useState<ChatFolder[] | null>(null);
  React.useEffect(() => {
    let live = true;
    api
      .listChatFolders()
      .then((r) => live && setFolders(r.folders))
      .catch((e: Error) => {
        if (live) {
          useUiStore
            .getState()
            .pushError(errorCopy.title('loadProjectsFailed'), { detail: e.message });
        }
      });
    return () => {
      live = false;
    };
  }, [listed]);
  return folders;
}
