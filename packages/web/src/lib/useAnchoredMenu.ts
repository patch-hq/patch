import { useCallback, useRef, useState, type RefObject } from 'react';
import { useDismissOnClickOff } from './dismissOnClickOff.js';

export interface AnchoredMenu {
  open: boolean;
  toggle(): void;
  close(): void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  menuRef: RefObject<HTMLDivElement | null>;
}

/** Open state for a menu hanging off a trigger button; a press outside both, or Esc, closes it. */
export function useAnchoredMenu(): AnchoredMenu {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const toggle = useCallback(() => setOpen((o) => !o), []);
  useDismissOnClickOff(open, [menuRef, triggerRef], close);
  return { open, toggle, close, triggerRef, menuRef };
}
