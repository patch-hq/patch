import type { PopoverControl } from '../../src/components/ui/Popover';

/** An open popover control for rendering a menu on its own; `close` is the test's. */
export const openedPopover = (close: () => void = () => undefined): PopoverControl => ({
  ref: {
    current: { measureInWindow: (cb: (...r: number[]) => void) => cb(16, 300, 40, 40) } as never,
  },
  isOpen: true,
  open: () => undefined,
  close,
});
