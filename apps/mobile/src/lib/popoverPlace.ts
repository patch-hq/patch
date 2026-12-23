// Where a popover sits: against the control that opened it, inside the area it may draw in.
import { space } from './theme';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PopoverPlace {
  /** The edge of the area the card hangs from, and how far in. */
  vertical: { top: number } | { bottom: number };
  maxHeight: number;
  /** The side of the control the card lines up with; it grows away from it. */
  side: 'left' | 'right';
  /** The gap between that side of the area's margin and the card, given up if the card needs the width. */
  indent: number;
}

export const MARGIN = space.md;
const GAP = space.sm;
/** Room below a control that is enough to open downwards even when there is more above. */
const ENOUGH = 320;

/** Both rects are in window coordinates; the place is relative to `area`. */
export function placeBeside(area: Rect, control: Rect): PopoverPlace {
  const top = control.y - area.y;
  const left = control.x - area.x;
  const bottom = top + control.height;
  const right = left + control.width;
  const above = top - GAP - MARGIN;
  const below = area.height - bottom - GAP - MARGIN;
  const down = below >= Math.min(ENOUGH, above);
  const side = left + control.width / 2 < area.width / 2 ? 'left' : 'right';
  return {
    vertical: down ? { top: bottom + GAP } : { bottom: area.height - top + GAP },
    maxHeight: Math.max(0, down ? below : above),
    side,
    indent: Math.max(0, (side === 'left' ? left : area.width - right) - MARGIN),
  };
}
