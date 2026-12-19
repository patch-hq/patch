// What the search index holds of a message: its whitespace collapsed, so a phrase matches across a line break,
// and no more than the first MAX_INDEXED_CHARS characters.

/** Longest message text the search index keeps; the rest of a longer message is not searchable. */
export const MAX_INDEXED_CHARS = 20_000;

export function indexedText(content: string): string {
  return content.replace(/\s+/g, ' ').trim().slice(0, MAX_INDEXED_CHARS);
}
