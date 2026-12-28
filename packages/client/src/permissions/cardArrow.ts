// Which way the arrow on a sensitive action's card points, in every app. The card's values scroll in a box, and a long
// quote scrolls inside that. One arrow shows at a time, until everything has been read.

/** The arrow's height, and so the least of a quote that must show for the arrow to sit beside it. */
export const CARD_ARROW_SIZE = 32;

export interface CardBox {
  /** How far it is scrolled. */
  top: number;
  height: number;
  /** There is more below. */
  more: boolean;
}

export interface CardQuote {
  /** Where it starts and ends, down the box's content. */
  start: number;
  end: number;
  /** There is more of it below. */
  more: boolean;
}

export type CardArrow =
  /** Down this quote, whose end is on screen. */
  | { at: 'quote'; index: number }
  /** On down the box. */
  | { at: 'down' }
  /** The box's end is reached: back up to the nearest quote left unread, which shows at `to`. */
  | { at: 'up'; index: number; to: number };

export function cardArrow(
  box: CardBox,
  /** By their place among the card's details. */
  quotes: ReadonlyMap<number, CardQuote>,
): CardArrow | null {
  const unread = [...quotes].filter(([, q]) => q.more).sort(([a], [b]) => a - b);
  const reading = unread.find(
    ([, q]) => q.end - CARD_ARROW_SIZE >= box.top && q.end <= box.top + box.height + 1,
  );
  if (reading) return { at: 'quote', index: reading[0] };
  if (box.more) return { at: 'down' };
  const passed = unread
    .map(([index, q]) => ({ index, to: Math.max(q.start, q.end - box.height) }))
    .filter(({ to }) => to < box.top)
    .at(-1);
  return passed ? { at: 'up', ...passed } : null;
}
