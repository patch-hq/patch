// Click-off dismissal for anchored, non-modal pop-ups (spec/14 § Dismissing
// pop-ups (click-off)).
//
// Why this exists (the user, `patch/todo.md` — "clicking off doesnt close the
// dropdowns"): the folder picker, the model picker and the composer's skill
// autocomplete could only be closed by re-clicking their trigger, picking a
// row, or pressing Esc. Clicking anywhere else — the empty chat body, the
// header — left the list hanging over the page, which reads as a stuck UI.
//
// The rule: a pointer-down OUTSIDE every registered region closes the pop-up; a
// pointer-down INSIDE any of them is left alone, so scrolling the browse tree,
// typing in the ad-hoc path field, or clicking the trigger (which owns its own
// toggle) all behave as before. Dismissal changes nothing else — nothing is
// selected and no text is cleared, exactly as Esc behaves.

import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Open pop-ups, oldest first: only the newest takes an Escape from elsewhere. */
const openPopups: symbol[] = [];

/**
 * Call `onDismiss` when a pointer-down lands outside ALL of `regions` while
 * `open` is true.
 *
 * `pointerdown` (not `click`) so the pop-up closes on press, matching how every
 * native menu behaves and beating any re-render the click target triggers.
 * Registered in the CAPTURE phase so a region that stops propagation for its
 * own reasons can't silently disable dismissal.
 *
 * The listeners attach in a layout effect, before the pop-up is painted: one that
 * can be seen can be dismissed.
 *
 * A region ref that is currently `null` is skipped — an unmounted region cannot
 * contain the event, so it simply doesn't protect anything.
 *
 * Escape pressed outside every region (focus left the pop-up, e.g. to the
 * composer, where Escape stops the turn) goes to the newest pop-up alone. Inside
 * a region it bubbles as usual, so a field's own Escape handling comes first.
 */
export function useDismissOnClickOff(
  open: boolean,
  regions: ReadonlyArray<RefObject<HTMLElement | null>>,
  onDismiss: () => void,
): void {
  // Callers pass a fresh array literal and inline callback every render; keep
  // the listener subscribed to `open` alone by reading both through a ref.
  const latest = useRef({ regions, onDismiss });
  latest.current = { regions, onDismiss };
  useCloseOnEscape(open, onDismiss);

  useLayoutEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent): void {
      // An event that reaches a listener on `document` was dispatched at a node
      // inside this document, so `target` is always a Node here — no defensive
      // branch to leave untested.
      const node = e.target as Node;
      const { regions: current, onDismiss: dismiss } = latest.current;
      if (current.some((r) => r.current?.contains(node) === true)) return;
      dismiss();
    }
    const self = Symbol('popup');
    openPopups.push(self);
    function onEscapeElsewhere(e: KeyboardEvent): void {
      if (e.key !== 'Escape' || openPopups[openPopups.length - 1] !== self) return;
      const node = e.target;
      // Dispatched on the window itself: nothing else can claim it, and the listener below hears it.
      if (!(node instanceof Node)) return;
      const { regions: current, onDismiss: dismiss } = latest.current;
      if (current.some((r) => r.current?.contains(node) === true)) return;
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    }
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onEscapeElsewhere, true);
    return () => {
      openPopups.splice(openPopups.indexOf(self), 1);
      window.removeEventListener('keydown', onEscapeElsewhere, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);
}

/** Call `onClose` when Escape is pressed anywhere in the window while `open`. For panels that stay open on a click elsewhere. */
export function useCloseOnEscape(open: boolean, onClose: () => void): void {
  const latest = useRef(onClose);
  latest.current = onClose;
  useLayoutEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent): void {
      if (e.key === 'Escape') latest.current();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);
}
