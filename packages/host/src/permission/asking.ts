// What an attempt at a request that may need a person is sent with, and the two ways the server answers it without running it.

import { APPROVAL_REQUIRED, ApprovalRequired, Refusal as Refused } from '@patch/wire/access';
import type { ServerApiAnswer } from '../accountsClient.js';
import { Refusal } from '../control/refusal.js';

/** On every request made for a chat's agent. Filled in by the gate, never by the agent. */
export interface Asking {
  approvalId?: string;
  restricted?: true;
}

/** Caught by the gate, which asks the person. One that escapes it is answered as the refusal it is. */
export class ApprovalNeeded extends Refusal {
  constructor(readonly need: ApprovalRequired) {
    super(403, { error: APPROVAL_REQUIRED, message: need.card.title });
  }
}

export class AccessRefused extends Refusal {
  constructor(refusal: Refused) {
    super(403, { error: refusal.error, message: refusal.message });
  }
}

export const serverTooOld = (): Refusal =>
  new Refusal(409, {
    error: 'server_too_old',
    message:
      'The Patch server is too old to be asked whether this is allowed. It needs updating. Nothing ran.',
  });

/** What a REST answer says about a request that needs a person, if it is about one. */
export function accessIn({
  status,
  body,
}: ServerApiAnswer): ApprovalRequired | Refused | undefined {
  if (status !== 403) return undefined;
  if ((body as { error?: unknown } | undefined)?.error === APPROVAL_REQUIRED) {
    return ApprovalRequired.parse(body);
  }
  const refusal = Refused.safeParse(body);
  return refusal.success ? refusal.data : undefined;
}

/** Throws when an answer says a request did not run because a person must be asked, or said no. */
export function throwIfNotAllowed(answer: ApprovalRequired | Refused | undefined): void {
  if (answer === undefined) return;
  throw answer.error === APPROVAL_REQUIRED ? new ApprovalNeeded(answer) : new AccessRefused(answer);
}
