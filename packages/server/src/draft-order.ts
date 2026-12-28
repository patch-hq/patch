// The order of edits to a draft. The server is its one owner: the newest EDIT wins, not the last write to arrive.
//
// A write says when the person made the edit (`at`, the device's clock) and what that clock read as the frame left
// (`sentAt`); the difference to this server's clock at arrival places the edit on the server's own, whatever the
// device's clock says (the way a meeting control is placed on a host). A write with neither is an older client's, and
// is taken as made when it arrives.

/** When the edit was made, on this server's clock; never later than `now`. */
export function editTime(now: number, at?: number, sentAt?: number): number {
  if (at === undefined || sentAt === undefined) return now;
  return Math.min(now, at + (now - sentAt));
}

/** A removal is kept this long, so an edit older than it that arrives late cannot bring the draft back. */
export const REMOVAL_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** What a write came to: held, or refused for a newer edit already held (its text, or null if that edit removed the draft). */
export type DraftVerdict =
  | { applied: true; updatedAt: number }
  | { applied: false; text: string | null; updatedAt: number };
