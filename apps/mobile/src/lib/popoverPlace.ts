// Where a popover card sits in the window and how tall it may grow, so a long list scrolls
// instead of running off the screen. Pure; `usePopoverPlace` feeds it the window and insets.
import React from 'react';
import { useWindowDimensions, type ViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAndroidKeyboardHeight } from './keyboardInset';
import { space } from './theme';

export interface Anchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Win {
  width: number;
  height: number;
  top: number;
  bottom: number;
}

export interface PopoverPlace {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  minWidth?: number;
  maxWidth: number;
  maxHeight: number;
}

const GAP = space.sm;
const MIN_WIDTH = 200;
const MIN_HEIGHT = 120;
const TOP_BAR = 52;
const COMPOSER = space.xxxl + space.md;

/** Dropping from the header (`top`) or rising over the composer (`bottom`), at the right edge or the full width. */
export function placeAtEdge(
  win: Win,
  edge: 'top' | 'bottom',
  span: 'right' | 'full',
): PopoverPlace {
  const offset = edge === 'top' ? win.top + TOP_BAR : win.bottom + COMPOSER;
  const far = edge === 'top' ? win.bottom : win.top;
  return {
    [edge]: offset,
    ...(span === 'full' ? { left: space.md } : {}),
    right: space.md,
    minWidth: span === 'full' ? 0 : MIN_WIDTH,
    maxWidth: win.width - 2 * space.md,
    maxHeight: win.height - offset - far - space.md,
  };
}

/**
 * Under a control, aligned to its left or right edge (`auto`: the edge on the side of the window
 * the control is in, so the card grows toward the middle); above it when there is more room there.
 */
export function placeBeside(
  win: Win,
  a: Anchor,
  alignment: 'left' | 'right' | 'auto',
  wanted: number,
): PopoverPlace {
  const align =
    alignment === 'auto' ? (a.x + a.width / 2 < win.width / 2 ? 'left' : 'right') : alignment;
  const roomBelow = win.height - win.bottom - (a.y + a.height) - GAP - space.md;
  const roomAbove = a.y - win.top - GAP - space.md;
  const below = roomBelow >= Math.min(wanted, roomAbove);
  const edge =
    align === 'right' ? Math.max(space.md, win.width - a.x - a.width) : Math.max(a.x, space.md);
  const side = align === 'right' ? { right: edge } : { left: edge };
  return {
    ...(below ? { top: a.y + a.height + GAP } : { bottom: win.height - a.y + GAP }),
    ...side,
    minWidth: Math.max(a.width, MIN_WIDTH),
    maxWidth: win.width - edge - space.md,
    maxHeight: Math.max(MIN_HEIGHT, Math.min(wanted, below ? roomBelow : roomAbove)),
  };
}

export function usePopoverPlace(): {
  atEdge: (edge: 'top' | 'bottom', span?: 'right' | 'full') => PopoverPlace;
  beside: (a: Anchor, align?: 'left' | 'right' | 'auto', wanted?: number) => PopoverPlace;
} {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  // A popover's Modal window is never resized for the keyboard, so the keyboard is part of the bottom it must clear.
  const keyboard = useAndroidKeyboardHeight();
  const win = { width, height, top: insets.top, bottom: insets.bottom + keyboard };
  return {
    atEdge: (edge, span = 'right') => placeAtEdge(win, edge, span),
    beside: (a, align = 'auto', wanted = Infinity) => placeBeside(win, a, align, wanted),
  };
}

/**
 * A popover's anchor: the control it opens from, measured when it is pressed. `open` measures and
 * shows; `anchor` is null while closed, so it is also the open state.
 */
export function useAnchor(): {
  ref: React.RefObject<ViewInstance | null>;
  anchor: Anchor | null;
  open: () => void;
  close: () => void;
} {
  const ref = React.useRef<ViewInstance>(null);
  const [anchor, setAnchor] = React.useState<Anchor | null>(null);
  return {
    ref,
    anchor,
    open: () =>
      ref.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height })),
    close: () => setAnchor(null),
  };
}
