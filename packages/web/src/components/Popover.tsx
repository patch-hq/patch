// A floating panel hung off an anchor element. It is portalled to the body and
// positioned from the anchor's measured rect, so nothing in the page can clip or
// paint over it; it opens on whichever side has room (usePopupPlacement) and
// closes on a press outside the anchor and panel, or Escape. Mount it while it
// is open.

import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useDismissOnClickOff } from '../lib/dismissOnClickOff.js';
import { usePopupPlacement } from '../lib/popupPlacement.js';

const GAP = 4;
const EDGE = 8;

const sameRect = (a: DOMRect, b: DOMRect): boolean =>
  a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

export function Popover({
  anchorRef,
  onClose,
  align = 'start',
  role,
  label,
  testId,
  className = '',
  maxHeight,
  matchWidth = false,
  over = false,
  children,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Which edge of the anchor the panel lines up with. */
  align?: 'start' | 'end';
  role?: 'menu' | 'listbox' | 'dialog';
  label?: string;
  testId?: string;
  className?: string;
  /** A ceiling under the room the placement finds. */
  maxHeight?: number;
  /** Draw the panel exactly as wide as its anchor. */
  matchWidth?: boolean;
  /** Lay the panel over its anchor, which it takes the place of, rather than beside it. */
  over?: boolean;
  children: ReactNode;
}): JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null);
  const placement = usePopupPlacement(anchorRef, true);
  const [rect, setRect] = useState(() => anchorRef.current?.getBoundingClientRect() ?? null);
  const [left, setLeft] = useState<number | null>(null);
  useDismissOnClickOff(true, [panelRef, anchorRef], onClose);
  // Read while rendering: a child with autoFocus has taken focus by the time an effect runs.
  const [openedFrom] = useState(() => document.activeElement);

  // After every render, not only the first: what redraws the panel can also move its anchor.
  useLayoutEffect(() => {
    function measure(): void {
      const next = anchorRef.current?.getBoundingClientRect();
      if (next) setRect((prev) => (prev !== null && sameRect(prev, next) ? prev : next));
    }
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  });

  // A list is as wide as its longest row: pull it back inside the window when the anchor sits near the right edge.
  useLayoutEffect(() => {
    if (align !== 'start' || rect === null || panelRef.current === null) return;
    const room = window.innerWidth - panelRef.current.offsetWidth - EDGE;
    setLeft(Math.max(EDGE, Math.min(rect.left, room)));
  }, [align, rect]);

  if (rect === null) return null;
  const style: CSSProperties = {
    position: 'fixed',
    maxHeight: Math.min(placement.maxHeight, maxHeight ?? Infinity),
    ...(matchWidth ? { width: rect.width } : {}),
    ...(align === 'start'
      ? { left: left ?? rect.left }
      : { right: Math.max(EDGE, window.innerWidth - rect.right) }),
    ...(over
      ? { top: rect.top }
      : placement.direction === 'down'
        ? { top: rect.bottom + GAP }
        : { bottom: window.innerHeight - rect.top + GAP }),
  };
  return createPortal(
    <div
      ref={panelRef}
      className={`menu popover ${className}`}
      role={role}
      aria-label={label}
      data-testid={testId}
      data-direction={placement.direction}
      style={style}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && openedFrom instanceof HTMLElement)
          openedFrom.focus();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
