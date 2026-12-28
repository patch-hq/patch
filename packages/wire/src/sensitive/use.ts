// The one list of what an agent may be asked about.

import { z } from 'zod';
import { ACCOUNT_ACTIONS } from './account.js';
import { CHAT_ACTIONS } from './chats.js';
import { COMPUTER_ACTIONS } from './computers.js';
import { JOB_ACTIONS } from './jobs.js';
import { START_ACTIONS } from './start.js';
import { WEBHOOK_ACTIONS } from './webhooks.js';
import type { ActionDef } from './define.js';

export const ACTIONS = {
  ...START_ACTIONS,
  ...CHAT_ACTIONS,
  ...JOB_ACTIONS,
  ...WEBHOOK_ACTIONS,
  ...COMPUTER_ACTIONS,
  ...ACCOUNT_ACTIONS,
} as const satisfies Record<string, ActionDef>;

export type ActionId = keyof typeof ACTIONS;
export const ACTION_IDS = Object.keys(ACTIONS) as ActionId[];
export const ActionIdSchema = z.enum(ACTION_IDS as [ActionId, ...ActionId[]]);

/** One thing an agent asks to do: an action and what it would be done to. `askedBy` names the subagent that asked. */
export const SensitiveUse = z
  .object({
    action: ActionIdSchema,
    subject: z.unknown(),
    askedBy: z.string().min(1).max(200).optional(),
  })
  .strict();
export type SensitiveUse = z.infer<typeof SensitiveUse>;
