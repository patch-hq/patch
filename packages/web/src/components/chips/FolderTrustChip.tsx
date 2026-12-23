// The chat bar's "Folder not trusted" chip and its Trust action (spec/04 § Folder trust).

import { useState, type JSX } from 'react';
import { ShieldAlert } from 'lucide-react';
import { trustChatFolder, type ChatRow } from '@patch/client';

export function FolderTrustChip({ row }: { row: ChatRow }): JSX.Element | null {
  const [pending, setPending] = useState<string | null>(null);
  if (row.folderUntrusted !== true) return null;
  const busy = pending === row.chatId;
  const trust = (): void => {
    setPending(row.chatId);
    void trustChatFolder(row.chatId).finally(() => setPending(null));
  };
  return (
    <span className="chat-chip trust-chip" data-testid="folder-trust-chip" title={row.folder}>
      <ShieldAlert size={14} aria-hidden />
      Folder not trusted
      <button type="button" data-testid="folder-trust" disabled={busy} onClick={trust}>
        {busy ? 'Trusting…' : 'Trust'}
      </button>
    </span>
  );
}
