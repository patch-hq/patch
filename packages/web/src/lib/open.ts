// Opening anything: the one entry point for the UI, chords, links, notifications
// and boot. Where a ref lands is decided by model/place.ts; this applies it.
import { useDeckStore } from '@patch/client';
import { linkedCardId } from '@patch/wire';
import { parseUrl } from '../layout/tabKinds.js';
import type { Intent } from '../model/place.js';
import { findTab, focusedTab } from '../model/select.js';
import { refKey } from '../model/tab.js';
import type { Ref } from '../model/types.js';
import { homeOf } from '../model/workspace.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { MIN_GROUP_WIDTH_PX, SIDEBAR_AUTO_COLLAPSE_WIDTH } from './responsiveShell.js';
import { openRefInNewWindow } from './newWindow.js';

/** Beside needs room for two groups; without it the ref takes over as a sidebar click would. */
const room = (): boolean => window.innerWidth >= SIDEBAR_AUTO_COLLAPSE_WIDTH + MIN_GROUP_WIDTH_PX;

export function openRef(ref: Ref, intent: Intent = 'open', seq?: number): void {
  if (intent === 'window') openRefInNewWindow(ref, seq);
  else useLayoutStore.getState().place(ref, intent === 'beside' && !room() ? 'open' : intent, seq);
}

/** Open what a URL names (a deep link or notification). Its `?seq=` is the chat's jump target. */
export function openPath(path: string, intent: Intent = 'open'): void {
  const ref = parseUrl(path);
  if (!ref) throw new Error(`Nothing opens at ${path}`);
  const seq = new URL(path, 'http://patch.local').searchParams.get('seq');
  if (seq !== null && !Number.isInteger(Number(seq)))
    throw new Error(`Bad seq "${seq}" in ${path}`);
  const card = linkedCardId(path);
  if (ref.kind === 'chat' && card !== null) useDeckStore.getState().openCard(ref.chatId, card);
  openRef(ref, intent, seq === null ? undefined : Number(seq));
}

/** Open a chat, with a decision card of it open when `cardId` is given. */
export function openChatCard(chatId: string, cardId?: string, intent: Intent = 'open'): void {
  if (cardId !== undefined) useDeckStore.getState().openCard(chatId, cardId);
  openRef({ kind: 'chat', chatId }, intent);
}

/** A link inside content: a chat or page (a subject) is a plain click, anything else joins the page being read. */
export function openLink(path: string): void {
  const ref = parseUrl(path);
  openPath(path, ref && refKey(homeOf(ref)) === refKey(ref) ? 'open' : 'add');
}

/** A tool button: close the ref's tab if it is the one on screen, otherwise add it. */
export function toggleRef(ref: Ref, intent: Intent = 'add'): void {
  const layout = useLayoutStore.getState();
  const open = findTab(layout, ref);
  if (open && focusedTab(layout).id === open.id) void layout.closeTab(open.id);
  else openRef(ref, intent);
}
