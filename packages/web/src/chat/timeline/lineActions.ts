import { useState } from 'react';
import { errorCopy, type SystemLine } from '@patch/wire';
import { draftLinkedChat, linkedChatError } from '../../lib/linkedChat.js';
import { openPath } from '../../lib/open.js';
import type { Ref } from '../../model/types.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useUiStore } from '../../stores/uiStore.js';

/** What a line offers to do: a link to follow or a button to press. */
export interface LineAction {
  label: string;
  testid: string;
  /** A thing Patch opens, rendered as an openable link. */
  opens?: Ref;
  onClick?: () => void;
  disabled?: boolean;
}

function showAgent(id: string): void {
  document.querySelector(`[data-agent-spawn-id="${id}"]`)?.scrollIntoView({ block: 'center' });
}

/** The one action a line carries, keyed on its type; null for a line that only informs. */
export function useLineAction(line: SystemLine, chatId: string): LineAction | null {
  const pushError = useUiStore((s) => s.pushError);
  const continued = useChatStore((s) => s.chats[chatId]?.continuedIn !== undefined);
  const [drafting, setDrafting] = useState(false);
  switch (line.type) {
    case 'session_gone':
      return continued
        ? null
        : {
            label: 'Start a linked chat',
            testid: 'session-gone-linked-chat',
            disabled: drafting,
            onClick: () => {
              setDrafting(true);
              draftLinkedChat(chatId).then(openPath, (err: unknown) => {
                setDrafting(false);
                pushError(errorCopy.title('linkedChatFailed'), { detail: linkedChatError(err) });
              });
            },
          };
    case 'linked_chat':
      return {
        label: 'Open chat',
        testid: 'linked-chat-open',
        opens: { kind: 'chat', chatId: line.chatId },
      };
    case 'agent_returned':
      return {
        label: 'Show agent',
        testid: 'agent-return-jump',
        onClick: () => showAgent(line.id),
      };
    default:
      return null;
  }
}
