// What the ⋯ menu of a chat offers, and when (spec/14 and spec/15 chat menu).
// Surfaces draw the items they can carry out — their own icons, their own
// handlers — in the order given here, so the rule for what applies lives once.

import { SPECIAL_THREAD_IDS, isReservedSpecialThread } from './index.js';

export type ChatMenuItemId =
  | 'rename'
  | 'tools'
  | 'goal'
  | 'wake'
  | 'tasks'
  | 'threads'
  | 'read-all'
  | 'zen'
  | 'copy-id'
  | 'disable'
  | 'clear-context'
  | 'pin'
  | 'snooze'
  | 'snooze-until-done'
  | 'hide'
  | 'show'
  | 'archive'
  | 'move'
  | 'delete';

export interface ChatMenuItem {
  id: ChatMenuItemId;
  label: string;
}

export interface ChatMenuState {
  pinned: boolean;
  /** Derived (a lapsed wake time is not snoozed), not the stored flag. */
  snoozed: boolean;
  /** Derived: hidden only while active. */
  hidden: boolean;
  archived: boolean;
  /** An active chat, neither archived nor deleted. */
  active: boolean;
  /** A special thread turned off. */
  disabled: boolean;
  /** The chat has no task list. */
  noTasks: boolean;
  /** The chat has side threads to open. */
  hasThreads: boolean;
  /** Whether everything is read aloud as it arrives; absent where the surface cannot. */
  readAll?: boolean;
}

export function chatMenuItems(chatId: string, s: ChatMenuState): ChatMenuItem[] {
  const special = isReservedSpecialThread(chatId);
  const all: (ChatMenuItem & { when: boolean })[] = [
    { id: 'rename', label: 'Rename', when: !special },
    { id: 'tools', label: 'Tools', when: true },
    { id: 'goal', label: 'Set goal…', when: true },
    { id: 'wake', label: 'Loop or wake…', when: true },
    { id: 'tasks', label: 'Add tasks', when: s.noTasks },
    { id: 'threads', label: 'Threads', when: s.hasThreads },
    {
      id: 'read-all',
      label: s.readAll ? 'Stop reading aloud' : 'Read everything aloud',
      when: s.readAll !== undefined,
    },
    { id: 'zen', label: 'Zen mode', when: true },
    { id: 'copy-id', label: 'Copy chat ID', when: true },
    {
      id: 'disable',
      label: s.disabled ? 'Enable' : 'Disable',
      when: special && chatId !== SPECIAL_THREAD_IDS.manager,
    },
    { id: 'clear-context', label: 'Clear context', when: special },
    { id: 'show', label: 'Show chat', when: !special && s.hidden },
    { id: 'pin', label: s.pinned ? 'Unpin chat' : 'Pin chat', when: !special },
    { id: 'snooze', label: s.snoozed ? 'Unsnooze' : 'Snooze…', when: !special },
    { id: 'snooze-until-done', label: 'Snooze until done', when: !special && !s.snoozed },
    { id: 'hide', label: 'Hide', when: !special && s.active && !s.hidden },
    { id: 'archive', label: s.archived ? 'Unarchive chat' : 'Archive chat', when: !special },
    { id: 'move', label: 'Move to…', when: !special },
    { id: 'delete', label: 'Delete', when: !special },
  ];
  return all.filter((i) => i.when).map(({ id, label }) => ({ id, label }));
}
