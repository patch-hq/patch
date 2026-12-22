import { insertDictation } from '@patch/client';
// Where dictated words land in the draft: at the caret, not the end, and the
// caret moves to just after them so the user keeps their place.

export interface DictationEdit {
  /** The draft body with the user's edit applied, live words not included. */
  text: string;
  /** Caret in draft coordinates, where the live words now follow. */
  caret: number;
}

/**
 * The user typed while live words were drawn into the box at `caret`. `shown`
 * is what the box held (draft plus live words), `next` what it holds now and
 * `nextCaret` where the caret ended. Returns the draft with the edit applied,
 * or null if the edit touched the live words themselves (the caller restores
 * the box; the words are the host's, not the user's, until they land).
 */
export function editAroundDictation(
  draft: string,
  caret: number,
  words: string,
  next: string,
  nextCaret: number,
): DictationEdit | null {
  const pos = Math.max(0, Math.min(caret, draft.length));
  const shown = insertDictation(draft, pos, words).text;
  const start = pos;
  const end = start + (shown.length - draft.length);
  const oldEnd = nextCaret - (next.length - shown.length);
  let prefix = 0;
  while (prefix < shown.length && prefix < next.length && shown[prefix] === next[prefix]) prefix++;
  const oldStart = Math.min(prefix, oldEnd);
  if (oldEnd < 0 || oldEnd > shown.length) return null;
  const replacement = next.slice(oldStart, nextCaret);
  if (oldEnd <= start) {
    return {
      text: draft.slice(0, oldStart) + replacement + draft.slice(oldEnd),
      caret: nextCaret,
    };
  }
  if (oldStart >= end) {
    const width = end - start;
    return {
      text: draft.slice(0, oldStart - width) + replacement + draft.slice(oldEnd - width),
      caret: nextCaret - width,
    };
  }
  return null;
}
