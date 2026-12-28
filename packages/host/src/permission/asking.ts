// What an attempt at a sensitive action is sent with, and the two ways the server answers it without running it.

import { APPROVAL_REQUIRED, ApprovalRequired, SensitiveRefusal } from '@patch/wire';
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

export class SensitiveRefused extends Refusal {
  constructor(refusal: SensitiveRefusal) {
    super(403, { error: refusal.error, message: refusal.message });
  }
}

export const serverTooOld = (): Refusal =>
  new Refusal(409, {
    error: 'server_too_old',
    message:
      'The Patch server is too old to be asked whether this is allowed. It needs updating. Nothing ran.',
  });

/** What a REST answer says about a sensitive action, if it is about one. */
export function sensitiveIn({
  status,
  body,
}: ServerApiAnswer): ApprovalRequired | SensitiveRefusal | undefined {
  if (status !== 403) return undefined;
  if ((body as { error?: unknown } | undefined)?.error === APPROVAL_REQUIRED) {
    return ApprovalRequired.parse(body);
  }
  const refusal = SensitiveRefusal.safeParse(body);
  return refusal.success ? refusal.data : undefined;
}

/** Throws when an answer says a sensitive action did not run. */
export function throwIfSensitive(answer: ApprovalRequired | SensitiveRefusal | undefined): void {
  if (answer === undefined) return;
  throw answer.error === APPROVAL_REQUIRED
    ? new ApprovalNeeded(answer)
    : new SensitiveRefused(answer);
}
