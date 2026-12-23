import { relativeTime, useChangesStore, useChatStore } from '@patch/client';
import { FileText } from 'lucide-react';
import { useEffect, type JSX } from 'react';
import { deriveChatTitle } from '../../lib/chatTitle.js';
import { openFile } from '../openFile.js';
import { FoldSection } from './FoldSection.js';

const SHOWN = 6;

function ChangedRow({
  hostId,
  path,
  chatId,
  state,
  at,
}: {
  hostId: string;
  path: string;
  chatId: string;
  state: 'editing' | 'done';
  at: number;
}): JSX.Element {
  const chat = useChatStore((s) => s.chats[chatId]?.name ?? null);
  const slash = path.lastIndexOf('/');
  return (
    <button
      type="button"
      className="fx-chg"
      data-testid="changed-row"
      onClick={() => openFile(hostId, path)}
    >
      <FileText size={14} aria-hidden />
      <span>
        <span className="nm">
          {path.slice(slash + 1)}
          {state === 'editing' ? <span className="fx-live" /> : null}
        </span>
        <span className="sub">
          {state === 'editing' ? 'editing now' : relativeTime(at)} · {deriveChatTitle(chat)}
        </span>
      </span>
    </button>
  );
}

/** The files agents changed lately on this host, newest first. */
export function ChangedList({ hostId }: { hostId: string }): JSX.Element | null {
  const changes = useChangesStore((s) => s.byHost[hostId]);
  useEffect(() => {
    useChangesStore
      .getState()
      .load(hostId)
      .catch((err: unknown) => console.error('[files] changed files not loaded', err));
  }, [hostId]);
  if (!changes || changes.length === 0) return null;
  return (
    <FoldSection title="Recently edited by agents" section="recentEditsOpen" testId="changed-list">
      {changes.slice(0, SHOWN).map((c) => (
        <ChangedRow key={c.path} hostId={hostId} {...c} />
      ))}
    </FoldSection>
  );
}
