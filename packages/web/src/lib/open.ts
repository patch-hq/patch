// Opening anything: the one entry point for the UI, chords, links, notifications
// and boot. Where a ref lands is decided by model/place.ts; this applies it.
import { parseUrl } from '../layout/tabKinds.js';
import { place, type Intent } from '../model/place.js';
import { focusedTab, findByRef } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { openRefInNewWindow } from './newWindow.js';

export function openRef(ref: Ref, intent: Intent = 'here', seq?: number): void {
  const layout = useLayoutStore.getState();
  const plan = place(layout, ref, intent, seq);
  if (plan.op === 'window') openRefInNewWindow(plan.ref, plan.seq);
  else layout.place(plan);
}

/** Open what a URL names (a deep link or notification). Its `?seq=` is the chat's jump target. */
export function openPath(path: string, intent: Intent = 'here'): void {
  const ref = parseUrl(path);
  if (!ref) throw new Error(`Nothing opens at ${path}`);
  const seq = new URL(path, 'http://patch.local').searchParams.get('seq');
  if (seq !== null && !Number.isInteger(Number(seq)))
    throw new Error(`Bad seq "${seq}" in ${path}`);
  openRef(ref, intent, seq === null ? undefined : Number(seq));
}

/** A link inside content: another chat opens in place, anything else beside the page being read. */
export function openLink(path: string): void {
  openPath(path, parseUrl(path)?.kind === 'chat' ? 'here' : 'side');
}

/** A tool button: close the ref's tab if it is the one on screen, otherwise open it. */
export function toggleRef(ref: Ref, intent: Intent = 'tool'): void {
  const layout = useLayoutStore.getState();
  const open = findByRef(layout, ref);
  if (open && focusedTab(layout)?.id === open.tab.id) layout.closeTab(open.tab.id);
  else openRef(ref, intent);
}

/**
 * A draft tab became the thing it was a draft of (a new job saved, a new chat sent):
 * the same tab shows `ref`, with no history entry and no change of focus. If the
 * tab was closed meanwhile nothing opens.
 */
export const promoteTab = (tabId: string, ref: Ref): void =>
  useLayoutStore.getState().navigate(tabId, ref, { replace: true });
