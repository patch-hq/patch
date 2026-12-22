import { useMemo, type JSX, type ReactNode } from 'react';
import { Popover } from '../Popover.js';

/** A panel hung under a chip in the chat bar, closing on a press outside it and the chip. */
export function ChipPopover({
  anchor,
  label,
  testId,
  onClose,
  children,
}: {
  anchor: HTMLElement;
  label: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}): JSX.Element {
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
  return (
    <Popover
      anchorRef={anchorRef}
      onClose={onClose}
      role="dialog"
      label={label}
      testId={testId}
      className="chip-popover"
      maxHeight={Math.round(window.innerHeight * 0.6)}
    >
      {children}
    </Popover>
  );
}
