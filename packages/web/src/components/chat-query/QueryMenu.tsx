// A toolbar button with a pop-up under it, dismissed by a click off it or Esc
// (spec/14 § Dismissing pop-ups). The one owner of that for the view's menus.
import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';

export function QueryMenu({
  label,
  testId,
  active = false,
  children,
}: {
  label: string;
  testId: string;
  /** Drawn as in use, e.g. a filter is set. */
  active?: boolean;
  children: (close: () => void) => ReactNode;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  useDismissOnClickOff(open, [popupRef, triggerRef], () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <div className="cq-menu">
      <button
        type="button"
        ref={triggerRef}
        className={`cq-trigger${active ? ' active' : ''}`}
        data-testid={`${testId}-trigger`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
        <ChevronDown size={14} aria-hidden />
      </button>
      {open ? (
        <div className="cq-popup" data-testid={`${testId}-popup`} ref={popupRef}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}
