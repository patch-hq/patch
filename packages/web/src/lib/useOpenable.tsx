// The click handlers and context menu for anything that opens a ref.
import type { JSX, MouseEvent } from 'react';
import { ExternalLink, FolderOpen, PanelRightOpen, Plus } from 'lucide-react';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '../components/ContextMenu.js';
import { refDragSource } from '../components/useTabDrag.js';
import type { Intent } from '../model/place.js';
import type { Ref } from '../model/types.js';
import { openRef } from './open.js';

type ClickHandlers = {
  onClick(e: MouseEvent): void;
  onAuxClick(e: MouseEvent): void;
};

/** Click opens with `intent`; ⌘/Ctrl-click opens a window, middle-click adds a tab. */
export const openClicks = (ref: Ref, intent: Intent = 'open', seq?: number): ClickHandlers => ({
  onClick: (e) => {
    e.preventDefault();
    openRef(ref, e.metaKey || e.ctrlKey ? 'window' : intent, seq);
  },
  onAuxClick: (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    openRef(ref, 'add', seq);
  },
});

/** The four ways to open a ref, as context menu items. */
export function openItems(ref: Ref, seq?: number): ContextMenuItem[] {
  const open = (intent: Intent) => () => openRef(ref, intent, seq);
  return [
    { id: 'open', label: 'Open', icon: <FolderOpen size={14} aria-hidden />, run: open('open') },
    {
      id: 'add',
      label: 'Add to this group',
      icon: <Plus size={14} aria-hidden />,
      run: open('add'),
    },
    {
      id: 'group',
      label: 'Open in new group',
      icon: <PanelRightOpen size={14} aria-hidden />,
      run: open('group'),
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
 * `intent` (links inside content pass 'add'); right-click offers all four; it
 * can be dragged onto a tab row or a group's edge.
 */
export function useOpenable(
  ref: Ref,
  intent: Intent = 'open',
  seq?: number,
): ClickHandlers &
  ReturnType<typeof refDragSource> & {
    onContextMenu(e: MouseEvent): void;
    menu: JSX.Element;
  } {
  const { anchor, openAt, close } = useContextMenu();
  return {
    ...openClicks(ref, intent, seq),
    ...refDragSource(ref),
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
