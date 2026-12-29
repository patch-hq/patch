// Reading the list of sensitive actions, and the card a person is shown (spec/10 § Callers). The server
// decides and the host draws; neither writes card text.

import {
  type Area,
  type Detail,
  MAX_DETAILS,
  SensitiveCard,
  SensitiveTooLong,
  cleanDetail,
} from './card.js';
import { quote, text, type Names } from './define.js';
import { ACTIONS, type ActionId, type SensitiveUse } from './use.js';

export * from './address.js';
export * from './card.js';
export * from './check.js';
export * from './interface.js';
export * from './setting.js';
export * from './use.js';
export type { Names } from './define.js';

export const areaOf = (id: ActionId): Area => ACTIONS[id].area;
/** Whether this asks whatever is always allowed. */
export const everyTimeOf = (use: SensitiveUse): boolean =>
  ACTIONS[use.action].everyTime(checkedSubject(use) as never);
/** Whether one approval of these is good for more than one request: only when it is for every one of them. */
export const lastsOf = (uses: readonly SensitiveUse[]): boolean =>
  uses.every((u) => ACTIONS[u.action].lasts);

const LASTS_WORDS = 'Every use until this turn ends, for an hour at most';

/** The subject as the action defines it, or a thrown error naming what is wrong with it. */
export function checkedSubject(use: SensitiveUse): unknown {
  const parsed = ACTIONS[use.action].subject.safeParse(use.subject);
  if (!parsed.success) throw new Error(`${use.action}: ${parsed.error.message}`);
  return parsed.data;
}

/** The title of a use: fixed wording, or wording the action picks from its subject. */
export function titleOf(use: SensitiveUse): string {
  const { title } = ACTIONS[use.action];
  return typeof title === 'string' ? title : title(checkedSubject(use) as never);
}

/** The chats `use` reaches, for the lineage rule. */
export const chatsOf = (use: SensitiveUse): string[] =>
  ACTIONS[use.action].chats(checkedSubject(use) as never);

/**
 * The one card for a request, which may need several actions at once: the first gives the title and the rest
 * are named under it. Across areas there is no "Always allow", since its label names only one. `askedBy`
 * is the subagent that asked, if one did. `everyTime`: the turn asks whatever is always allowed. `part`: which
 * part of it a read asks for, left out where the approval covers every part.
 */
export function cardOf(
  uses: readonly [SensitiveUse, ...SensitiveUse[]],
  names: Names,
  {
    askedBy,
    everyTime = false,
    part,
  }: { askedBy?: string | undefined; everyTime?: boolean; part?: string | undefined } = {},
): SensitiveCard {
  const [first, ...rest] = uses;
  const area = areaOf(first.action);
  const title = titleOf(first);
  const others = rest.map(titleOf).filter((t) => t !== title);
  const listed = [
    ...others.map((value): Detail => ({ label: 'Also', value, kind: 'text' })),
    ...uses.flatMap((u) => ACTIONS[u.action].details(checkedSubject(u) as never, names)),
    ...(lastsOf(uses) ? text('Covers', LASTS_WORDS) : quote('Which part', part)),
  ].map(cleanDetail);
  const once = new Map(listed.map((d) => [JSON.stringify([d.label, d.value]), d]));
  if (once.size > MAX_DETAILS) {
    throw new SensitiveTooLong(`It has ${once.size} details`, MAX_DETAILS);
  }
  return SensitiveCard.parse({
    actionId: first.action,
    area,
    title,
    details: [...once.values()],
    canAlways: !everyTime && uses.every((u) => areaOf(u.action) === area && !everyTimeOf(u)),
    ...(askedBy !== undefined
      ? {
          askedBy: cleanDetail({ label: 'Asked by', value: askedBy, kind: 'text' }).value.slice(
            0,
            200,
          ),
        }
      : {}),
  });
}
