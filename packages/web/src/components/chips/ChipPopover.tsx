import { useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';

/**
 * A panel hung under the chat bar at its chip. The chips row scrolls, so the panel is the bar's
 * child rather than the chip's, and leans left only as far as keeps it inside the bar.
 */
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
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(0);
  useDismissOnClickOff(true, [ref, { current: anchor }], onClose);
  useLayoutEffect(() => {
    const bar = ref.current?.offsetParent;
    if (!ref.current || !bar) return;
    const room = bar.clientWidth - ref.current.offsetWidth;
    setLeft(
      Math.max(
        0,
        Math.min(anchor.getBoundingClientRect().left - bar.getBoundingClientRect().left, room),
      ),
    );
  }, [anchor]);
  return (
    <div
      ref={ref}
      className="chip-popover"
      role="dialog"
      aria-label={label}
      data-testid={testId}
      style={{ left }}
    >
      {children}
    </div>
  );
}
