// Where dictated words land in the draft: at the caret, not the end, and the
// caret moves to just after them so the user keeps their place.

export interface DictationInsert {
  text: string;
  /** Caret position after the inserted words. */
  caret: number;
}

/** Insert `words` into `draft` at `caret` (clamped), spacing them from neighbours. */
export function insertDictation(draft: string, caret: number, words: string): DictationInsert {
  const pos = Math.max(0, Math.min(caret, draft.length));
  const before = draft.slice(0, pos);
  const after = draft.slice(pos);
  if (words === '') return { text: draft, caret: pos };
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trail = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  const head = `${before}${lead}${words}`;
  return { text: `${head}${trail}${after}`, caret: head.length };
}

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
