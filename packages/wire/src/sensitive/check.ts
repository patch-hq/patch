// What passes between a host and the server about a sensitive action. The server decides and records the
// person's answer; the host draws the card, waits, and runs its own work only after the server says so.

import { z } from 'zod';
import { accessAnswerField } from '../access/check.js';
import { Area, SensitiveCard } from './card.js';
import { SensitiveUse } from './use.js';

/** The refusals, each worded to the agent by the prompt of the same row in `SENSITIVE_DENIAL_PROMPTS`. */
export const SENSITIVE_REFUSALS = [
  'sensitive_off',
  'approval_denied',
  'approval_expired',
  'approval_not_given',
  'approval_used',
  'approval_too_long',
  'approval_too_many',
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
  approval_too_long: 'denial.sensitive-too-long',
  approval_too_many: 'denial.sensitive-too-many',
  host_too_old: 'denial.sensitive-host-too-old',
  never_for_agents: 'denial.sensitive-never',
};

/** What a call is told when it does not stay for the person's answer. */
export const SENSITIVE_WAITING_PROMPT = 'denial.sensitive-waiting';

/** The prompt sent to the chat when an approval was answered after the request that asked had ended. */
export const SENSITIVE_ANSWERED_LATE_PROMPT = 'agent.sensitive-answered-late';

export const SensitiveRefusal = z
  .object({ error: z.enum(SENSITIVE_REFUSALS), message: z.string().min(1) })
  .strict();
export type SensitiveRefusal = z.infer<typeof SensitiveRefusal>;

export const APPROVAL_REQUIRED = 'approval_required';

/**
 * What a request answers when a person must be asked. The host draws `card` as a `chat.permission_request` whose
 * `requestId` is `approvalId`, which is how the server knows what a person's answer is about, then repeats the request.
 */
export const ApprovalRequired = z
  .object({
    error: z.literal(APPROVAL_REQUIRED),
    approvalId: z.string().min(1),
    /** Epoch milliseconds. Hosts require it; an approval waits until it is answered, and its hour runs from then. */
    expiresAt: z.number().int().positive(),
    card: SensitiveCard,
  })
  .strict();
export type ApprovalRequired = z.infer<typeof ApprovalRequired>;

/** On every request a host makes for a chat's agent. The server drops `approvalId` before relaying one to another host. */
export const askingFields = {
  /** The approval a person gave for this exact request, when the server answered the first try with a card. */
  approvalId: z.string().min(1).optional(),
  /** The asking chat's turn was started by outside content (spec/08 § Outside content), so what this starts is too. */
  restricted: z.literal(true).optional(),
};

/**
 * On a request for a list of the whole account. One without `mayAsk` is answered with what the chat is shown
 * without anyone being asked, which is all a host from before protocol 28 asks for.
 */
export const listAskingFields = {
  /** Echoed on the answer. */
  requestId: z.string().min(1).optional(),
  mayAsk: z.literal(true).optional(),
  ...askingFields,
};

/** On every answer to such a request: why `ok` is false, when it is about a sensitive action. */
export const sensitiveAnswerField = {
  sensitive: z.union([ApprovalRequired, SensitiveRefusal]).optional(),
  ...accessAnswerField,
};

/**
 * `POST /api/permissions/check`, host callers only: may this chat have the host do this? Answers 200, a
 * `SensitiveRefusal` or an `ApprovalRequired`. A 200 under an approval uses it up, unless it is one that lasts.
 */
export const PermissionCheckBody = z
  .object({
    chatId: z.string().min(1),
    uses: z.array(SensitiveUse).nonempty(),
    /** Hash of exactly what the host would run, so an approval cannot be spent on anything else. */
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    approvalId: z.string().min(1).optional(),
    restricted: z.literal(true).optional(),
  })
  .strict();
export type PermissionCheckBody = z.infer<typeof PermissionCheckBody>;

/** `POST /api/permissions/cancel`, host callers only: the card went away (Stop, a deleted chat, a restart). It also voids an approval given but not used. */
export const PermissionCancelBody = z.object({ approvalId: z.string().min(1) }).strict();
export type PermissionCancelBody = z.infer<typeof PermissionCancelBody>;

/** `GET /api/permissions/allowances`: every chat always allowed something. One is removed with `DELETE …/:chatId/:area`. */
export const PermissionAllowances = z
  .object({
    allowances: z.array(
      z
        .object({
          chatId: z.string().min(1),
          /** Absent for a chat with no name yet. */
          name: z.string().optional(),
          areas: z.array(Area).nonempty(),
        })
        .strict(),
    ),
  })
  .strict();
export type PermissionAllowances = z.infer<typeof PermissionAllowances>;
