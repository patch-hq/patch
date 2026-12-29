// Dragging a tab, or anything that opens as one (a sidebar chat row): the source,
// the row it can be dropped on (an insertion marker) and a pane's outer edge (a
// split inside the group). A tab moves; a ref opens through `place`. Released outside the window a
// tab leaves for a window of its own.
import { useState, type DragEvent } from 'react';
import { TAB_DRAG_TYPE } from '../lib/dragState.js';
import { openRef } from '../lib/open.js';
import { isRef, type Edge, type Ref, type Tab } from '../model/types.js';
import { useLayoutStore, type MoveTarget } from '../stores/layoutStore.js';

/** Where the pointer is, as a fraction of the zone: the outer quarter of a side is that edge. */
const EDGE = 0.25;

/** What a drag carries: an open tab, or a ref that is not open yet. */
type Dragged = { tabId: string } | { ref: Ref };

function setDragged(e: DragEvent, dragged: Dragged): void {
  e.dataTransfer.setData(TAB_DRAG_TYPE, JSON.stringify(dragged));
  e.dataTransfer.effectAllowed = 'move';
}

function dropOn(e: DragEvent, target: MoveTarget): void {
  const raw = e.dataTransfer.getData(TAB_DRAG_TYPE);
  const payload = JSON.parse(raw) as { tabId?: unknown; ref?: unknown };
  if (typeof payload.tabId === 'string') {
    useLayoutStore.getState().moveTab(payload.tabId, target);
  } else if (isRef(payload.ref)) {
    openRef(
      payload.ref,
      'index' in target ? { type: 'drop-tab', ...target } : { type: 'split', ...target },
    );
  } else {
    throw new Error(`Not a tab drag: ${raw}`);
  }
}

const isTabDrag = (e: DragEvent): boolean => e.dataTransfer.types.includes(TAB_DRAG_TYPE);

/** The slot a tab dropped at `x` would take: before the first tab whose middle is to the right, and never between joined tabs. */
function insertionIndex(row: HTMLElement, x: number): number {
  const tabs = [...row.querySelectorAll('[role="tab"]')];
  const next = tabs.findIndex((t) => {
    const box = t.getBoundingClientRect();
    return x < box.left + box.width / 2;
  });
  if (next === -1) return tabs.length;
  const pair = tabs[next]!.closest('.tab-pair');
  return pair && tabs[next] !== pair.firstElementChild
    ? tabs.indexOf(pair.lastElementChild!) + 1
    : next;
}

export function edgeAt(box: DOMRect, x: number, y: number): Edge | null {
  const fx = (x - box.left) / box.width;
  const fy = (y - box.top) / box.height;
  if (fx < EDGE) return 'left';
  if (fx > 1 - EDGE) return 'right';
  if (fy < EDGE) return 'top';
  if (fy > 1 - EDGE) return 'bottom';
  return null;
}

/** Props that make a tab button draggable. */
export function dragSource(tab: Tab): {
  draggable: true;
  onDragStart(e: DragEvent): void;
  onDragEnd(e: DragEvent): void;
} {
  return {
    draggable: true,
    onDragStart: (e) => setDragged(e, { tabId: tab.id }),
    onDragEnd: (e) => {
      const outside =
        e.clientX < 0 ||
        e.clientY < 0 ||
        e.clientX > window.innerWidth ||
        e.clientY > window.innerHeight;
      if (e.dataTransfer.dropEffect !== 'none' || !outside) return;
      openRef(tab.ref, 'window');
      useLayoutStore.getState().closeTab(tab.id);
    },
  };
}

/** Props that make a row that opens `ref` draggable onto a tab row or a pane's edge. */
export function refDragSource(ref: Ref): { draggable: true; onDragStart(e: DragEvent): void } {
  return { draggable: true, onDragStart: (e) => setDragged(e, { ref }) };
}

/** A tab row as a drop target. `marker` is the index the tab would be inserted at. */
export function useRowDrop(groupId: string): {
  marker: number | null;
  props: { onDragOver(e: DragEvent): void; onDragLeave(): void; onDrop(e: DragEvent): void };
} {
  const [marker, setMarker] = useState<number | null>(null);
  return {
    marker,
    props: {
      onDragOver: (e) => {
        if (!isTabDrag(e)) return;
        e.preventDefault();
        setMarker(insertionIndex(e.currentTarget as HTMLElement, e.clientX));
      },
      onDragLeave: () => setMarker(null),
      onDrop: (e) => {
        if (!isTabDrag(e)) return;
        e.preventDefault();
        const index = insertionIndex(e.currentTarget as HTMLElement, e.clientX);
        setMarker(null);
        dropOn(e, { groupId, index });
      },
    },
  };
}

/** The pane showing `tabId` as a drop target. Only its outer edges accept: there is no middle zone. */
export function useEdgeDrop(tabId: string): {
  zone: Edge | null;
  props: { onDragOver(e: DragEvent): void; onDragLeave(): void; onDrop(e: DragEvent): void };
} {
  const [zone, setZone] = useState<Edge | null>(null);
  const at = (e: DragEvent): Edge | null =>
    edgeAt((e.currentTarget as HTMLElement).getBoundingClientRect(), e.clientX, e.clientY);
  return {
    zone,
    props: {
      onDragOver: (e) => {
        if (!isTabDrag(e)) return;
        const edge = at(e);
        if (edge) e.preventDefault();
        setZone(edge);
      },
      onDragLeave: () => setZone(null),
      onDrop: (e) => {
        if (!isTabDrag(e)) return;
        const edge = at(e);
        setZone(null);
        if (!edge) return;
        e.preventDefault();
        dropOn(e, { tabId, edge });
      },
    },
  };
}
