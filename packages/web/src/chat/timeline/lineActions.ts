import { useState } from 'react';
import { errorCopy, type SystemLine, promptForNoteLabel } from '@patch/wire';
import { openPath } from '../../lib/open.js';
import type { Ref } from '../../model/types.js';
import { useChatStore, draftLinkedChat, linkedChatError } from '@patch/client';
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

const promptRef = (prompt: string): Ref => ({ kind: 'settings', page: 'prompts', prompt });

/** The actions a line carries, keyed on its type; none for a line that only informs. */
export function useLineActions(line: SystemLine, chatId: string): LineAction[] {
  const pushError = useUiStore((s) => s.pushError);
  const continued = useChatStore((s) => s.chats[chatId]?.continuedIn !== undefined);
  const [drafting, setDrafting] = useState(false);
  switch (line.type) {
    case 'session_gone':
      return continued
        ? []
        : [
            {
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
            },
          ];
    case 'linked_chat':
      return [
        {
          label: 'Open chat',
          testid: 'linked-chat-open',
          opens: { kind: 'chat', chatId: line.chatId },
        },
      ];
    case 'agent_returned':
      return [
        {
          label: 'Show agent',
          testid: 'agent-return-jump',
          onClick: () => showAgent(line.id),
        },
      ];
    case 'note': {
      // A note says which prompt it is: the one the catalogue declares under this label.
      const entry = promptForNoteLabel(line.label);
      return entry === null
        ? []
        : [
            {
              label: 'Open in Prompts',
              testid: 'note-prompt-link',
              opens: promptRef(entry.id),
            },
          ];
    }
    case 'goal':
      return line.judgeChatId === undefined
        ? []
        : [
            {
              label: 'Open',
              testid: 'goal-judge-open',
              opens: { kind: 'chat', chatId: line.judgeChatId },
            },
          ];
    default:
      return [];
  }
}
