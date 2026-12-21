// A trigger button that opens a floating panel beside it. Owns the open state,
// the ARIA wiring and the click-off / Escape dismissal; the caller supplies the
// trigger's face and the panel's rows.

import { type JSX, type ReactNode } from 'react';
import { useAnchoredMenu } from '../lib/useAnchoredMenu.js';

export function MenuButton({
  testId,
  className,
  triggerClassName,
  triggerTestId,
  ariaLabel,
  popup,
  popupClassName,
  popupTestId,
  popupLabel,
  trigger,
  children,
}: {
  /** Ids the wrapper; omit when only the trigger and panel are looked up. */
  testId?: string;
  className?: string;
  triggerClassName: string;
  triggerTestId: string;
  ariaLabel?: string;
  /** What the panel is: a menu or listbox of rows, or a dialog of free content. */
  popup: 'menu' | 'listbox' | 'dialog';
  popupClassName: string;
  popupTestId?: string;
  popupLabel?: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
}): JSX.Element {
  const { open, toggle, close, triggerRef, menuRef } = useAnchoredMenu();
  return (
    <div className={className} data-testid={testId}>
      <button
        type="button"
        ref={triggerRef}
        className={triggerClassName}
        data-testid={triggerTestId}
        aria-label={ariaLabel}
        aria-haspopup={popup}
        aria-expanded={open}
        onClick={toggle}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={menuRef}
          className={popupClassName}
          data-testid={popupTestId}
          role={popup === 'dialog' ? undefined : popup}
          aria-label={popupLabel}
        >
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}
