// The card an app below protocol 36 is sent in place of an `AccessCard`: its area is fixed and it can
// never be always allowed, so it shows Approve and Deny only. Also the shapes a server from before agent access
// sends, which nothing here sends and a host only recognises.

import { z } from 'zod';
import { SensitiveCard } from '../sensitive/card.js';
import type { AccessCard } from './card.js';
import { accessAnswerField } from './check.js';

/** Only for a request of Patch's own: an agent's own tool and the screen go to an older app as they always did. */
export const legacyCard = ({
  request,
  group,
  title,
  details,
  askedBy,
}: AccessCard): SensitiveCard | undefined =>
  group === 'files' || group === 'screen'
    ? undefined
    : {
        actionId: request,
        area: 'account',
        title,
        details,
        canAlways: false,
        ...(askedBy === undefined ? {} : { askedBy }),
      };

/** What a server below protocol 36 answered when a person must be asked. Frozen: read to say the server is too old. */
export const LegacyApprovalRequired = z
  .object({
    error: z.literal('approval_required'),
    approvalId: z.string().min(1),
    expiresAt: z.number().int().positive(),
    card: SensitiveCard,
  })
  .strict();
export type LegacyApprovalRequired = z.infer<typeof LegacyApprovalRequired>;

/** The refusals a server below protocol 36 had: the list they read, which this server only sends from. */
const LegacyRefusal = z
  .object({
    error: z.enum([
      'sensitive_off',
      'approval_denied',
      'approval_expired',
      'approval_not_given',
      'approval_used',
      'approval_too_long',
      'approval_too_many',
      'host_too_old',
      'never_for_agents',
    ]),
    message: z.string().min(1),
  })
  .strict();

/** On every answer to a request: `sensitive` for an older peer, `access` for this one. Only a refusal is sent in `sensitive`. */
export const sensitiveAnswerField = {
  sensitive: z.union([LegacyApprovalRequired, LegacyRefusal]).optional(),
  ...accessAnswerField,
};
