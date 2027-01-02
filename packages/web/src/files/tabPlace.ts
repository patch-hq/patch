import { parentOf, useChatStore } from '@patch/client';
import { chatIdOf, focusedRef } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useFilesUiStore } from './filesUiStore.js';

/** The folder `ref` is in: a file's own, a chat's; none for a page. */
export function placeOf(ref: Ref): { hostId: string; folder: string } | undefined {
  if (ref.kind === 'file') return { hostId: ref.hostId, folder: parentOf(ref.path) };
  const chat = useChatStore.getState().chats[chatIdOf(ref) ?? ''];
  return chat?.hostId ? { hostId: chat.hostId, folder: chat.folder } : undefined;
}

/** ⌘P: find on the host of the tab in front, or the explorer's when that tab is on none. */
export function findFromTab(): void {
  const place = placeOf(focusedRef(useLayoutStore.getState()));
  useFilesUiStore.getState().openQuickOpen(place?.hostId);
}
