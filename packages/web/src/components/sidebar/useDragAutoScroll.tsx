// While something is dragged over the sidebar list, holding it near the top or
// bottom edge scrolls the list that way (spec/14 § Dragging in the sidebar).
// Browsers do not scroll an overflow box during a native drag, so a row far
// down the list could not reach a task at the top. The edge being scrolled
// shows a band, so the scroll reads as something the drag is doing.

import { useEffect, useRef, useState, type JSX, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp } from 'lucide-react';

/** How close to an edge, in px, the pointer has to be to scroll. */
export const EDGE_PX = 48;
/** Fastest scroll, in px per frame, with the pointer right at the edge. */
const MAX_STEP = 18;

/** Pixels to scroll this frame for a pointer at `y` over a box from `top` to `bottom`. */
export function autoScrollStep(y: number, top: number, bottom: number): number {
  if (y < top + EDGE_PX) return -Math.ceil(MAX_STEP * Math.min(1, (top + EDGE_PX - y) / EDGE_PX));
  if (y > bottom - EDGE_PX) {
    return Math.ceil(MAX_STEP * Math.min(1, (y - (bottom - EDGE_PX)) / EDGE_PX));
  }
  return 0;
}

export function useDragAutoScroll(ref: RefObject<HTMLElement | null>): JSX.Element | null {
  const [edge, setEdge] = useState<'up' | 'down' | null>(null);
  const step = useRef(0);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    const stop = (): void => {
      step.current = 0;
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      setEdge(null);
    };
    const tick = (): void => {
      const el = ref.current;
      if (el === null || step.current === 0) {
        frame.current = null;
        return;
      }
      el.scrollTop += step.current;
      frame.current = requestAnimationFrame(tick);
    };
    const onOver = (e: DragEvent): void => {
      const el = ref.current;
      if (el === null) return;
      const r = el.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right;
      const s = inside ? autoScrollStep(e.clientY, r.top, r.bottom) : 0;
      const atEnd =
        (s < 0 && el.scrollTop <= 0) ||
        (s > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight);
      step.current = atEnd ? 0 : s;
      setEdge(step.current < 0 ? 'up' : step.current > 0 ? 'down' : null);
      if (step.current !== 0 && frame.current === null) frame.current = requestAnimationFrame(tick);
    };
    document.addEventListener('dragover', onOver);
    document.addEventListener('dragend', stop);
    document.addEventListener('drop', stop);
    return () => {
      document.removeEventListener('dragover', onOver);
      document.removeEventListener('dragend', stop);
      document.removeEventListener('drop', stop);
      stop();
    };
  }, [ref]);

  const el = ref.current;
  if (edge === null || el === null) return null;
  const r = el.getBoundingClientRect();
  return createPortal(
    <div
      className={`sb-autoscroll is-${edge}`}
      data-testid={`sb-autoscroll-${edge}`}
      aria-hidden
      style={{
        left: r.left,
        width: r.width,
        ...(edge === 'up' ? { top: r.top } : { top: r.bottom - EDGE_PX }),
      }}
    >
      {edge === 'up' ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
    </div>,
    document.body,
  );
}
