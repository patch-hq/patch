// The one dialog shell: portal, scrim, role, Escape, Enter, focus trap and
// focus restore. A dialog is `role="dialog"`, which is what keeps `focusClaim`
// from pulling focus out from under it.

import {
  useEffect,
  useRef,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

// Only the top dialog hears Escape, so a dialog opened over another closes alone.
const open: symbol[] = [];

export interface ModalProps {
  /** Ids the card; the overlay and scrim are `<testId>-overlay` and `<testId>-backdrop`. */
  testId: string;
  label: string;
  /** Escape and the scrim call it. `null` for a dialog that cannot be dismissed right now. */
  onClose: (() => void) | null;
  /** Enter, when focus is not on a button or a text area. */
  onSubmit?: () => void;
  onKeyDown?: (e: ReactKeyboardEvent) => void;
  /** Full class of the card. */
  className?: string;
  children: ReactNode;
}

export function Modal({
  testId,
  label,
  onClose,
  onSubmit,
  onKeyDown,
  className = 'modal-card',
  children,
}: ModalProps): JSX.Element {
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const id = Symbol('modal');
    open.push(id);
    const card = cardRef.current;
    const before = document.activeElement;
    if (card !== null && !card.contains(document.activeElement)) card.focus();
    function onEscape(e: KeyboardEvent): void {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (open[open.length - 1] !== id || closeRef.current === null) return;
      e.preventDefault();
      closeRef.current();
    }
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('keydown', onEscape);
      open.splice(open.indexOf(id), 1);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  function onCardKey(e: ReactKeyboardEvent<HTMLDivElement>): void {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === 'Enter' && onSubmit !== undefined) {
      const t = e.target;
      if (t instanceof HTMLButtonElement || t instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      onSubmit();
    } else if (e.key === 'Tab') {
      const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = items[0];
      const last = items[items.length - 1];
      if (first === undefined || last === undefined) return;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === e.currentTarget)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  // Portalled to <body>: `.chat-main` has `contain: layout`, which would
  // otherwise make `position: fixed` stop at the chat panel's edge.
  return createPortal(
    <div className="modal-overlay" data-testid={`${testId}-overlay`}>
      <div
        className="modal-backdrop"
        data-testid={`${testId}-backdrop`}
        onClick={onClose ?? undefined}
      />
      <div
        ref={cardRef}
        className={className}
        data-testid={testId}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={onCardKey}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
