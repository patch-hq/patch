// Dragging a tab: the source (a tab button), the row it can be dropped on (an
// insertion marker) and a group's outer edge (a split). A drag is a move, so
// every drop ends in the store's `moveTab`; released outside the window it leaves
// for a window of its own.
import { useState, type DragEvent } from 'react';
import { TAB_DRAG_TYPE } from '../lib/dragState.js';
import { openRef } from '../lib/open.js';
import { current } from '../model/tab.js';
import type { Edge, Tab } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';

/** Where the pointer is, as a fraction of the zone: the outer quarter of a side is that edge. */
const EDGE = 0.25;

function readTabId(e: DragEvent): string {
  const raw = e.dataTransfer.getData(TAB_DRAG_TYPE);
  const payload: unknown = JSON.parse(raw);
  const tabId = (payload as { tabId?: unknown }).tabId;
  if (typeof tabId !== 'string') throw new Error(`Not a tab drag: ${raw}`);
  return tabId;
}

const isTabDrag = (e: DragEvent): boolean => e.dataTransfer.types.includes(TAB_DRAG_TYPE);

/** The slot a tab dropped at `x` would take: before the first tab whose middle is to the right. */
function insertionIndex(row: HTMLElement, x: number): number {
  const tabs = [...row.querySelectorAll('[role="tab"]')];
  const next = tabs.findIndex((t) => {
    const box = t.getBoundingClientRect();
    return x < box.left + box.width / 2;
  });
  return next === -1 ? tabs.length : next;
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
    onDragStart: (e) => {
      e.dataTransfer.setData(TAB_DRAG_TYPE, JSON.stringify({ tabId: tab.id }));
      e.dataTransfer.effectAllowed = 'move';
    },
    onDragEnd: (e) => {
      const outside =
        e.clientX < 0 ||
        e.clientY < 0 ||
        e.clientX > window.innerWidth ||
        e.clientY > window.innerHeight;
      if (e.dataTransfer.dropEffect !== 'none' || !outside) return;
      openRef(current(tab), 'window');
      useLayoutStore.getState().closeTab(tab.id);
    },
  };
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
        useLayoutStore.getState().moveTab(readTabId(e), { groupId, index });
      },
    },
  };
}

/** A group's content as a drop target. Only its outer edges accept: there is no middle zone. */
export function useEdgeDrop(groupId: string): {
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
        useLayoutStore.getState().moveTab(readTabId(e), { groupId, edge });
      },
    },
  };
}
