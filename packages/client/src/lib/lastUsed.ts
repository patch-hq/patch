/** What stays alive out of sight: `showing`, then what was used just before it, latest first, `most` in all. */
export const lastUsed = (showing: string[], used: string[], most: number): string[] =>
  [...new Set([...showing, ...used])].slice(0, most);
