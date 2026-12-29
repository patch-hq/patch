// A person's answer to a sensitive card: recorded here when it arrives on their app's own connection, and
// only then passed to the host. The host's word that a card was approved counts for nothing.

import type { Logger } from 'pino';
import { SENSITIVE_ACTIONS_PROTOCOL, type ChatPermissionResponseEvent } from '@patch/wire';
import type { SurfaceCaller } from '../caller/caller.js';
import type { Allowances } from './allowances.js';
import type { Approvals } from './approvals.js';
import { mayApprove } from './permit.js';

/** `pass`: hand it to the host as any answer. Otherwise nothing was recorded, and the words are for whoever answered. */
export type Answered = 'pass' | { refused: string };

export type SensitiveAnswers = (
  answer: ChatPermissionResponseEvent,
  from: { surfaceId: string; protocol: number; unproved?: boolean },
) => Answered;

export function sensitiveAnswers(deps: {
  approvals: Approvals;
  allowances: Allowances;
  personsApp: (surfaceId: string) => SurfaceCaller | undefined;
  log: Pick<Logger, 'info'>;
}): SensitiveAnswers {
  const { approvals, allowances, personsApp, log } = deps;

  /** An app from before the card named an area meant this once by "allow for this session". */
  const always = (decision: string | undefined, protocol: number): boolean =>
    decision === 'approve_with_session_allow' && protocol >= SENSITIVE_ACTIONS_PROTOCOL;

  return ({ requestId, approve, decision }, from) => {
    if (!approvals.has(requestId)) return 'pass';
    const app = from.unproved ? undefined : personsApp(from.surfaceId);
    if (!app) return { refused: 'Answer this in the Patch app, on the web or on a phone.' };
    const open = approvals.waiting(requestId);
    // Answered already, or its hour is over: the host is told, and asks the server what the answer was.
    if (!open) return 'pass';
    const said = decision ?? (approve ? 'approve' : 'deny');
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
    if (always(said, from.protocol)) {
      if (!open.card.canAlways) return { refused: 'This has to be approved each time.' };
      allowances.allow(open.cardChatId, open.card.area);
    }
    approvals.answer(requestId, { approvedBy: app.surfaceId });
    logged();
    return 'pass';
  };
}
