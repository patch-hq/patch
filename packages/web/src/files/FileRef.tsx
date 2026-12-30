import { useChatStore } from '@patch/client';
import { FileText, Folder } from 'lucide-react';
import { useContext, type JSX } from 'react';
import { SkillRefChatContext } from '../components/SkillRef.js';
import { openFileReference } from './openFile.js';

/** A file or folder named in a sent message: a pill with its name that opens it (spec/14 § File references). */
export function FileRef({ path }: { path: string }): JSX.Element {
  const chatId = useContext(SkillRefChatContext) ?? '';
  const chat = useChatStore((s) => s.chats[chatId]);
  const Icon = path.endsWith('/') ? Folder : FileText;
  const hostId = chat?.hostId;
  return (
    <button
      type="button"
      className="msg-skill-chip"
      data-testid="msg-file-link"
      title={path}
      disabled={!hostId}
      onClick={() => hostId && openFileReference(hostId, chat.folder, path)}
    >
      <Icon size={15} aria-hidden="true" />
      {path.split('/').filter(Boolean).at(-1)}
    </button>
  );
}
