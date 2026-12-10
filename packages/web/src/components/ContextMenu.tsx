// ContextMenu — the app's right-click menu (spec/14 § Row context menu).
//
// Portalled to `document.body` and positioned in viewport coordinates. The
// containers a menu is opened over are scrolling or `overflow: hidden` boxes
// (`.sb-scroll`, the header crumb), and a pop-up rendered in place inside one
// of those opens clipped AND painted over — present in the DOM, unclickable in
// a real browser.
//
// Note a React portal still bubbles its events through the REACT tree, not the
// DOM tree: an item rendered here is a descendant of the row that owns the
// menu, so its click would reach that row's own handler (navigating into the
// chat) unless it is stopped. Every item handler below stops it.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import { useDismissOnClickOff } from '../lib/dismissOnClickOff.js';

/** One row of the menu. `run` is called on click or ⏎; the menu closes first. */
export interface ContextMenuItem {
  id: string;
  label: string;
  icon: ReactNode;
  /** Destructive actions are drawn in the danger colour, as in the header menu. */
  danger?: boolean;
  run: () => void;
  /**
   * Sub-choices. Clicking the item expands them in place, indented, and keeps
   * the menu open; `run` is ignored. Each sub-item runs and closes as usual.
   */
  submenu?: ContextMenuItem[];
  /** Heading drawn above this item when it differs from the item before it. */
  section?: string;
  /** A sub-item that is the current choice: drawn semibold with a tick. */
  current?: boolean;
  /** A hairline drawn above this sub-item. */
  separatorBefore?: boolean;
}

/** Where the menu was asked for, in viewport coordinates. */
export interface ContextMenuAnchor {
  x: number;
  y: number;
  /** The element the menu was opened on; only scrolling IT away closes the menu. */
  source?: Element;
  /** Open with the menu's bottom edge at `y` instead of its top, so it grows upward. */
  above?: boolean;
}

/** Clear space kept between the menu and the window edges. */
const EDGE = 6;

/**
 * Open/close state for one context menu.
 *
 * `openAt` is a `contextmenu` handler: it takes the browser's own menu off the
 * table and puts ours at the pointer instead. Leaving both up is the failure
 * mode of every hand-rolled context menu, so the `preventDefault` is the
 * point of the handler rather than an incidental detail.
 */
export function useContextMenu(): {
  anchor: ContextMenuAnchor | null;
  openAt: (e: ReactMouseEvent) => void;
  /** Opens the menu above `target`, left-aligned, so it never covers it. */
  openAbove: (source: Element, target?: Element) => void;
  close: () => void;
} {
  const [anchor, setAnchor] = useState<ContextMenuAnchor | null>(null);

  const openAt = useCallback((e: ReactMouseEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    // Shift+F10 / the keyboard's own menu key dispatch `contextmenu` with no
    // pointer behind it, at (0, 0). Anchor those to the focused element
    // instead, or the menu opens in the window's top-left corner nowhere near
    // the row it belongs to.
    if (e.clientX === 0 && e.clientY === 0) {
      const box = e.currentTarget.getBoundingClientRect();
      setAnchor({ x: box.left, y: box.bottom, source: e.currentTarget });
      return;
    }
    setAnchor({ x: e.clientX, y: e.clientY, source: e.currentTarget });
  }, []);

  const openAbove = useCallback((source: Element, target: Element = source): void => {
    const box = target.getBoundingClientRect();
    setAnchor({ x: box.left, y: box.top, source, above: true });
  }, []);

  const close = useCallback((): void => setAnchor(null), []);

  return { anchor, openAt, openAbove, close };
}

export function ContextMenu({
  anchor,
  items,
  onClose,
  label,
  testId,
  searchPlaceholder,
}: {
  anchor: ContextMenuAnchor | null;
  items: ContextMenuItem[];
  onClose: () => void;
  /** Names the menu for assistive tech, e.g. `Chat actions`. */
  label: string;
  testId: string;
  /** Adds a search box that filters the items by label and takes focus on open. */
  searchPlaceholder?: string;
}): JSX.Element | null {
  const menuRef = useRef<HTMLDivElement | null>(null);
  // null until the menu has been measured; the raw anchor is used for that
  // first (pre-paint) render.
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // What had focus when the menu opened, so Esc / dismissal hands it back.
  const returnFocusTo = useRef<HTMLElement | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const searchable = searchPlaceholder !== undefined;
  const needle = query.trim().toLowerCase();
  const shown = needle === '' ? items : items.filter((i) => i.label.toLowerCase().includes(needle));

  useDismissOnClickOff(anchor !== null, [menuRef], onClose);

  // Keep the whole menu inside the window: slide left of the pointer at the
  // right edge, flip above it at the bottom. Measured in a LAYOUT effect, so
  // the corrected position is in place before the browser paints and the menu
  // is never seen at the uncorrected one.
  useLayoutEffect(() => {
    if (anchor === null) return;
    const el = menuRef.current;
    if (el === null) return;
    const { width, height } = el.getBoundingClientRect();
    const maxLeft = window.innerWidth - width - EDGE;
    const maxTop = window.innerHeight - height - EDGE;
    setPos({
      left: Math.max(EDGE, Math.min(anchor.x, maxLeft)),
      top:
        anchor.above === true || anchor.y > maxTop
          ? Math.max(EDGE, Math.min(anchor.y - height, maxTop))
          : anchor.y,
    });
  }, [anchor, shown.length, expanded]);

  useEffect(() => {
    if (anchor === null) {
      setExpanded(null);
      setQuery('');
    }
  }, [anchor]);

  // Focus moves into the menu on open (the ARIA menu pattern) so it is usable
  // from the keyboard alone — the menu key opens it, ↑/↓ walk it, ⏎ runs.
  useEffect(() => {
    if (anchor === null) return;
    const active = document.activeElement;
    returnFocusTo.current = active instanceof HTMLElement ? active : null;
    // `preventScroll`: the menu is `position: fixed` at the pointer, so there is
    // nothing to scroll INTO view — and letting the browser try fires a
    // document `scroll` that this same component reads as "the user scrolled
    // away" and closes on, so the menu shut itself the instant it opened.
    menuRef.current
      ?.querySelector<HTMLElement>(searchable ? 'input' : '[role="menuitem"]')
      ?.focus({ preventScroll: true });
  }, [anchor]);

  useEffect(() => {
    if (anchor === null) return;

    function itemsInMenu(): HTMLButtonElement[] {
      const el = menuRef.current;
      if (el === null) return [];
      return Array.from(el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    }

    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      const inSearch = e.target instanceof HTMLInputElement;
      if (inSearch && e.key === 'Enter') {
        e.preventDefault();
        itemsInMenu()[0]?.click();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
        return;
      }
      // Home/End belong to the search box's caret.
      if (inSearch && (e.key === 'Home' || e.key === 'End')) return;
      const options = itemsInMenu();
      if (options.length === 0) return;
      e.preventDefault();
      const at = options.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? options.length - 1
            : e.key === 'ArrowDown'
              ? (at + 1) % options.length
              : at <= 0
                ? options.length - 1
                : at - 1;
      options[next]!.focus();
    }

    // The menu is anchored to a POINT, not to the row: scrolling the list under
    // it would leave it hanging over a different chat, still holding the first
    // one's actions. Capture, because the sidebar list scrolls in its own box
    // and that scroll event never reaches `window` by bubbling.
    // Only a scroll that moves the opener counts: another pane scrolling (a
    // reply streaming in and auto-scrolling its transcript) leaves the opener
    // where it was, and closing then would yank the menu from under the user.
    const source = anchor.source;
    function onViewportChange(e: Event): void {
      const scrolled = e.target;
      if (
        source !== undefined &&
        scrolled instanceof Node &&
        scrolled !== document &&
        !scrolled.contains(source)
      ) {
        return;
      }
      onClose();
    }

    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [anchor, onClose]);

  // Hand focus back to whatever opened the menu once it closes. Guarded on the
  // node still being in the document: an action that removes its own row (the
  // archive, the delete) leaves a detached element behind.
  useEffect(() => {
    if (anchor !== null) return;
    const back = returnFocusTo.current;
    returnFocusTo.current = null;
    if (back !== null && document.contains(back)) back.focus({ preventScroll: true });
  }, [anchor]);

  if (anchor === null) return null;

  return createPortal(
    <div
      className={`context-menu${searchable ? ' context-menu-searchable' : ''}`}
      data-testid={testId}
      role="menu"
      aria-label={label}
      ref={menuRef}
      tabIndex={-1}
      style={{ left: pos?.left ?? anchor.x, top: pos?.top ?? anchor.y }}
      // A second right-click inside the menu is not a request for a menu on
      // the menu, and it must not let the browser's own one through either.
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {searchable ? (
        <input
          type="search"
          className="context-menu-search"
          data-testid={`${testId}-search`}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      ) : null}
      {shown.flatMap((item, at) => {
        const open = item.submenu !== undefined && expanded === item.id;
        const rows: Array<{ item: ContextMenuItem; sub: boolean; prev?: ContextMenuItem }> = [
          { item, sub: false },
        ];
        if (open) {
          const kids = item.submenu!;
          kids.forEach((child, i) => rows.push({ item: child, sub: true, prev: kids[i - 1] }));
        }
        const heading =
          item.section !== undefined && item.section !== shown[at - 1]?.section ? (
            <div
              key={`section/${item.section}`}
              className="context-menu-section"
              data-testid={`${testId}-section-${item.section}`}
              role="presentation"
            >
              {item.section}
            </div>
          ) : null;
        const buttons = rows.flatMap(({ item: it, sub, prev }) => [
          ...(sub && it.section !== undefined && it.section !== prev?.section
            ? [
                <div
                  key={`${item.id}/section/${it.section}`}
                  className="context-menu-section"
                  data-testid={`${testId}-section-${it.section}`}
                  role="presentation"
                >
                  {it.section}
                </div>,
              ]
            : []),
          ...(sub && it.separatorBefore === true
            ? [
                <div
                  key={`${item.id}/sep/${it.id}`}
                  className="context-menu-sep"
                  role="separator"
                />,
              ]
            : []),
          <button
            key={sub ? `${item.id}/${it.id}` : it.id}
            type="button"
            role="menuitem"
            className={`context-menu-item${it.danger === true ? ' danger' : ''}${sub ? ' sub' : ''}${it.current === true ? ' is-current' : ''}`}
            data-testid={`${testId}-${it.id}`}
            aria-expanded={!sub && item.submenu !== undefined ? open : undefined}
            // Hover moves focus, so focus is the one highlight: opening the menu
            // focuses the first row, and without this a hovered row lit up as
            // well, leaving two rows highlighted at once.
            onMouseMove={(e) => {
              if (document.activeElement !== e.currentTarget) {
                e.currentTarget.focus({ preventScroll: true });
              }
            }}
            // Focus is the highlight, so it must leave with the pointer: otherwise
            // the last row hovered stays lit after the mouse has gone.
            onMouseLeave={(e) => {
              if (document.activeElement === e.currentTarget) {
                menuRef.current?.focus({ preventScroll: true });
              }
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!sub && item.submenu !== undefined) {
                setExpanded(open ? null : item.id);
                return;
              }
              onClose();
              it.run();
            }}
          >
            {it.icon}
            {it.label}
            {!sub && item.submenu !== undefined ? (
              <span className="context-menu-chevron" aria-hidden>
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            ) : null}
            {it.current === true ? <Check size={14} className="menu-tick" aria-hidden /> : null}
          </button>,
        ]);
        return heading ? [heading, ...buttons] : buttons;
      })}
    </div>,
    document.body,
  );
}
