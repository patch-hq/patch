// Q2 — "what should be sent?" The provider's saved session holds a turn when the provider took its message
// and the chat still has a session that can be resumed. Then the turn is carried on with one Continue;
// otherwise the original is sent. There is no third answer.

import { modelHasCapability } from '@patch/wire';
import type { Ledger, LedgerEntry } from '../../session/ledger.js';

export function sessionHolds(
  entry: LedgerEntry,
  chat: { model: string | undefined; sessionId: string | undefined },
): boolean {
  return (
    entry.took === true && chat.sessionId !== undefined && modelHasCapability(chat.model, 'resume')
  );
}

/** Settle what each waiting entry will be sent as: the taken ones become one Continue, the rest go as they were. */
export function chooseWhatToSend(
  ledger: Ledger,
  chat: { model: string | undefined; sessionId: string | undefined },
): void {
  const taken = ledger.in('accepted').filter((e) => e.took === true);
  if (taken.length === 0) return;
  if (taken.every((e) => sessionHolds(e, chat))) ledger.continueTaken(taken);
  else ledger.forgetTook(taken);
}
