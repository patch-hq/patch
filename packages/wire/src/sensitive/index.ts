// The one list of what an agent may be asked about, and the words a person is shown for each
// (spec/10 § Callers). The server decides and the host draws; neither writes card text.

import { z } from 'zod';
import { ACCOUNT_ACTIONS } from './account.js';
import { Area, MAX_DETAILS, SensitiveCard, cleanValue, type Detail } from './card.js';
import { CHAT_ACTIONS } from './chats.js';
import { COMPUTER_ACTIONS } from './computers.js';
import type { ActionDef, Names } from './define.js';
import { JOB_ACTIONS } from './jobs.js';
import { START_ACTIONS } from './start.js';
import { WEBHOOK_ACTIONS } from './webhooks.js';

export * from './card.js';
export * from './check.js';
export * from './setting.js';
export type { Names } from './define.js';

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

export const areaOf = (id: ActionId): Area => ACTIONS[id].area;
export const mintsOf = (id: ActionId): boolean => ACTIONS[id].mints;

/** The subject as the action defines it, or a thrown error naming what is wrong with it. */
export function checkedSubject(use: SensitiveUse): unknown {
  const parsed = ACTIONS[use.action].subject.safeParse(use.subject);
  if (!parsed.success) throw new Error(`${use.action}: ${parsed.error.message}`);
  return parsed.data;
}

/** The chats `use` reaches, for the lineage rule. */
export const chatsOf = (use: SensitiveUse): string[] =>
  ACTIONS[use.action].chats(checkedSubject(use) as never);

/** What the person is shown for `use`. Every value is cleaned here, whichever action wrote it. */
export function cardOf(use: SensitiveUse, names: Names): SensitiveCard {
  const def = ACTIONS[use.action];
  const details: Detail[] = def
    .details(checkedSubject(use) as never, names)
    .slice(0, MAX_DETAILS)
    .map((d) => ({ ...d, value: cleanValue(d.value, d.kind) }));
  return {
    actionId: use.action,
    area: def.area,
    title: def.title,
    details,
    canAlways: !def.mints,
    ...(use.askedBy !== undefined ? { askedBy: cleanValue(use.askedBy, 'text') } : {}),
  };
}
