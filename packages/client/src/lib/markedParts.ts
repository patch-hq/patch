/** `text` around the first place `query` stands in it, whatever its case; no match is all `before`. */
export function markedParts(
  text: string,
  query: string,
): { before: string; match: string; after: string } {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return { before: text, match: '', after: '' };
  const end = at + query.length;
  return { before: text.slice(0, at), match: text.slice(at, end), after: text.slice(end) };
}
