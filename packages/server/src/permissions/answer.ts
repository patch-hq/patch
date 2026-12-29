import type { ApprovalRequired, SensitiveRefusal } from '@patch/wire';

/** The words of a refused request, for a host that shows only the answer's `message`. */
export const wordsFor = (sensitive: ApprovalRequired | SensitiveRefusal): string =>
  'message' in sensitive
    ? sensitive.message
    : `A person must approve this: ${sensitive.card.title}`;
