// An approval waits until its card has been read to the end. A long text on it is drawn a part at a time, so a huge
// one cannot stall the app, and what is not drawn yet is counted beside it.

import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useState,
  type Context,
} from 'react';

const PART_CHARS = 20_000;
/** Of a diff, whose every line is an element of its own. */
const PART_LINES = 500;

/** Where the part of `text` that starts at `from` ends. */
export function partEnd(text: string, from: number, isDiff: boolean): number {
  let end = Math.min(text.length, from + PART_CHARS);
  let at = from;
  for (let lines = 0; isDiff && lines < PART_LINES; lines++) {
    const next = text.indexOf('\n', at);
    if (next === -1 || next >= end) break;
    at = next + 1;
    if (lines === PART_LINES - 1) end = at;
  }
  const last = text.charCodeAt(end - 1);
  // A pair is one character.
  return end < text.length && last >= 0xd800 && last <= 0xdbff ? end + 1 : end;
}

type OnText = (text: string, left: boolean) => void;
/** Given round a card's values: where each part of it says whether some of it has not been on screen. */
export const CardTexts: Context<OnText> = createContext<OnText>(() => undefined);

/** Whether all of a card's values have been on screen. `onText` goes round them, in `CardTexts`. */
export function useAllShown(): { allShown: boolean; onText: OnText } {
  // Null until the values have been drawn: what of them is unread is only known then.
  const [unfinished, setUnfinished] = useState<readonly string[] | null>(null);
  const onText = useCallback<OnText>(
    (text, left) =>
      setUnfinished((was) => {
        const held = was ?? [];
        if (held.includes(text) === left) return held;
        return left ? [...held, text] : held.filter((t) => t !== text);
      }),
    [],
  );
  useLayoutEffect(() => setUnfinished((held) => held ?? []), []);
  return { allShown: unfinished?.length === 0, onText };
}

/** Holds the approval of the card this is on while `unread`. */
export function useHeldApproval(unread: boolean): void {
  const id = useId();
  const onText = useContext(CardTexts);
  useLayoutEffect(() => {
    onText(id, unread);
    return () => onText(id, false);
  }, [onText, id, unread]);
}

export interface ShownText {
  text: string;
  /** What the button that draws the next part says; null once all of it is drawn. */
  more: string | null;
  showMore: () => void;
}

export function useShownText(text: string, isDiff: boolean): ShownText {
  const [end, setEnd] = useState(() => partEnd(text, 0, isDiff));
  const left = text.length - end;
  const unfinished = left > 0;
  useHeldApproval(unfinished);
  return {
    text: text.slice(0, end),
    more: unfinished ? `Show more (${left.toLocaleString('en-GB')} characters left)` : null,
    showMore: () => setEnd((at) => partEnd(text, at, isDiff)),
  };
}
