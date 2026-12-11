// The chat-detail ⋯ menu (spec/15 § Chat detail): the mobile-only items (New
// chat, read aloud, Call, Documents) around the shared chat menu from
// @patch/wire, which decides what applies to a given chat.

import type { Href } from 'expo-router';
import {
  chatMenuItems,
  errorCopy,
  isReservedSpecialThread,
  type ChatMenuItemId,
  type ChatMenuSection,
} from '@patch/wire';
import type { ChatRow } from '../stores/types';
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
  /**
   * The DERIVED hidden state (spec/04 § Hidden) — pass `isHidden(row)`, so an
   * archived chat that keeps the flag is not offered Show.
   */
  hidden: boolean;
  /** A special thread turned off (spec/06 § Disabled). */
  disabled: boolean;
  /** The chat has no task list, so there is no task bar and "Add tasks" starts one. */
  noTasks?: boolean;
  /** The chat has side threads to open. */
  hasThreads?: boolean;
  /** Read-everything mode is on for this device. */
  readAll?: boolean;
  /** Read-aloud speed; when given, the menu offers a control to change it. */
  readRate?: number;
}

/** The shared menu items the mobile header can carry out; the rest wait on their handlers. */
const HANDLED: ReadonlySet<ChatMenuItemId> = new Set([
  'tools',
  'goal',
  'wake',
  'tasks',
  'threads',
  'copy-id',
  'disable',
  'clear-context',
  'pin',
  'snooze',
  'snooze-until-done',
  'hide',
  'show',
  'archive',
  'move',
  'delete',
]);

export interface KebabItem {
  id: string;
  label: string;
  section: ChatMenuSection;
}

/** The speed item's label; its id is `read-speed`. */
const readSpeed = (rate: number): string => `Reading speed ${rate}×`;

export function chatKebabItems(chatId: string, state: ChatMenuState): KebabItem[] {
  const reading: KebabItem[] = [
    {
      id: 'read-all',
      label: state.readAll ? 'Stop reading everything' : 'Read everything aloud',
      section: 'info',
    },
  ];
  if (state.readRate !== undefined) {
    reading.push({ id: 'read-speed', label: readSpeed(state.readRate), section: 'info' });
  }
  const items: KebabItem[] = [{ id: 'new-chat', label: 'New chat', section: 'open' }];
  for (const item of chatMenuItems(chatId, {
    pinned: state.pinned,
    snoozed: state.snoozed,
    hidden: state.hidden,
    archived: state.archived,
    active: !state.archived,
    disabled: state.disabled,
    noTasks: state.noTasks ?? false,
    hasThreads: state.hasThreads ?? false,
  })) {
    if (!HANDLED.has(item.id)) continue;
    if (item.id === 'copy-id') items.push(...reading);
    items.push(item);
    if (item.id === 'tools') {
      items.push({ id: 'documents', label: 'Documents', section: 'open' });
    }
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
  if (!row || row.hostId === '' || row.folder === '') {
    useUiStore.getState().pushError(errorCopy.title('hostNotFound'));
    return;
  }
  router.push({
    pathname: '/new-chat',
    params: { hostId: row.hostId, folder: row.folder, ...(model ? { model } : {}) },
  });
}
