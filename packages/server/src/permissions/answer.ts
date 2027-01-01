import type { ApprovalRequired, Refusal } from '@patch/wire/access';

/** The words of a refused request, for a host that shows only the answer's `message`. */
export const wordsFor = (answer: ApprovalRequired | Refusal): string =>
  'message' in answer ? answer.message : `A person must approve this: ${answer.card.title}`;

/**
 * An answer as an event carries it. `access` is for a peer from protocol 36. `sensitive` is for an older one, which
 * knows fewer refusals, and which is never sent a question: a host below 36 is refused instead of asked.
 */
export const accessFields = (answer: ApprovalRequired | Refusal) => ({
  access: answer,
  ...('message' in answer
    ? {
        sensitive: {
          error: answer.error === 'approval_signed_out' ? 'approval_not_given' : answer.error,
          message: answer.message,
        } as const,
      }
    : {}),
});
