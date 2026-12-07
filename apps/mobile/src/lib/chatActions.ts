// Pure derivation of the chat-detail ⋯ menu (spec/15 § Chat detail), in
// parity with desktop's header actions (packages/web/src/components/
// ChatHeader.tsx): New chat, Call, Tools, Show (a hidden chat), Pin, Snooze,
// Archive, Disable, and Delete last. Each item appears only where it applies:
//
// - Manager occupy fixed slots, so they cannot be pinned,
//   snoozed, archived or deleted — but they CAN be turned off (Disable, spec/06
//   § Disabled) or have their session rotated (Clear context, spec/06 §
//   Session rotation), and still start a new chat.
// - The read-only mirror (Speakers) has no call and nothing a tool
//   switch could gate, so it drops Call and Tools too.
//
// The raw wire event log is NOT reachable from the chat view — it is a
// developer surface available via the CLI (`patch history` / `patch doctor`).

import { SPECIAL_THREAD_IDS, isReservedSpecialThread } from '@patch/wire';

export interface ChatMenuState {
  pinned: boolean;
  /**
   * The DERIVED snooze state (spec/04 § Snooze), not a stored flag — pass
   * `isSnoozed(row)` so a lapsed wake time offers Snooze again rather than an
   * Unsnooze that would clear nothing.
   */
  snoozed: boolean;
  archived: boolean;
  /**
   * The DERIVED hidden state (spec/04 § Hidden) — pass `isHidden(row)`, so an
   * archived chat that keeps the flag is not offered Show.
   */
  hidden: boolean;
  /** A special thread turned off (spec/06 § Disabled). */
  disabled: boolean;
  /** The chat has no task list, so there is no task bar and "Add tasks" starts one. */
  noTasks?: boolean;
  /** Read-everything mode is on for this device. */
  readAll?: boolean;
  /** Read-aloud speed; when given, the menu offers a control to change it. */
  readRate?: number;
}

/** Label prefix of the read-aloud speed item; the speed follows it. */
export const READ_SPEED_PREFIX = 'Reading speed ';

export function chatKebabItems(chatId: string, state: ChatMenuState): string[] {
  const items = ['New chat', state.readAll ? 'Stop reading everything' : 'Read everything aloud'];
  if (state.readRate !== undefined) items.push(`${READ_SPEED_PREFIX}${state.readRate}×`);
  items.push('Call', 'Tools', 'Documents');
  if (state.noTasks) items.push('Add tasks');
  items.push('Loop or wake…');
  if (isReservedSpecialThread(chatId)) {
    // The Manager's on/off is the Auto manager toggle at the top of its chat.
    if (chatId !== SPECIAL_THREAD_IDS.manager) items.push(state.disabled ? 'Enable' : 'Disable');
    items.push('Clear context');
    return items;
  }
  if (state.hidden) items.push('Show chat');
  items.push(
    state.pinned ? 'Unpin chat' : 'Pin chat',
    state.snoozed ? 'Unsnooze chat' : 'Snooze chat',
    state.archived ? 'Unarchive chat' : 'Archive chat',
    'Move to…',
    'Delete chat',
  );
  return items;
}
