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
export const MAX_VALUE_CHARS = 300;
/** A quote is shown whole up to here, in a box that scrolls: a person must be able to read all they approve. */
export const MAX_QUOTE_CHARS = 4000;

export const Detail = z
  .object({
    label: z.string().min(1).max(40),
    value: z.string().max(MAX_QUOTE_CHARS + 40),
    kind: z.enum(DETAIL_KINDS),
  })
  .strict();
export type Detail = z.infer<typeof Detail>;

export const MAX_DETAILS = 40;

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** The value with control and direction-changing characters removed, cut to the limit, and its length said when cut. */
export function cleanValue(raw: string, kind: Detail['kind']): string {
  const lines = (kind === 'quote' ? raw.split(/\r?\n/) : [raw.replace(/\s+/g, ' ')]).map((l) =>
    l.replace(/\t/g, ' ').replace(INVISIBLE, ''),
  );
  const whole = lines.join('\n');
  const shown = whole
    .slice(0, kind === 'quote' ? MAX_QUOTE_CHARS : MAX_VALUE_CHARS)
    .replace(/[\uD800-\uDBFF]$/, '');
  const cut = whole.length - shown.length;
  return cut > 0 ? `${shown}… (${cut} more characters)` : shown;
}

export const SensitiveCard = z
  .object({
    actionId: z.string().min(1),
    area: Area,
    title: z.string().min(1).max(120),
    details: z.array(Detail).max(MAX_DETAILS),
    /** Whether the person may answer "Always allow <area> in this chat". False for minting a credential. */
    canAlways: z.boolean(),
    /** The subagent that asked, when the card is shown on its parent's chat. */
    askedBy: z.string().max(200).optional(),
  })
  .strict();
export type SensitiveCard = z.infer<typeof SensitiveCard>;
