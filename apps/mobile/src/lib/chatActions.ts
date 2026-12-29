// The chat-detail ⋯ menu (spec/15 § Chat detail), in three plain groups:
// Talk (Call, Read aloud), Open (Open a file, Find in chat, New chat, Tools, Threads) and This
// chat (goal, tasks, wake, Copy link, the special-thread switches, Snooze, Archive, Move,
// Delete). The shared chat menu from @patch/wire decides what applies to a
// given chat; the phone carries a short subset of it. Pin, Hide and Show stay
// on the Chats tab's long-press sheet, Copy chat ID stays on desktop, and the
// reading speed is in Settings → Chats.

import type { Href } from 'expo-router';
import {
  chatMenuItems,
  errorCopy,
  isReservedSpecialThread,
  SPECIAL_THREAD_IDS,
  type ChatMenuItemId,
} from '@patch/wire';
import { type ChatRow } from '@patch/client';
import { useUiStore } from '../stores/uiStore';

interface ChatMenuState {
  pinned: boolean;
  /**
   * The DERIVED snooze state (spec/04 § Snooze), not a stored flag — pass
   * `isSnoozed(row)` so a lapsed wake time offers Snooze again rather than an
   * Unsnooze that would clear nothing.
   */
  snoozed: boolean;
  archived: boolean;
  /** The DERIVED hidden state (spec/04 § Hidden) — pass `isHidden(row)`. */
  hidden: boolean;
  /** A special thread turned off (spec/06 § Disabled). */
  disabled: boolean;
  /** The chat has a goal still being worked on. */
  hasGoal?: boolean;
  /** The chat has no task list, so there is no task bar and "Add tasks" starts one. */
  noTasks?: boolean;
  /** The chat has side threads to open. */
  hasThreads?: boolean;
  /** The Read aloud feature is switched on: its item is offered. */
  readAloud?: boolean;
  /** Read-everything mode is on for this device: Read aloud is ticked. */
  readAll?: boolean;
  /** The Manager's account-wide Auto-notify is on: ticked. */
  autoNotify?: boolean;
  /** Untrusting the chat's folder would take effect. */
  canUntrustFolder?: boolean;
}

/** The shared menu items the phone carries. */
const ON_PHONE: ReadonlySet<ChatMenuItemId> = new Set([
  'tools',
  'context',
  'goal',
  'wake',
  'tasks',
  'threads',
  'copy-link',
  'disable',
  'clear-context',
  'snooze',
  'untrust-folder',
  'archive',
  'move',
  'delete',
]);

export type KebabSection = 'talk' | 'open' | 'chat';

/** Each group's plain heading, in the order the menu draws them. */
export const KEBAB_HEADINGS: Record<KebabSection, string> = {
  talk: 'Talk',
  open: 'Open',
  chat: 'This chat',
};

export interface KebabItem {
  id: string;
  label: string;
  section: KebabSection;
  /** A switch that is on: drawn ticked. */
  selected?: boolean;
}

export function chatKebabItems(chatId: string, state: ChatMenuState): KebabItem[] {
  const manager = chatId === SPECIAL_THREAD_IDS.manager;
  const shared = chatMenuItems(chatId, {
    pinned: state.pinned,
    snoozed: state.snoozed,
    hidden: state.hidden,
    archived: state.archived,
    active: !state.archived,
    disabled: state.disabled,
    hasGoal: state.hasGoal ?? false,
    noTasks: state.noTasks ?? false,
    hasThreads: state.hasThreads ?? false,
    canUntrustFolder: state.canUntrustFolder ?? false,
  }).filter((i) => ON_PHONE.has(i.id));
  const opens = new Set<ChatMenuItemId>(['tools', 'threads']);
  const items: KebabItem[] = [
    ...(state.readAloud
      ? [
          {
            id: 'read-all',
            label: 'Read aloud',
            section: 'talk' as const,
            selected: state.readAll ?? false,
          },
        ]
      : []),
    { id: 'open-file', label: 'Open a file', section: 'open' },
    { id: 'find', label: 'Find in chat', section: 'open' },
    { id: 'new-chat', label: 'New chat', section: 'open' },
  ];
  for (const item of shared.filter((i) => opens.has(i.id))) {
    items.push({ id: item.id, label: item.label, section: 'open' });
  }
  if (manager) items.push({ id: 'manager-settings', label: 'Manager settings', section: 'open' });
  for (const item of shared.filter((i) => !opens.has(i.id))) {
    items.push({ id: item.id, label: item.label, section: 'chat' });
  }
  if (manager) {
    items.push({
      id: 'auto-notify',
      label: 'Auto-notify',
      section: 'chat',
      selected: state.autoNotify ?? false,
    });
  }
  return items;
}

/**
 * Open the new-chat screen set to this chat's folder on its host — "another
 * one here", optionally on `model`. Nothing is created until the first send.
 * A special thread's folder is its own working dir, so it opens on the default.
 */
export function openNewChatHere(
  router: { push(href: Href): void },
  chatId: string,
  row: ChatRow | undefined,
  model?: string,
): void {
  if (isReservedSpecialThread(chatId)) {
    router.push('/new-chat');
    return;
  }
  if (!row || row.folder === '') {
    useUiStore.getState().pushError(errorCopy.title('hostNotFound'));
    return;
  }
  router.push({
    pathname: '/new-chat',
    params: { hostId: row.hostId, folder: row.folder, ...(model ? { model } : {}) },
  });
}
