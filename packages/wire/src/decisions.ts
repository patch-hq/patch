// Decision cards (spec/09 § `patch_decide`): what an agent posts for the user
// to settle later, and the turn the user's answer becomes.
//
// Three shapes live here so host, server and both surfaces agree on them:
// - `DecisionCardInput`, what the agent passes to `patch_decide` (strict, every limit enforced);
// - `DecisionView`, an open card as `chat.state.decisions` carries it to surfaces;
// - the answer turn's text, written by the host and recognised by surfaces to
//   draw it as a decision record rather than a user bubble.

import { z } from 'zod';
import {
  DecisionQuestionView,
  DecisionQuestions,
  FormAnswers,
  formProblem,
  formTurnLines,
  parseFormLines,
  type FormRecordAnswer,
} from './decisionForm.js';
import { openEnum, type Open } from './openEnum.js';

export const DECISION_KINDS = ['yesno', 'choice', 'text', 'answer', 'todo', 'form'] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

export const DECISION_LIMITS = {
  cards: 10,
  title: 120,
  context: 2000,
  images: 6,
  refs: 8,
  options: { min: 2, max: 8, label: 80 },
  items: { max: 20, text: 200 },
  label: 40,
  draft: 4000,
  note: 4000,
} as const;

/** A ref: exactly one of a URL, a file path in the chat's folder, or a Pad id. */
export const DecisionRef = z
  .object({
    label: z
      .string()
      .min(1)
      .max(DECISION_LIMITS.label * 2),
    url: z
      .string()
      .url()
      .refine((u) => /^https?:\/\//i.test(u), 'a ref url must be http or https')
      .optional(),
    path: z.string().min(1).optional(),
    pad: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (r) => [r.url, r.path, r.pad].filter((v) => v !== undefined).length === 1,
    'a ref needs exactly one of url, path or pad',
  );
export type DecisionRef = z.infer<typeof DecisionRef>;

export const DecisionDraft = z
  .object({
    label: z
      .string()
      .min(1)
      .max(DECISION_LIMITS.label * 2),
    text: z.string().min(1).max(DECISION_LIMITS.draft),
  })
  .strict();
export type DecisionDraft = z.infer<typeof DecisionDraft>;

const cardFields = {
  title: z
    .string()
    .min(1)
    .max(DECISION_LIMITS.title)
    .refine((t) => !/[\r\n]/.test(t), 'a title is one line'),
  context: z.string().min(1).max(DECISION_LIMITS.context).optional(),
  refs: z.array(DecisionRef).max(DECISION_LIMITS.refs).optional(),
  draft: DecisionDraft.optional(),
  options: z
    .array(z.string().min(1).max(DECISION_LIMITS.options.label))
    .min(DECISION_LIMITS.options.min)
    .max(DECISION_LIMITS.options.max)
    .optional(),
  multi: z.boolean().optional(),
  items: z
    .array(z.string().min(1).max(DECISION_LIMITS.items.text))
    .min(1)
    .max(DECISION_LIMITS.items.max)
    .optional(),
  labels: z
    .tuple([
      z.string().min(1).max(DECISION_LIMITS.label),
      z.string().min(1).max(DECISION_LIMITS.label),
    ])
    .optional(),
  questions: DecisionQuestions.optional(),
};

/** One card as the agent passes it. Kind-specific fields are refused on the wrong kind. */
export const DecisionCardInput = z
  .object({
    kind: z.enum(DECISION_KINDS),
    ...cardFields,
    images: z.array(z.string().min(1)).max(DECISION_LIMITS.images).optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    const bad = (message: string): void => {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    };
    if (c.kind === 'choice' && c.options === undefined) bad('a choice card needs options');
    if (c.kind !== 'choice' && c.options !== undefined) bad('options are only for a choice card');
    if (c.kind !== 'choice' && c.multi !== undefined) bad('multi is only for a choice card');
    if (c.kind !== 'yesno' && c.labels !== undefined) bad('labels are only for a yesno card');
    if (c.kind === 'todo' && c.items === undefined) bad('a todo card needs items');
    if (c.kind !== 'todo' && c.items !== undefined) bad('items are only for a todo card');
    if (c.kind === 'choice' && c.options && new Set(c.options).size !== c.options.length) {
      bad('options must be different from each other');
    }
    if (c.kind === 'form' && c.questions === undefined) bad('a form card needs questions');
    if (c.kind !== 'form' && c.questions !== undefined) bad('questions are only for a form card');
    if (c.kind === 'form' && c.draft !== undefined) bad('a form card has no draft');
  });
export type DecisionCardInput = z.infer<typeof DecisionCardInput>;

export const DecisionCardsInput = z.array(DecisionCardInput).min(1).max(DECISION_LIMITS.cards);

/** An image published to the server when the card was posted. */
export const DecisionImage = z.object({ url: z.string().min(1), name: z.string().min(1) });
export type DecisionImage = z.infer<typeof DecisionImage>;

/** An open card, as surfaces receive it on `chat.state.decisions`. */
export const DecisionView = z.object({
  id: z.string().min(1),
  kind: openEnum([...DECISION_KINDS]),
  multi: z.boolean().optional(),
  // Surfaces only read these; a newer host's limits must not refuse the whole frame.
  title: z.string().min(1),
  context: z.string().optional(),
  refs: z
    .array(
      z.object({
        label: z.string(),
        url: z.string().optional(),
        path: z.string().optional(),
        pad: z.string().optional(),
      }),
    )
    .optional(),
  draft: z.object({ label: z.string(), text: z.string() }).optional(),
  options: z.array(z.string()).optional(),
  /** A todo card's items still to do or already ticked; an item the agent withdrew is not here. */
  items: z
    .array(z.object({ id: z.string().min(1), text: z.string(), done: z.boolean() }))
    .optional(),
  labels: z.tuple([z.string(), z.string()]).optional(),
  questions: z.array(DecisionQuestionView).optional(),
  images: z.array(DecisionImage).optional(),
  /** An offer to switch a feature on (spec/09 § Offering a feature that is off): Turn on switches it on. */
  offer: z.string().optional(),
  createdAt: z.number().int(),
});
export type DecisionView = z.infer<typeof DecisionView>;
export type DecisionViewKind = Open<DecisionKind>;

export const DECISION_STATUSES = [
  'open',
  'answered',
  'acknowledged',
  'dismissed',
  'withdrawn',
] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

/** The user settling a card from a surface. */
export const DecisionAction = z
  .object({
    action: z.enum(['answer', 'dismiss', 'tick']),
    /** The item a `tick` ticks. */
    item: z.string().min(1).optional(),
    picks: z.array(z.string().min(1)).max(DECISION_LIMITS.options.max).optional(),
    text: z.string().max(DECISION_LIMITS.note).optional(),
    note: z.string().max(DECISION_LIMITS.note).optional(),
    draft: z.string().min(1).max(DECISION_LIMITS.draft).optional(),
    /** A form card's answers, one per question. */
    form: FormAnswers.optional(),
  })
  .strict();
export type DecisionAction = z.infer<typeof DecisionAction>;

/** What a `chat.input` that answers a card names; the message text beside it is the note, or on a `text` card the answer. */
export const DecisionAnswer = z
  .object({
    decisionId: z.string().min(1),
    picks: z.array(z.string().min(1)).max(DECISION_LIMITS.options.max).optional(),
    draft: z.string().min(1).max(DECISION_LIMITS.draft).optional(),
    form: FormAnswers.optional(),
  })
  .strict();
export type DecisionAnswer = z.infer<typeof DecisionAnswer>;

type Answerable = Pick<
  DecisionView,
  'kind' | 'options' | 'multi' | 'labels' | 'draft' | 'items' | 'questions'
>;

/** The two button labels a yesno card shows. */
export function decisionLabels(card: Pick<DecisionView, 'labels'>): [string, string] {
  return card.labels ?? ['Yes', 'No'];
}

/**
 * Why an answer does not fit its card, or null when it does. The host refuses
 * a misfit; a surface uses the same check to decide whether Send is enabled.
 */
export function decisionAnswerProblem(
  card: Answerable,
  a: DecisionAction,
  attached = false,
): string | null {
  if (a.action === 'dismiss') return null;
  if (card.kind === 'todo') return todoProblem(card, a, attached);
  if (a.action === 'tick') return 'only a todo card has items to tick';
  if (card.kind === 'form') return formProblem(card.questions ?? [], a.form ?? []);
  if (a.form !== undefined) return 'only a form card has questions to answer';
  const picks = a.picks ?? [];
  const text = a.text?.trim() ?? '';
  // A note or a file on its own is always an answer: none of the options fit.
  const noteOnly = picks.length === 0 && text === '' && ((a.note?.trim() ?? '') !== '' || attached);
  if (noteOnly && (card.kind === 'yesno' || card.kind === 'choice')) return null;
  switch (card.kind) {
    case 'yesno':
      return picks.length === 1 && decisionLabels(card).includes(picks[0]!)
        ? null
        : 'pick one of the two buttons';
    case 'choice': {
      const options = card.options ?? [];
      if (picks.length === 0) return 'pick an option';
      if (!card.multi && picks.length > 1) return 'pick one option';
      if (picks.some((p) => !options.includes(p))) return 'pick from the options given';
      if (new Set(picks).size !== picks.length) return 'pick each option once';
      return null;
    }
    case 'text':
      return text === '' ? 'type an answer' : null;
    case 'answer':
      return picks.length === 0 && text === '' ? null : 'an answer card takes only a reply note';
    default:
      return 'this card kind needs a newer app';
  }
}

function todoProblem(
  card: Pick<Answerable, 'items'>,
  a: DecisionAction,
  attached: boolean,
): string | null {
  if (a.action === 'tick') {
    const item = card.items?.find((i) => i.id === a.item);
    if (item === undefined) return 'tick one of the items on the card';
    return item.done ? 'that item is already ticked' : null;
  }
  return (a.note?.trim() ?? '') === '' && !attached ? 'write a note' : null;
}

/** Whether settling `card` with `a` sends a turn to the agent; files sent with it are a reply too. */
export function decisionSendsTurn(
  card: Pick<DecisionView, 'kind'>,
  a: DecisionAction,
  attached = false,
): boolean {
  if (a.action === 'dismiss') return false;
  if (card.kind === 'answer' || card.kind === 'todo') {
    return a.action === 'tick' || attached || (a.note?.trim() ?? '') !== '';
  }
  return true;
}

/** What the user did on a card: the composer's text, what they picked, the draft as edited, a form's answers, and whether files go with it. */
export interface DecisionTyped {
  text: string;
  picks?: readonly string[];
  draft?: string;
  form?: readonly (readonly string[])[];
  attached?: boolean;
}

export type DecisionAnswerResult =
  | { ok: true; message: string; answers: DecisionAnswer; action: DecisionAction }
  | { ok: false; problem: string };

type AnswerCard = Answerable & Pick<DecisionView, 'id'>;

/**
 * The one set of rules for answering a card with a message: the `answers` part and the message text, or
 * why it cannot be sent. A surface asks it before it sends (Send is allowed when `ok`), and the host asks it
 * again, with the wire's message and files, before it settles anything.
 */
export function decisionAnswer(card: AnswerCard, typed: DecisionTyped): DecisionAnswerResult {
  const message = typed.text.trim();
  const attached = typed.attached === true;
  const picks = typed.picks ?? [];
  const bad = (problem: string): DecisionAnswerResult => ({ ok: false, problem });
  if (message.length > DECISION_LIMITS.note) return bad('that is too long to send');
  if (typed.draft !== undefined && card.draft === undefined) {
    return bad('this card has no draft to edit');
  }
  if (card.kind === 'answer' && message === '' && !attached) return bad('write a reply');
  const answers: DecisionAnswer = {
    decisionId: card.id,
    ...(picks.length > 0 ? { picks: [...picks] } : {}),
    ...(typed.draft !== undefined ? { draft: typed.draft } : {}),
    ...(typed.form !== undefined ? { form: typed.form.map((a) => [...a]) } : {}),
  };
  const action = decisionActionOf(card, answers, message);
  const problem = decisionAnswerProblem(card, action, attached);
  return problem === null ? { ok: true, message, answers, action } : bad(problem);
}

/** The settle request a message that answers a card stands for: a `text` card's message is the answer, any other's the note. */
function decisionActionOf(
  card: Pick<DecisionView, 'kind'>,
  answers: DecisionAnswer,
  message: string,
): DecisionAction {
  return {
    action: 'answer',
    ...(answers.picks ? { picks: answers.picks } : {}),
    ...(card.kind === 'text' ? { text: message } : { note: message }),
    ...(answers.draft !== undefined ? { draft: answers.draft } : {}),
    ...(answers.form !== undefined ? { form: answers.form } : {}),
  };
}

/** The turn a message answering `card` becomes, which a surface draws as the decision record while the host has not settled it. */
export function decisionTurnText(
  card: Pick<DecisionView, 'kind' | 'title' | 'draft' | 'context' | 'options' | 'questions'>,
  answers: DecisionAnswer,
  message: string,
): string {
  const action = decisionActionOf(card, answers, message.trim());
  return card.kind === 'todo'
    ? formatTodoReplyTurn(card, action.note ?? '')
    : formatDecisionTurn(card, action);
}

/** What the composer's placeholder says while `kind` is the card it answers. */
export function answerPlaceholder(kind: DecisionViewKind): string {
  switch (kind) {
    case 'text':
      return 'Type an answer';
    case 'answer':
      return 'Reply';
    case 'todo':
    case 'form':
      return 'Add a note';
    default:
      return 'Type another answer';
  }
}

/** The answer line when the user sent only a note: none of the options fit. */
export const DECISION_NO_PICK = 'None of these';
/** What a text card's "Nothing to add" sends as its answer. */
export const DECISION_NOTHING_TO_ADD = 'Nothing to add';

const DECISION_TAG = '[Decision] ';
const ANSWER_TAG = '[Answer] ';
const TICKED_TAG = '[Ticked] ';

/** The turn a tick becomes: the item, and what is left on the list. */
export function formatTickTurn(title: string, item: string, left: number): string {
  return `${TICKED_TAG}${item}\n${left === 0 ? 'All done on' : `${left} left on`}: ${title}`;
}

/** The turn a note on a to-do card becomes; the card stays open, which the open-cards reminder says. */
export function formatTodoReplyTurn(
  card: Pick<DecisionView, 'title' | 'context'>,
  note: string,
): string {
  const lines = [`${ANSWER_TAG}${card.title}`];
  if (card.context) lines.push(`Context:\n${card.context}`);
  lines.push(`Reply: ${note.trim()}`);
  return lines.join('\n');
}

/**
 * The user turn an answer becomes. It restates the whole card (context, options, the draft as
 * approved) ahead of the user's answer, so it stands alone after the agent's context is compacted.
 */
export function formatDecisionTurn(
  card: Pick<DecisionView, 'kind' | 'title' | 'draft' | 'context' | 'options' | 'questions'>,
  a: DecisionAction,
): string {
  const note = a.note?.trim() ?? '';
  const lines: string[] = [];
  if (card.context) lines.push(`Context:\n${card.context}`);
  if (card.kind === 'answer') {
    return [`${ANSWER_TAG}${card.title}`, ...lines, `Reply: ${note}`].join('\n');
  }
  if (card.options?.length) lines.push(`Options: ${card.options.join(' | ')}`);
  if (card.draft) {
    const edited = a.draft !== undefined && a.draft !== card.draft.text;
    lines.push(
      `Draft (${edited ? 'edited' : 'as written'}) - ${card.draft.label}:\n${edited ? a.draft : card.draft.text}`,
    );
  }
  if (card.kind === 'form') {
    lines.push(...formTurnLines(card.questions ?? [], a.form ?? []));
    if (note !== '') lines.push(`Note: ${note}`);
    return [`${DECISION_TAG}${card.title}`, ...lines].join('\n');
  }
  const picks = a.picks ?? [];
  const answer =
    card.kind === 'text'
      ? (a.text ?? '').trim()
      : picks.length === 0
        ? DECISION_NO_PICK
        : picks.join(', ');
  lines.push(`Answer: ${answer}`);
  if (note !== '') lines.push(`Note: ${note}`);
  return [`${DECISION_TAG}${card.title}`, ...lines].join('\n');
}

export interface DecisionRecord {
  kind: 'decision' | 'answer' | 'ticked';
  title: string;
  answer: string | null;
  draft: string | null;
  note: string | null;
  /** A form card's questions with what was answered to each. */
  form?: FormRecordAnswer[];
}

/** Read an answer turn back for drawing, or null when `text` is not one. */
export function parseDecisionTurn(text: string): DecisionRecord | null {
  if (text.startsWith(TICKED_TAG)) {
    const [item, left] = text.slice(TICKED_TAG.length).split('\n');
    return left === undefined
      ? null
      : { kind: 'ticked', title: item!, answer: left, draft: null, note: null };
  }
  const isAnswer = text.startsWith(ANSWER_TAG);
  if (!isAnswer && !text.startsWith(DECISION_TAG)) return null;
  const nl = text.indexOf('\n');
  if (nl === -1) return null;
  const title = text.slice((isAnswer ? ANSWER_TAG : DECISION_TAG).length, nl);
  const rest = text.slice(nl + 1);
  // The restated card comes first; the user's part starts at the last answer line.
  const at = (tag: string): number => {
    const j = rest.lastIndexOf(`\n${tag}`);
    return j >= 0 ? j + 1 : rest.startsWith(tag) ? 0 : -1;
  };
  if (isAnswer) {
    const i = at('Reply: ');
    if (i === -1) return null;
    return { kind: 'answer', title, answer: null, draft: null, note: rest.slice(i + 7) };
  }
  const i = at('Answer: ');
  if (i === -1) return parseFormTurn(title, rest);
  const card = rest.slice(0, i);
  const m = /^Answer: ([\s\S]*?)(?:\nDraft \(edited\):\n([\s\S]*?))?(?:\nNote: ([\s\S]*))?$/.exec(
    rest.slice(i),
  );
  if (!m) return null;
  // Older turns put an edited draft after the answer; newer ones restate it with the card.
  const restated = /(?:^|\n)Draft \((?:edited|as written)\)(?: - [^\n]*)?:\n([\s\S]*?)\n?$/.exec(
    card,
  );
  return {
    kind: 'decision',
    title,
    answer: m[1]!,
    draft: m[2] ?? restated?.[1] ?? null,
    note: m[3] ?? null,
  };
}

/** A form card's turn read back: its questions and answers, and the note when one was sent. */
function parseFormTurn(title: string, rest: string): DecisionRecord | null {
  const read = parseFormLines(rest);
  return read === null
    ? null
    : { kind: 'decision', title, answer: null, draft: null, note: read.note, form: read.form };
}

/** The notice line a card settled without a turn leaves (spec/09 § `patch_decide`). */
export function decisionNoticeText(
  status: Exclude<DecisionStatus, 'open' | 'answered'>,
  title: string,
): string {
  const verb = { acknowledged: 'Acknowledged', dismissed: 'Dismissed', withdrawn: 'Withdrawn' }[
    status
  ];
  return `${verb}: ${title}`;
}

/**
 * The features an agent may offer to switch on (spec/09 § Offering a feature that is off): the
 * account setting Turn on writes, and the card the user is shown.
 */
export const FEATURE_OFFERS = {
  agentCalls: { setting: 'agentsCanCall', title: 'Let agents call you?' },
} as const;
export type FeatureOffer = keyof typeof FEATURE_OFFERS;
export const FEATURE_OFFER_KEYS = Object.keys(FEATURE_OFFERS) as [FeatureOffer, ...FeatureOffer[]];
/** The labels an offer card's two buttons carry. */
export const OFFER_LABELS: [string, string] = ['Turn on', 'Not now'];

/** Whether settling an offer card with `a` switches its feature on. */
export function offerAccepted(
  card: Pick<DecisionView, 'offer' | 'labels'>,
  a: DecisionAction,
): boolean {
  return (
    card.offer !== undefined &&
    a.action === 'answer' &&
    (a.picks ?? [])[0] === decisionLabels(card)[0]
  );
}
