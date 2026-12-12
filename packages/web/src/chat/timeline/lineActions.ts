import { useState } from 'react';
import { errorCopy, type SystemLine } from '@patch/wire';
import { draftLinkedChat, linkedChatError } from '../../lib/linkedChat.js';
import { openPath } from '../../lib/open.js';
import { promptForNoteLabel } from '../../lib/prompts.js';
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

const promptRef = (prompt: string): Ref => ({ kind: 'settings', page: 'prompts', prompt });

/** The actions a line carries, keyed on its type; none for a line that only informs. `seq` is the line's place in the record. */
export function useLineActions(line: SystemLine, chatId: string, seq?: number): LineAction[] {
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
      // A ruling: the instructions the judge reads, and what it was handed for this one.
      return line.kind === 'started'
        ? []
        : [
            {
              label: 'Judge instructions',
              testid: 'goal-judge-prompt-link',
              opens: promptRef('goal.judge.core'),
            },
            {
              label: 'What the judge received',
              testid: 'goal-judge-context-link',
              onClick: () =>
                useUiStore
                  .getState()
                  .openContextPanel({ chatId, ...(seq === undefined ? {} : { seq }) }),
            },
          ];
    default:
      return [];
  }
}
