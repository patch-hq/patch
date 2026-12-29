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
const MAX_LABEL_CHARS = 40;

export const Detail = z
  .object({
    label: z.string().min(1).max(MAX_LABEL_CHARS),
    value: z.string().max(MAX_QUOTE_CHARS),
    kind: z.enum(DETAIL_KINDS),
  })
  .strict();
export type Detail = z.infer<typeof Detail>;

export const MAX_DETAILS = 40;

/** The scripts whose spelling uses the two joiners. */
const JOINED = ['Arab', 'Syrc', 'Nkoo', 'Mong', 'Deva', 'Beng', 'Guru', 'Gujr', 'Orya', 'Taml']
  .concat(['Telu', 'Knda', 'Mlym', 'Sinh', 'Khmr', 'Mymr', 'Tibt'])
  .map((script) => String.raw`\p{scx=${script}}`)
  .join('');
const EMOJI = String.raw`\p{Extended_Pictographic}[\ufe0e\ufe0f\p{Emoji_Modifier}]?`;
/** Where a character that shows nothing itself is part of what does: an emoji, a keycap, a joined script. */
const SPELLED = [
  String.raw`${EMOJI}(?:\u200d${EMOJI})*`,
  String.raw`[0-9#*]\ufe0f?\u20e3`,
  String.raw`(?<=[${JOINED}])[\u200c\u200d](?=[\p{L}\p{M}])`,
].join('|');
/** What does not show, or draws over its neighbours. Unicode has no property for the blank symbols and overlaid strokes at the end. */
const HIDDEN = String.raw`[\p{C}\p{Zl}\p{Zp}\p{Me}\p{Default_Ignorable_Code_Point}\u2800\ufffc\u{1d159}\u0334-\u0338\u20d0-\u20f0]`;

const marking = (hidden: string) => {
  const found = new RegExp(`${SPELLED}|(${hidden})`, 'gu');
  const mark = (c: string) =>
    `‹U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}›`;
  return (text: string): string =>
    text.replace(found, (spelled: string, c?: string) => (c === undefined ? spelled : mark(c)));
};
const markText = marking(HIDDEN);
/** In a path, a space other than the plain one names another file. */
const markPath = marking(String.raw`${HIDDEN}|(?! )\p{Zs}`);

/** Text of several lines as a person is shown it, with every hidden character made visible. */
export const markHidden = (text: string): string =>
  text
    .split(/\r?\n/)
    .map((l) => markText(l.replace(/\t/g, ' ')))
    .join('\n');

/** Too long for a person to read on a card, so it cannot be approved. The message says what and by how much. */
export class SensitiveTooLong extends Error {
  constructor(what: string, limit: number) {
    super(`${what} and the most a card shows is ${limit}`);
  }
}

const oneLine = (text: string): string => markText(text).replace(/\s+/g, ' ');
const SHOWN: Record<Detail['kind'], (value: string) => string> = {
  text: oneLine,
  path: markPath,
  quote: markHidden,
};

/** The whole detail, with every hidden character made visible. A label may be a name an agent chose. */
export function cleanDetail({ label: named, value, kind }: Detail): Detail {
  const label = oneLine(named);
  const whole = (text: string, limit: number): string => {
    if (text.length <= limit) return text;
    throw new SensitiveTooLong(
      `"${label.slice(0, MAX_LABEL_CHARS)}" is ${text.length} characters`,
      limit,
    );
  };
  return {
    label: whole(label, MAX_LABEL_CHARS),
    value: whole(SHOWN[kind](value), kind === 'quote' ? MAX_QUOTE_CHARS : MAX_VALUE_CHARS),
    kind,
  };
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
