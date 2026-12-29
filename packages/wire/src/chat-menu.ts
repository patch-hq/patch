// What the ⋯ menu of a chat offers, and when (spec/14 and spec/15 chat menu).
// Surfaces draw the items they can carry out — their own icons, their own
// handlers — in the order given here, so the rule for what applies lives once.

import { SPECIAL_THREAD_IDS, isReservedSpecialThread } from './index.js';

export type ChatMenuItemId =
  | 'rename'
  | 'tools'
  | 'context'
  | 'goal'
  | 'wake'
  | 'tasks'
  | 'threads'
  | 'read-all'
  | 'zen'
  | 'copy-link'
  | 'copy-id'
  | 'disable'
  | 'clear-context'
  | 'pin'
  | 'snooze'
  | 'hide'
  | 'show'
  | 'untrust-folder'
  | 'archive'
  | 'move'
  | 'delete';

/** Items of one section sit together; surfaces draw a separator between sections. */
export type ChatMenuSection = 'open' | 'info' | 'special' | 'lifecycle' | 'danger';

export interface ChatMenuItem {
  id: ChatMenuItemId;
  label: string;
  section: ChatMenuSection;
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
  /** The chat has a goal still being worked on. */
  hasGoal: boolean;
  /** The chat has no task list. */
  noTasks: boolean;
  /** The chat has side threads to open. */
  hasThreads: boolean;
  /** Whether everything is read aloud as it arrives; absent where the surface cannot. */
  readAll?: boolean;
  /** The host says untrusting the chat's folder would take effect (spec/04 § Folder trust). */
  canUntrustFolder?: boolean;
}

export function chatMenuItems(chatId: string, s: ChatMenuState): ChatMenuItem[] {
  const special = isReservedSpecialThread(chatId);
  const all: (ChatMenuItem & { when: boolean })[] = [
    { id: 'rename', label: 'Rename', section: 'open', when: !special },
    { id: 'tools', label: 'Tools', section: 'open', when: true },
    { id: 'context', label: 'What the agent received', section: 'open', when: true },
    { id: 'goal', label: s.hasGoal ? 'Edit goal' : 'Set goal…', section: 'open', when: true },
    { id: 'wake', label: 'Loop or wake…', section: 'open', when: true },
    { id: 'tasks', label: 'Add tasks', section: 'open', when: s.noTasks },
    { id: 'threads', label: 'Threads', section: 'open', when: s.hasThreads },
    {
      id: 'read-all',
      label: s.readAll ? 'Stop reading aloud' : 'Read everything aloud',
      section: 'open',
      when: s.readAll !== undefined,
    },
    { id: 'zen', label: 'Zen mode', section: 'open', when: true },
    { id: 'copy-link', label: 'Copy link', section: 'info', when: true },
    { id: 'copy-id', label: 'Copy chat ID', section: 'info', when: true },
    {
      id: 'disable',
      label: s.disabled ? 'Enable' : 'Disable',
      section: 'special',
      when: special && chatId !== SPECIAL_THREAD_IDS.manager,
    },
    { id: 'clear-context', label: 'Clear context', section: 'special', when: special },
    { id: 'show', label: 'Show chat', section: 'lifecycle', when: !special && s.hidden },
    { id: 'pin', label: s.pinned ? 'Unpin' : 'Pin', section: 'lifecycle', when: !special },
    {
      id: 'snooze',
      label: s.snoozed ? 'Unsnooze' : 'Snooze…',
      section: 'lifecycle',
      when: !special,
    },
    { id: 'hide', label: 'Hide', section: 'lifecycle', when: !special && s.active && !s.hidden },
    {
      id: 'archive',
      label: s.archived ? 'Unarchive' : 'Archive',
      section: 'lifecycle',
      when: !special,
    },
    {
      id: 'untrust-folder',
      label: 'Untrust folder',
      section: 'lifecycle',
      when: s.canUntrustFolder === true,
    },
    { id: 'move', label: 'Move to…', section: 'lifecycle', when: true },
    { id: 'delete', label: 'Delete', section: 'danger', when: !special },
  ];
  return all.filter((i) => i.when).map(({ id, label, section }) => ({ id, label, section }));
}
