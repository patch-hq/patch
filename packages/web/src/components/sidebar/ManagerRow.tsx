import type { JSX } from 'react';
import { Compass, Phone } from 'lucide-react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { hrefOf } from '../../layout/url.js';
import { openClicks } from '../../lib/useOpenable.js';
import { startCall } from '../../lib/voiceController.js';
import { focusedChatId } from '../../model/select.js';
import { type ChatRow, useChatStore, useExperimental, useLinkDown } from '@patch/client';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { VoiceNoteButton } from './VoiceNoteButton.js';

/** The Manager's pinned slot: a link to its chat plus a voice note and a call. */
export function ManagerRow(): JSX.Element | null {
  const enabled = useExperimental('experimentalManager');
  const linkDown = useLinkDown();
  const row = useChatStore((s): ChatRow | null => {
    const r = s.chats[SPECIAL_THREAD_IDS.manager];
    return r !== undefined && r.awaitingState !== true ? r : null;
  });
  const active = useLayoutStore((s) => row !== null && focusedChatId(s) === row.chatId);
  if (!enabled) return null;
  if (row === null) {
    return (
      <div className="sb-manager" data-testid="manager-row-empty" title="Manager">
        <span className="sb-manager-link">
          <Compass size={16} aria-hidden />
          Manager
        </span>
      </div>
    );
  }
  const ref = { kind: 'chat', chatId: row.chatId } as const;
  const clicks = openClicks(ref, 'open');
  return (
    <div className={`sb-manager${active ? ' active' : ''}`} data-testid={`chat-row-${row.chatId}`}>
      <a
        href={hrefOf(ref)}
        className="sb-manager-link"
        title="Manager"
        onClick={clicks.onClick}
        onAuxClick={clicks.onAuxClick}
      >
        <Compass size={16} aria-hidden />
        Manager
      </a>
      <VoiceNoteButton chatId={row.chatId} />
      <button
        type="button"
        className="mic-btn"
        title={linkDown ? 'Calls need a connection' : 'Call'}
        disabled={linkDown}
        aria-label="call"
        data-testid="row-call"
        onClick={() => void startCall(row.chatId)}
      >
        <Phone size={14} aria-hidden />
      </button>
    </div>
  );
}
