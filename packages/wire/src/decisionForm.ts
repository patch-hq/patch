// A `form` decision card (spec/09 § `patch_decide`): several questions on one card, each with its own kind of answer,
// answered together. The questions as the agent posts them, the answers a surface sends, the rules both ends check,
// and the lines the answers take in the agent's turn.

import { z } from 'zod';
import { openEnum } from './openEnum.js';

export const QUESTION_KINDS = ['yesno', 'choice', 'text', 'number'] as const;

export const FORM_LIMITS = {
  questions: 20,
  question: 200,
  options: { min: 2, max: 12, label: 80 },
  answer: 2000,
} as const;

/** The two answers a yes/no question offers. */
export const QUESTION_YESNO = ['Yes', 'No'] as const;
/** What the agent is told for an optional question left blank. */
export const QUESTION_SKIPPED = 'Skipped';

/** One question as the agent passes it. */
export const DecisionQuestion = z
  .object({
    kind: z.enum(QUESTION_KINDS),
    question: z
      .string()
      .min(1)
      .max(FORM_LIMITS.question)
      .refine((t) => !/[\r\n]/.test(t), 'a question is one line'),
    options: z
      .array(z.string().min(1).max(FORM_LIMITS.options.label))
      .min(FORM_LIMITS.options.min)
      .max(FORM_LIMITS.options.max)
      .optional(),
    multi: z.boolean().optional(),
    optional: z.boolean().optional(),
  })
  .strict()
  .superRefine((q, ctx) => {
    const bad = (message: string): void => {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    };
    if (q.kind === 'choice' && q.options === undefined) bad('a choice question needs options');
    if (q.kind !== 'choice' && q.options !== undefined)
      bad('options are only for a choice question');
    if (q.kind !== 'choice' && q.multi !== undefined) bad('multi is only for a choice question');
    if (q.options && new Set(q.options).size !== q.options.length) {
      bad('options must be different from each other');
    }
  });
export type DecisionQuestion = z.infer<typeof DecisionQuestion>;

export const DecisionQuestions = z.array(DecisionQuestion).min(1).max(FORM_LIMITS.questions);

/** A question as surfaces receive it: read only, so a newer host's kinds and limits do not refuse the frame. */
export const DecisionQuestionView = z.object({
  kind: openEnum([...QUESTION_KINDS]),
  question: z.string(),
  options: z.array(z.string()).optional(),
  multi: z.boolean().optional(),
  optional: z.boolean().optional(),
});
export type DecisionQuestionView = z.infer<typeof DecisionQuestionView>;

/** A form's answers, one per question in order: what was picked or typed, empty when left blank. */
export const FormAnswers = z
  .array(z.array(z.string().max(FORM_LIMITS.answer)).max(FORM_LIMITS.options.max))
  .max(FORM_LIMITS.questions);
export type FormAnswers = z.infer<typeof FormAnswers>;

const blank = (answer: readonly string[]): boolean => answer.every((a) => a.trim() === '');

const isNumber = (s: string): boolean => s.trim() !== '' && Number.isFinite(Number(s.trim()));

function questionProblem(q: DecisionQuestionView, answer: readonly string[]): string | null {
  if (blank(answer)) return q.optional ? null : `answer “${q.question}”`;
  switch (q.kind) {
    case 'yesno':
      return answer.length === 1 && (QUESTION_YESNO as readonly string[]).includes(answer[0]!)
        ? null
        : `answer yes or no to “${q.question}”`;
    case 'choice': {
      const options = q.options ?? [];
      if (!q.multi && answer.length > 1) return `pick one for “${q.question}”`;
      if (answer.some((a) => !options.includes(a)))
        return `pick from the options for “${q.question}”`;
      return new Set(answer).size === answer.length
        ? null
        : `pick each option once for “${q.question}”`;
    }
    case 'text':
      return answer.length === 1 ? null : `type one answer for “${q.question}”`;
    case 'number':
      return answer.length === 1 && isNumber(answer[0]!)
        ? null
        : `type a number for “${q.question}”`;
    default:
      return 'this card needs a newer app';
  }
}

/** Why `form` does not answer `questions`, or null when it does. */
export function formProblem(
  questions: readonly DecisionQuestionView[],
  form: readonly (readonly string[])[],
): string | null {
  if (form.length !== questions.length) return 'answer every question on the card';
  for (const [i, q] of questions.entries()) {
    const problem = questionProblem(q, form[i]!);
    if (problem !== null) return problem;
  }
  return null;
}

/** How many questions that need an answer still have none. */
export function formLeft(
  questions: readonly DecisionQuestionView[],
  form: readonly (readonly string[])[] | undefined,
): number {
  return questions.filter((q, i) => !q.optional && blank(form?.[i] ?? [])).length;
}

const ANSWERS_HEAD = 'Answers:';

/** The answers as the agent's turn puts them: each question, then what was given or Skipped. */
export function formTurnLines(
  questions: readonly DecisionQuestionView[],
  form: readonly (readonly string[])[],
): string[] {
  return [
    ANSWERS_HEAD,
    ...questions.flatMap((q, i) => {
      const given = (form[i] ?? []).map((a) => a.trim()).filter((a) => a !== '');
      return [`Q: ${q.question}`, `A: ${given.length > 0 ? given.join(', ') : QUESTION_SKIPPED}`];
    }),
  ];
}

export interface FormRecordAnswer {
  question: string;
  answer: string;
}

/** A turn's answers block (`formTurnLines`) read back, with the note sent after it; null when the turn has none. */
export function parseFormLines(
  text: string,
): { form: FormRecordAnswer[]; note: string | null } | null {
  const head = text.lastIndexOf(`\n${ANSWERS_HEAD}\n`);
  const start =
    head >= 0
      ? head + ANSWERS_HEAD.length + 2
      : text.startsWith(`${ANSWERS_HEAD}\n`)
        ? ANSWERS_HEAD.length + 1
        : -1;
  if (start === -1) return null;
  let block = text.slice(start);
  const noteAt = block.lastIndexOf('\nNote: ');
  const note = noteAt === -1 ? null : block.slice(noteAt + 7);
  if (noteAt !== -1) block = block.slice(0, noteAt);
  if (!block.startsWith('Q: ')) return null;
  const form: FormRecordAnswer[] = [];
  for (const pair of block.slice(3).split('\nQ: ')) {
    const at = pair.indexOf('\nA: ');
    if (at === -1) return null;
    form.push({ question: pair.slice(0, at), answer: pair.slice(at + 4) });
  }
  return { form, note };
}
