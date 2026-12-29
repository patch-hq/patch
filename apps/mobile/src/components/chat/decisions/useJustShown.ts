import React from 'react';

/** How long after a card appears a press on it is taken for the tail of the tap that brought it. */
const SETTLE_MS = 400;

/**
 * Whether a press may answer yet. A card appears where the finger that opened it, or answered the one before, still
 * is, and a double tap lands on whatever is there by then. A card that has just appeared ignores presses until the
 * second tap is over.
 */
export function useJustShown(cardId: string): () => boolean {
  const since = React.useRef(0);
  React.useLayoutEffect(() => {
    since.current = Date.now();
  }, [cardId]);
  return () => Date.now() - since.current >= SETTLE_MS;
}
