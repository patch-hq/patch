// What a person is shown for a sensitive action: fixed wording for the title, and the real request as
// labelled values. Agent-written text only ever appears as a value, cleaned here once for every action.

import { z } from 'zod';

export const AREAS = [
  'starting-work',
  'other-chats',
  'jobs',
  'webhooks',
  'computers',
  'account',
] as const;
export const Area = z.enum(AREAS);
export type Area = z.infer<typeof Area>;

export const AREA_LABELS: Record<Area, string> = {
  'starting-work': 'Starting work',
  'other-chats': 'Other chats',
  jobs: 'Jobs',
  webhooks: 'Webhooks',
  computers: 'Computers',
  account: 'Account',
};

/** `quote` is text an agent wrote, shown set apart; `path` is a file or folder; `text` is anything else. */
export const DETAIL_KINDS = ['text', 'path', 'quote'] as const;
/** A card shows all of what is approved, or there is no card: longer than this is refused. */
export const MAX_VALUE_CHARS = 1000;
export const MAX_QUOTE_CHARS = 20_000;

export const Detail = z
  .object({
    label: z.string().min(1).max(40),
    value: z.string().max(MAX_QUOTE_CHARS),
    kind: z.enum(DETAIL_KINDS),
  })
  .strict();
export type Detail = z.infer<typeof Detail>;

export const MAX_DETAILS = 40;

/** What does not show on screen, or changes how its neighbours do. The two joiners inside emoji and some scripts are left. */
const HIDDEN = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const mark = (c: string) =>
  `‹U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}›`;

/** Text of several lines as a person is shown it, with every hidden character made visible. */
export const markHidden = (text: string): string =>
  text
    .split(/\r?\n/)
    .map((l) => l.replace(/\t/g, ' ').replace(HIDDEN, mark))
    .join('\n');

/** Too long for a person to read on a card, so it cannot be approved. The message says what and by how much. */
export class SensitiveTooLong extends Error {
  constructor(what: string, limit: number) {
    super(`${what} and the most a card shows is ${limit}`);
  }
}

/** The whole value, with every hidden character made visible. */
export function cleanValue({ label, value, kind }: Detail): string {
  const marked = kind === 'quote' ? markHidden(value) : value.replace(HIDDEN, mark);
  const shown = kind === 'text' ? marked.replace(/\s+/g, ' ') : marked;
  const limit = kind === 'quote' ? MAX_QUOTE_CHARS : MAX_VALUE_CHARS;
  if (shown.length <= limit) return shown;
  throw new SensitiveTooLong(`"${label}" is ${shown.length} characters`, limit);
}

export const SensitiveCard = z
  .object({
    actionId: z.string().min(1),
    area: Area,
    title: z.string().min(1).max(120),
    details: z.array(Detail).max(MAX_DETAILS),
    /** Whether the person may answer "Always allow <area> in this chat". False for minting a credential and for a turn outside content started. */
    canAlways: z.boolean(),
    /** The subagent that asked, when the card is shown on its parent's chat. */
    askedBy: z.string().max(200).optional(),
  })
  .strict();
export type SensitiveCard = z.infer<typeof SensitiveCard>;
