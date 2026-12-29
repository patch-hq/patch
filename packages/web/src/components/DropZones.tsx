// The four edge zones laid over a pane while a tab is dragged: dropping on one shows
// the tab on that side, in the same group. The middle accepts nothing.
import type { JSX } from 'react';
import { useTabDragging } from '../lib/dragState.js';
import { useEdgeDrop } from './useTabDrag.js';

export function DropZones({ tabId }: { tabId: string }): JSX.Element | null {
  const dragging = useTabDragging();
  const { zone, props } = useEdgeDrop(tabId);
  if (!dragging) return null;
  return (
    <div className="drop-zones" data-testid={`drop-zones-${tabId}`} {...props}>
      {zone ? (
        <div className={`drop-zone drop-zone-${zone}`} data-testid={`drop-zone-${zone}`}>
          Split {zone}
        </div>
      ) : null}
    </div>
  );
}
