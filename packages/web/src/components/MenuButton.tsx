// A trigger button that opens a floating panel beside it. Owns the open state
// and the ARIA wiring; the panel is a `Popover`, which owns placement and the
// click-off / Escape dismissal. The caller supplies the trigger's face and the
// panel's rows.

import {
  useCallback,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type JSX,
  type ReactNode,
} from 'react';
import { Popover } from './Popover.js';

export type TriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  'data-testid': string;
  [data: `data-${string}`]: string | undefined;
};

export function MenuButton({
  testId,
  className,
  triggerProps,
  onOpen,
  popup,
  popupClassName = '',
  popupTestId,
  popupLabel,
  align,
  matchWidth,
  maxHeight,
  trigger,
  children,
}: {
  /** Ids the wrapper; omit when only the trigger and panel are looked up. */
  testId?: string;
  className?: string;
  triggerProps: TriggerProps;
  /** Called each time the panel opens. */
  onOpen?: () => void;
  /** What the panel is: a menu or listbox of rows, or a dialog of free content. */
  popup: 'menu' | 'listbox' | 'dialog';
  popupClassName?: string;
  popupTestId?: string;
  popupLabel?: string;
  /** Which edge of the trigger the panel lines up with. */
  align?: 'start' | 'end';
  matchWidth?: boolean;
  maxHeight?: number;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className={className} data-testid={testId} ref={anchorRef}>
      <button
        type="button"
        {...triggerProps}
        aria-haspopup={popup}
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {trigger}
      </button>
      {open ? (
        <Popover
          anchorRef={anchorRef}
          onClose={close}
          role={popup}
          label={popupLabel}
          testId={popupTestId}
          align={align}
          matchWidth={matchWidth}
          maxHeight={maxHeight}
          className={popupClassName}
        >
          {children(close)}
        </Popover>
      ) : null}
    </div>
  );
}
