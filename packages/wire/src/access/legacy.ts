// The card an app below protocol 36 is sent in place of an `AccessCard`: its area is fixed and it can
// never be always allowed, so it shows Approve and Deny only.

import type { SensitiveCard } from '../sensitive/card.js';
import type { AccessCard } from './card.js';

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
