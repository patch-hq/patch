// The card for a sensitive action (spec/10 § Callers), as every app draws it: what it says and which answers it
// offers. The values come from an agent, so an app draws them as plain text and nothing else.

import { AREA_LABELS, type Detail, type SensitiveCard } from '@patch/wire';

export type PermissionAnswer = 'approve' | 'approve_with_session_allow' | 'deny';

export interface SensitiveCardView {
  title: string;
  details: readonly Detail[];
  /** In the order they are numbered. */
  answers: readonly { answer: PermissionAnswer; label: string }[];
}

export function sensitiveCardView(card: SensitiveCard): SensitiveCardView {
  return {
    title: card.title,
    details:
      card.askedBy === undefined
        ? card.details
        : [{ label: 'Subagent', value: card.askedBy, kind: 'text' }, ...card.details],
    answers: [
      { answer: 'approve', label: 'Approve' },
      ...(card.canAlways
        ? [
            {
              answer: 'approve_with_session_allow' as const,
              label: `Always allow ${AREA_LABELS[card.area].toLowerCase()} in this chat`,
            },
          ]
        : []),
      { answer: 'deny', label: 'Deny' },
    ],
  };
}
