/** The token being typed at the caret: a sigil (`/`, `#`, `@`) that begins a word, and what follows it. */
export interface ActiveToken {
  /** Index of the sigil. */
  start: number;
  /** Everything typed after it so far (may be empty). */
  query: string;
}

/** The `sigil` token the caret is at the end of, or `null` where there is none or whitespace has closed it. */
export function activeToken(
  text: string,
  cursor: number,
  sigil: '/' | '#' | '@',
): ActiveToken | null {
  const m = new RegExp(`(?:^|\\s)${sigil}(\\S*)$`).exec(text.slice(0, cursor));
  if (!m) return null;
  const query = m[1]!;
  return { start: cursor - query.length - 1, query };
}
