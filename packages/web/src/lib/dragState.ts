// dragState — whether a tab is being dragged, so groups draw their drop zones only
// while there is something to drop. A native drag exposes its payload types only to
// the elements it passes over, so this reads them once at `dragstart`.
import { useSyncExternalStore } from 'react';

/** The custom MIME type a tab drag carries: `{ tabId }` or `{ ref }` JSON. Not `text/plain`, so a
 *  tab title can't be "dropped" as text into a composer or an address bar. */
export const TAB_DRAG_TYPE = 'application/x-patch-tab';

let dragging = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (dragging === next) return;
  dragging = next;
  for (const l of listeners) l();
}

let installed = false;
function install(): void {
  if (installed) return;
  installed = true;
  // Bubble phase: the source's own `dragstart` has already set the payload.
  window.addEventListener('dragstart', (e) => set(!!e.dataTransfer?.types.includes(TAB_DRAG_TYPE)));
  window.addEventListener('dragend', () => set(false), true);
  window.addEventListener('drop', () => set(false));
}

function subscribe(l: () => void): () => void {
  install();
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTabDragging(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => dragging,
    () => false,
  );
}

/** Test-only: jsdom has no native drags. */
export function _setTabDragging(next: boolean): void {
  set(next);
}
