// What passes between a host and the server about a request. The server decides and records the person's
// answer; the host draws the card, waits, and runs its own work only after the server says so.

import { z } from 'zod';
import { AccessCard } from './card.js';
import { LevelOffer } from './group.js';
import { Use } from './requests/index.js';

/** The refusals, each worded to the agent by the prompt of the same row in `REFUSAL_PROMPTS`. */
export const REFUSALS = [
  'sensitive_off',
  'approval_denied',
  'approval_not_given',
  'approval_used',
  'approval_signed_out',
  'approval_too_long',
  'approval_too_many',
  'host_too_old',
  'never_for_agents',
] as const;
export type RefusalCode = (typeof REFUSALS)[number];

export const REFUSAL_PROMPTS: Record<RefusalCode, string> = {
  sensitive_off: 'denial.sensitive-off',
  approval_denied: 'denial.sensitive-denied',
  approval_not_given: 'denial.sensitive-not-given',
  approval_used: 'denial.sensitive-used',
  approval_signed_out: 'denial.sensitive-signed-out',
  approval_too_long: 'denial.sensitive-too-long',
  approval_too_many: 'denial.sensitive-too-many',
  host_too_old: 'denial.sensitive-host-too-old',
  never_for_agents: 'denial.sensitive-never',
};

/** What a call is told when it does not stay for the person's answer. */
export const WAITING_PROMPT = 'denial.sensitive-waiting';

const RefusalShape = z.object({ error: z.enum(REFUSALS), message: z.string().min(1) }).strict();
export type Refusal = z.infer<typeof RefusalShape>;
/** Typed by name so that the many events which hold an answer stay short to declare. */
export const Refusal: z.ZodType<Refusal> = RefusalShape;

export const APPROVAL_REQUIRED = 'approval_required';

/**
 * What a request answers when a person must be asked. The host draws `card` as a `chat.permission_request` whose
 * `requestId` is `approvalId`, then repeats the request. The same request asked again while its card is open, or
 * after it was allowed and before it ran, gets this again with the same `approvalId`.
 */
const ApprovalRequiredShape = z
  .object({
    error: z.literal(APPROVAL_REQUIRED),
    approvalId: z.string().min(1),
    card: AccessCard,
    levels: z.array(LevelOffer),
  })
  .strict();
export type ApprovalRequired = z.infer<typeof ApprovalRequiredShape>;
export const ApprovalRequired: z.ZodType<ApprovalRequired> = ApprovalRequiredShape;

/** On every answer to a request: why `ok` is false, when it is about agent access. */
export const accessAnswerField = {
  access: z.union([ApprovalRequired, Refusal]).optional(),
};

/**
 * `POST /api/permissions/check`, host callers only: may this chat have the host do this? Answers 200, a `Refusal`
 * or an `ApprovalRequired`. A 200 needs the `approvalId` a person's answer made and uses it up; without one a
 * request never spends an approval.
 */
export const CheckBody = z
  .object({
    chatId: z.string().min(1),
    uses: z.array(Use).nonempty(),
    /** Hash of exactly what the host would run, so an approval cannot be spent on anything else. */
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    approvalId: z.string().min(1).optional(),
    restricted: z.literal(true).optional(),
  })
  .strict();
export type CheckBody = z.infer<typeof CheckBody>;
