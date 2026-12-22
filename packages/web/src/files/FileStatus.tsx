import { useChangesStore, useChatStore, useFilesStore, type FileState } from '@patch/client';
import type { JSX } from 'react';
import { deriveChatTitle } from '../lib/chatTitle.js';

function saveText(file: FileState): string {
  if (file.saveError !== null) return `Not saved: ${file.saveError}`;
  if (file.conflict !== null) return 'Changed on disk — the differences are shown';
  if (file.saving) return 'Saving…';
  return file.dirty ? 'Unsaved' : 'Saved';
}

export interface FileStatusProps {
  file: FileState;
  cursor: { line: number; col: number };
  language: string;
}

/** Saved / Saving… / the error, the agent note, Ln/Col and language. */
export function FileStatus({ file, cursor, language }: FileStatusProps): JSX.Element {
  const editing = useChangesStore((s) =>
    s.byHost[file.hostId]?.find((c) => c.path === file.path && c.state === 'editing'),
  );
  const chatName = useChatStore((s) => (editing ? s.chats[editing.chatId]?.name : undefined));
  return (
    <div className="fx-status" data-testid="file-status">
      <span data-testid="file-save-state" data-error={file.saveError !== null || undefined}>
        {saveText(file)}
      </span>
      {file.conflict !== null ? (
        <button
          type="button"
          className="fx-keep"
          data-testid="file-keep-mine"
          onClick={() => void useFilesStore.getState().keepMine(file.hostId, file.path)}
        >
          Keep mine
        </button>
      ) : null}
      {file.agentEditing && editing ? (
        <span className="fx-note" data-testid="file-agent-note">
          <span className="fx-live" />
          Being edited by {deriveChatTitle(chatName ?? null)}
        </span>
      ) : null}
      <span className="sp" />
      <span data-testid="file-cursor">
        Ln {cursor.line}, Col {cursor.col}
      </span>
      <span>{language}</span>
    </div>
  );
}
