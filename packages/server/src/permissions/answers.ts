// A person's answer to a sensitive card: recorded here when it arrives on their app's own connection, and
// only then passed to the host. The host's word that a card was approved counts for nothing.

import type { Logger } from 'pino';
import {
  SENSITIVE_ACTIONS_PROTOCOL,
  type ChatPermissionResponseEvent,
  type CheckedDecision,
} from '@patch/wire';
import type { SurfaceCaller } from '../caller/caller.js';
import type { CheckGate } from '../check/gate.js';
import type { Subject } from '../check/subject.js';
import { CHECK_WORDS } from '../check/words.js';
import type { Allowances } from './allowances.js';
import type { Approval, Approvals } from './approvals.js';
import { mayApprove } from './permit.js';

/** `pass`: hand it to the host as any answer. Otherwise nothing was recorded, and the words are for whoever answered. */
export type Answered = 'pass' | { refused: string };

/** `viaNotification`: the answer is a notification's button, which cannot show the device's check. */
export type SensitiveAnswers = (
  answer: ChatPermissionResponseEvent,
  from: { surfaceId: string; protocol: number; unproved?: boolean },
  viaNotification?: boolean,
) => Answered | Promise<Answered>;

/** What a person's check is of, when they approve this waiting card. */
export const answerSubject = (
  approval: Pick<Approval, 'id' | 'digest' | 'card'>,
  decision: CheckedDecision,
): Subject => ({
  for: 'answer',
  value: { approvalId: approval.id, digest: approval.digest, card: approval.card, decision },
});

export function sensitiveAnswers(deps: {
  approvals: Approvals;
  allowances: Allowances;
  personsApp: (surfaceId: string) => SurfaceCaller | undefined;
  gate: Pick<CheckGate, 'required' | 'verify'>;
  log: Pick<Logger, 'info'>;
}): SensitiveAnswers {
  const { approvals, allowances, personsApp, gate, log } = deps;

  /** An app from before the card named an area meant this once by "allow for this session". */
  const always = (decision: string | undefined, protocol: number): boolean =>
    decision === 'approve_with_session_allow' && protocol >= SENSITIVE_ACTIONS_PROTOCOL;

  return ({ requestId, approve: approvedWord, decision, check }, from, viaNotification) => {
    if (!approvals.has(requestId)) return 'pass';
    const app = from.unproved ? undefined : personsApp(from.surfaceId);
    if (!app) return { refused: 'Answer this in the Patch app, on the web or on a phone.' };
    const open = approvals.waiting(requestId);
    // Answered already, or its hour is over: the host is told, and asks the server what the answer was.
    if (!open) return 'pass';
    const said = decision ?? (approvedWord ? 'approve' : 'deny');
    const logged = (): void =>
      log.info(
        {
          approvalId: requestId,
          actions: open.uses.map((u) => u.action),
          chatId: open.chatId,
          surfaceId: app.surfaceId,
          decision: said,
        },
        'a sensitive action was answered',
      );
    if (said === 'deny') {
      approvals.answer(requestId, 'denied');
      logged();
      return 'pass';
    }
    if (said === 'approve_with_edits') {
      return { refused: 'This can be approved or denied, not changed.' };
    }
    if (!mayApprove(app, open)) {
      return { refused: 'This device cannot approve that. Answer it on another one.' };
    }
    const forever = always(said, from.protocol);
    if (forever && !open.card.canAlways) return { refused: 'This has to be approved each time.' };
    const approve = (): Answered => {
      if (forever) allowances.allow(open.cardChatId, open.card.area);
      approvals.answer(requestId, { approvedBy: app.surfaceId });
      logged();
      return 'pass';
    };
    if (!gate.required()) return approve();
    if (viaNotification) return { refused: 'Open the chat to answer this.' };
    return gate
      .verify(app.surfaceId, answerSubject(open, said as CheckedDecision), check)
      .then((checked) => {
        if (checked !== 'ok') return { refused: CHECK_WORDS[checked.error] };
        return approvals.waiting(requestId) === open ? approve() : 'pass';
      });
  };
}
