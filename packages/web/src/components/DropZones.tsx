// The four edge zones laid over a group's content while a tab is dragged: dropping
// on one splits the group on that side. The middle accepts nothing.
import type { JSX } from 'react';
import { useTabDragging } from '../lib/dragState.js';
import { useEdgeDrop } from './useTabDrag.js';

export function DropZones({ groupId }: { groupId: string }): JSX.Element | null {
  const dragging = useTabDragging();
  const { zone, props } = useEdgeDrop(groupId);
  if (!dragging) return null;
  return (
    <div className="drop-zones" data-testid={`drop-zones-${groupId}`} {...props}>
      {zone ? (
        <div className={`drop-zone drop-zone-${zone}`} data-testid={`drop-zone-${zone}`}>
          Split {zone}
        </div>
      ) : null}
    </div>
  );
}
