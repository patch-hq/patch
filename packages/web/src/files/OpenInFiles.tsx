import { PanelRightOpen } from 'lucide-react';
import type { JSX } from 'react';
import { useFilesUiStore } from './filesUiStore.js';
import { openChatFile } from './openFile.js';
import { useChatStore } from '@patch/client';

/** A card's button for a file on the chat's host: a file opens in a tab, a folder in the sidebar. */
export function OpenInFiles({
  chatId,
  path,
  isDirectory = false,
  testId,
}: {
  chatId: string;
  path: string;
  isDirectory?: boolean;
  testId: string;
}): JSX.Element {
  return (
    <button
      type="button"
      className="view-file-download"
      data-testid={testId}
      aria-label={isDirectory ? 'Show in Files' : 'Open in Files'}
      title={isDirectory ? 'Show in Files' : 'Open in Files'}
      onClick={() => {
        if (!isDirectory) return openChatFile(chatId, path);
        const hostId = useChatStore.getState().chats[chatId]?.hostId;
        if (!hostId) throw new Error(`chat ${chatId} has no host`);
        useFilesUiStore.getState().showFolder(hostId, path);
      }}
    >
      <PanelRightOpen size={14} aria-hidden />
    </button>
  );
}
