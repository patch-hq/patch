// What a person is shown for a request: the list's words for the title, and the real request as labelled
// values. Agent-written text only ever appears as a value, cleaned here once for every request.

import { z } from 'zod';
import { cleanDetail, Detail, MAX_DETAILS, SensitiveTooLong } from '../sensitive/card.js';
import { text, type Names } from './define.js';
import { Group, Level, type LevelOffer } from './group.js';
import { REQUESTS, RequestIdSchema, type Use } from './requests/index.js';

export { SensitiveTooLong as TooLong } from '../sensitive/card.js';

export const AccessCard = z
  .object({
    request: RequestIdSchema,
    group: Group,
    title: z.string().min(1).max(120),
    details: z.array(Detail).max(MAX_DETAILS),
    /** The subagent that asked, when the card is shown on its parent's chat. */
    askedBy: z.string().max(200).optional(),
    /** Answers other than Allow and Deny, for a request the host raises with its own. */
    buttons: z
      .object({ yes: z.string().min(1), no: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();
export type AccessCard = z.infer<typeof AccessCard>;

/** The subject as the list defines it, or a thrown error naming what is wrong with it. */
export function checkedSubject({ request, subject }: Use): unknown {
  const parsed = REQUESTS[request].subject.safeParse(subject);
  if (!parsed.success) throw new Error(`${request}: ${parsed.error.message}`);
  return parsed.data;
}

export const titleOf = ({ request }: Use): string => REQUESTS[request].title;
export const groupOf = ({ request }: Use) => REQUESTS[request].group;
export const chatsOf = (use: Use): string[] =>
  REQUESTS[use.request].chats(checkedSubject(use) as never);
export const everyTimeOf = (use: Use): boolean =>
  REQUESTS[use.request].every(checkedSubject(use) as never);
/** Whether one approval of these is good for every one of them until the turn ends: only when it is for each. */
export const lastsOf = (uses: readonly Use[]): boolean =>
  uses.every((u) => REQUESTS[u.request].lasts(checkedSubject(u) as never));

/** What every card says before its details. */
const headOf = (use: Use, { details }: { details?: Detail[] }) => {
  const { buttons } = REQUESTS[use.request];
  return {
    request: use.request,
    group: groupOf(use),
    title: titleOf(use),
    details: details ?? [],
    ...(buttons ? { buttons } : {}),
  };
};

const LASTS_WORDS = 'Every use until this turn ends';

/** Each plain value in a JSON text, however deep. */
const leaves = (json: string): string[] => {
  const walk = (v: unknown): string[] =>
    v !== null && typeof v === 'object'
      ? Object.values(v).flatMap(walk)
      : v === null
        ? []
        : [String(v)];
  try {
    return walk(JSON.parse(json));
  } catch {
    return [json];
  }
};

/** What a request holds that no detail of its entry shows, as sent: a field is shown unless all its values already are. */
function unnamed(sent: Readonly<Record<string, string>>, shown: readonly Detail[]): Detail[] {
  const said = shown.map((d) => d.value).join('\n');
  return Object.entries(sent).flatMap(([label, words]): Detail[] =>
    said.includes(words) ||
    (words.startsWith('{') || words.startsWith('[')
      ? leaves(words).every((v) => said.includes(v))
      : false)
      ? []
      : [{ label, value: words, kind: 'text' }],
  );
}

/**
 * The one card for a request, which may need several at once: the first gives the title and the rest are
 * named under it.
 */
export function cardOf(
  uses: readonly [Use, ...Use[]],
  names: Names,
  {
    askedBy,
    sent,
  }: {
    askedBy?: string | undefined;
    /** The fields the request will run with, as words. */
    sent?: Readonly<Record<string, string>> | undefined;
  } = {},
): AccessCard {
  const [first, ...rest] = uses;
  const title = titleOf(first);
  const others = rest.map(titleOf).filter((t) => t !== title);
  const named = [
    ...others.map((value): Detail => ({ label: 'Also', value, kind: 'text' })),
    ...uses.flatMap((u) => REQUESTS[u.request].details(checkedSubject(u) as never, names)),
    ...(lastsOf(uses) ? text('Covers', LASTS_WORDS) : []),
  ];
  // An agent's own tool has a card of no details: what it was given is drawn from its arguments, whatever their size.
  const listed = (
    groupOf(first) === 'files'
      ? uses.flatMap((u) => (checkedSubject(u), []))
      : [...named, ...unnamed(sent ?? {}, named)]
  ).map(cleanDetail);
  const once = new Map(listed.map((d) => [JSON.stringify([d.label, d.value]), d]));
  if (once.size > MAX_DETAILS) {
    throw new SensitiveTooLong(`It has ${once.size} details`, MAX_DETAILS);
  }
  return AccessCard.parse({
    ...headOf(first, { details: [...once.values()] }),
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

const WIDER: Record<Level, (allows: string) => Pick<LevelOffer, 'label' | 'done'>> = {
  chat: (allows) => ({
    label: `Let this chat ${allows}`,
    done: `This chat can ${allows}`,
  }),
  'all-agents': (allows) => ({
    label: `Let all agents ${allows}`,
    done: `All agents can ${allows}`,
  }),
  job: () => ({
    label: 'Let this job use my settings',
    done: 'This job uses your settings',
  }),
};

/**
 * The wider levels these can be allowed at, or none. `restricted`: outside content started the turn, which
 * has no `all-agents`. `job`: the asker is a run of a job on Always ask while the group is Allow, which the
 * server works out from its own record of the run. All the uses must be of one group, and each must reach.
 */
export function levelsOf(
  uses: readonly [Use, ...Use[]],
  { restricted, job }: { restricted: boolean; job: boolean },
): LevelOffer[] {
  const defs = uses.map((u) => REQUESTS[u.request]);
  const [first] = defs;
  if (first === undefined || defs.some((d) => d.group !== first.group)) return [];
  const reaches = uses.map((u) => REQUESTS[u.request].reach(checkedSubject(u) as never));
  if (reaches.includes('none')) return [];
  // Each says what Allow grants, so they must say the same.
  const phrases = new Set(uses.map((u) => REQUESTS[u.request].allows(checkedSubject(u) as never)));
  const [allows] = phrases;
  if (allows === undefined || phrases.size > 1) return [];
  const offered: Level[] = [
    'chat',
    ...(reaches.every((r) => r === 'all') && !restricted ? (['all-agents'] as const) : []),
    ...(job ? (['job'] as const) : []),
  ];
  return offered.map((level) => ({ level, ...WIDER[level](allows) }));
}
