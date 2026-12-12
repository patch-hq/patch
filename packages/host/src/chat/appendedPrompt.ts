// What a turn appends to the agent's system prompt, as the pieces it is made of. The string the
// provider is sent is the join of these same pieces, so a record of what was sent cannot differ
// from it.

/** One piece of the appended prompt: the catalogue entry it came from, and its text as sent. */
export interface AppendedPiece {
  id: string;
  text: string;
}

/** The text the provider is sent: the pieces, a blank line between. */
export const joinAppended = (pieces: readonly AppendedPiece[]): string =>
  pieces.map((p) => p.text).join('\n\n');
