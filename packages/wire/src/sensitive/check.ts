// The server's answers to a request that asks to do something sensitive, and the one question a host puts
// to it about work the host runs itself (`POST /api/permissions/check`, host callers only).

import { z } from 'zod';
import { SensitiveCard } from './card.js';

/** The refusals, each worded to the agent by the prompt of the same row in `SENSITIVE_DENIAL_PROMPTS`. */
export const SENSITIVE_REFUSALS = [
  'sensitive_off',
  'approval_denied',
  'approval_expired',
  'approval_not_given',
  'approval_used',
  'host_too_old',
  'never_for_agents',
] as const;
export type SensitiveRefusalCode = (typeof SENSITIVE_REFUSALS)[number];

export const SENSITIVE_DENIAL_PROMPTS: Record<SensitiveRefusalCode, string> = {
  sensitive_off: 'denial.sensitive-off',
  approval_denied: 'denial.sensitive-denied',
  approval_expired: 'denial.approval-expired',
  approval_not_given: 'denial.sensitive-not-given',
  approval_used: 'denial.sensitive-used',
  host_too_old: 'denial.sensitive-host-too-old',
  never_for_agents: 'denial.sensitive-never',
};

/** The prompt sent to the chat when an approval was answered after the request that asked had ended. */
export const SENSITIVE_ANSWERED_LATE_PROMPT = 'agent.sensitive-answered-late';

export const SensitiveRefusal = z
  .object({ error: z.enum(SENSITIVE_REFUSALS), message: z.string().min(1) })
  .strict();
export type SensitiveRefusal = z.infer<typeof SensitiveRefusal>;

export const APPROVAL_REQUIRED = 'approval_required';

/** What a request answers when a person must be asked: the host draws `card` and waits, then repeats the request with `approvalId`. */
export const ApprovalRequired = z
  .object({
    error: z.literal(APPROVAL_REQUIRED),
    approvalId: z.string().min(1),
    /** Epoch milliseconds the approval ends. */
    expiresAt: z.number().int().positive(),
    card: SensitiveCard,
  })
  .strict();
export type ApprovalRequired = z.infer<typeof ApprovalRequired>;
