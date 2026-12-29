// A card's long text is drawn a part at a time, so a huge one cannot stall the app. What is not drawn yet is
// always counted beside it.

import { useState } from 'react';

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

export interface ShownText {
  text: string;
  /** What the button that draws the next part says; null once all of it is drawn. */
  more: string | null;
  showMore: () => void;
}

export function useShownText(text: string, isDiff: boolean): ShownText {
  const [end, setEnd] = useState(() => partEnd(text, 0, isDiff));
  const left = text.length - end;
  return {
    text: text.slice(0, end),
    more: left > 0 ? `Show more (${left.toLocaleString('en-GB')} characters left)` : null,
    showMore: () => setEnd((at) => partEnd(text, at, isDiff)),
  };
}
