// The card an app below protocol 36 is sent in place of an `AccessCard`: its area is fixed and it can
// never be always allowed, so it shows Approve and Deny only.

import type { SensitiveCard } from '../sensitive/card.js';
import type { AccessCard } from './card.js';

export const legacyCard = ({ request, title, details, askedBy }: AccessCard): SensitiveCard => ({
  actionId: request,
  area: 'account',
  title,
  details,
  canAlways: false,
  ...(askedBy === undefined ? {} : { askedBy }),
});
