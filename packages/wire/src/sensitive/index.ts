// Reading the list of sensitive actions, and the card a person is shown (spec/10 § Callers). The server
// decides and the host draws; neither writes card text.

import { type Area, SensitiveCard, cleanValue, type Detail } from './card.js';
import type { Names } from './define.js';
import { ACTIONS, type ActionId, type SensitiveUse } from './use.js';

export * from './card.js';
export * from './check.js';
export * from './setting.js';
export * from './use.js';
export type { Names } from './define.js';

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

/**
 * The one card for a request, which may need several actions at once: the first gives the title and the rest
 * are named under it. They share an area, so "Always allow" covers all of them or none.
 */
export function cardOf(
  uses: readonly [SensitiveUse, ...SensitiveUse[]],
  names: Names,
): SensitiveCard {
  const [first, ...rest] = uses;
  const area = areaOf(first.action);
  if (rest.some((u) => areaOf(u.action) !== area)) {
    throw new Error(`one request asks across areas: ${uses.map((u) => u.action).join(', ')}`);
  }
  const details: Detail[] = [
    ...rest.map((u): Detail => ({ label: 'Also', value: ACTIONS[u.action].title, kind: 'text' })),
    ...uses.flatMap((u) => ACTIONS[u.action].details(checkedSubject(u) as never, names)),
  ].map((d) => ({ ...d, value: cleanValue(d.value, d.kind) }));
  const seen = new Map(details.map((d) => [JSON.stringify([d.label, d.value]), d]));
  return SensitiveCard.parse({
    actionId: first.action,
    area,
    title: ACTIONS[first.action].title,
    details: [...seen.values()],
    canAlways: !uses.some((u) => mintsOf(u.action)),
    ...(first.askedBy !== undefined ? { askedBy: cleanValue(first.askedBy, 'text') } : {}),
  });
}
