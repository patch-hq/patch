// What the calling chat is told when its ring ends without being answered (spec/09 § `patch_call`):
// declined, or rung out. An answered call tells it nothing extra, since the call is in the chat.

import type { CallRecord } from '@patch/wire';

/** The `[call]` turn for a ring that ended unanswered, or null when there is nothing to tell. */
export function ringOutcomeTurn(prev: CallRecord | undefined, next: CallRecord): string | null {
  if (prev?.state !== 'ringing' || next.state !== 'ended') return null;
  const said =
    next.endReason === 'declined'
      ? 'The user declined your call.'
      : next.endReason === 'unanswered'
        ? 'Nobody answered your call.'
        : null;
  if (said === null) return null;
  const reason = prev.message?.trim();
  return reason ? `[call] ${said} You rang to say: ${reason}` : `[call] ${said}`;
}
