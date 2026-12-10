// Opening anything: the one entry point for the UI, chords, links, notifications
// and boot. Where a ref lands is decided by model/place.ts; this applies it.
import type { JSX, MouseEvent } from 'react';
import { ExternalLink, FolderOpen, PanelRightOpen, Plus } from 'lucide-react';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '../components/ContextMenu.js';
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

/** A tool button: close the ref's tab if it is the one on screen, otherwise open it. */
export function toggleRef(ref: Ref, intent: Intent = 'tool'): void {
  const layout = useLayoutStore.getState();
  const open = findByRef(layout, ref);
  if (open && focusedTab(layout)?.id === open.tab.id) layout.closeTab(open.tab.id);
  else openRef(ref, intent);
}

type ClickHandlers = {
  onClick(e: MouseEvent): void;
  onAuxClick(e: MouseEvent): void;
};

/** Click opens with `intent`; ⌘/Ctrl-click opens a window, middle-click a new tab. */
export const openClicks = (ref: Ref, intent: Intent = 'here', seq?: number): ClickHandlers => ({
  onClick: (e) => {
    e.preventDefault();
    openRef(ref, e.metaKey || e.ctrlKey ? 'window' : intent, seq);
  },
  onAuxClick: (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    openRef(ref, 'tab', seq);
  },
});

/** The four ways to open a ref, as context menu items. */
export function openItems(ref: Ref, seq?: number): ContextMenuItem[] {
  const open = (intent: Intent) => () => openRef(ref, intent, seq);
  return [
    { id: 'here', label: 'Open', icon: <FolderOpen size={14} aria-hidden />, run: open('here') },
    { id: 'tab', label: 'Open in new tab', icon: <Plus size={14} aria-hidden />, run: open('tab') },
    {
      id: 'side',
      label: 'Open to the side',
      icon: <PanelRightOpen size={14} aria-hidden />,
      run: open('side'),
    },
    {
      id: 'window',
      label: 'Open in new window',
      icon: <ExternalLink size={14} aria-hidden />,
      run: open('window'),
    },
  ];
}

/**
 * Handlers and context menu for anything that opens a ref. Click opens with
 * `intent` (links inside content pass 'side'); right-click offers all four.
 */
export function useOpenable(
  ref: Ref,
  intent: Intent = 'here',
  seq?: number,
): ClickHandlers & {
  onContextMenu(e: MouseEvent): void;
  menu: JSX.Element;
} {
  const { anchor, openAt, close } = useContextMenu();
  return {
    ...openClicks(ref, intent, seq),
    onContextMenu: openAt,
    menu: (
      <ContextMenu
        anchor={anchor}
        onClose={close}
        label="Open"
        testId="open-menu"
        items={openItems(ref, seq)}
      />
    ),
  };
}
