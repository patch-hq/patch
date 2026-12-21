import { joinAnswer, parseStoredAnswer, type AskQuestion } from '@patch/wire';

/** The label of the free-text escape hatch Claude Code always offers. */
export const QUESTION_OTHER_LABEL = 'Other';

/**
 * What the user has chosen on an open question card, by question text: the
 * option labels picked, whether `Other` is on, and its free text. `otherOn` is
 * separate from the text so an empty `Other` still counts as chosen.
 */
export interface QuestionPicks {
  picked: Record<string, string[]>;
  otherOn: Record<string, boolean>;
  otherText: Record<string, string>;
}

export const NO_PICKS: QuestionPicks = { picked: {}, otherOn: {}, otherText: {} };

/** Pick or unpick an option. A single-select question has one answer, so picking puts `Other` away. */
export function togglePick(
  picks: QuestionPicks,
  question: string,
  label: string,
  multiSelect: boolean,
): QuestionPicks {
  const current = picks.picked[question] ?? [];
  const next = current.includes(label)
    ? current.filter((l) => l !== label)
    : multiSelect
      ? [...current, label]
      : [label];
  return {
    ...picks,
    picked: { ...picks.picked, [question]: next },
    otherOn: multiSelect ? picks.otherOn : { ...picks.otherOn, [question]: false },
  };
}

/** Switch `Other` on or off. Single-select: `Other` is another radio, so turning it on clears the pick. */
export function toggleOther(
  picks: QuestionPicks,
  question: string,
  multiSelect: boolean,
): QuestionPicks {
  const on = picks.otherOn[question] !== true;
  return {
    ...picks,
    picked: on && !multiSelect ? { ...picks.picked, [question]: [] } : picks.picked,
    otherOn: { ...picks.otherOn, [question]: on },
  };
}

export function typeOther(picks: QuestionPicks, question: string, text: string): QuestionPicks {
  return { ...picks, otherText: { ...picks.otherText, [question]: text } };
}

/** The answer sent for one question; empty while it is unanswered. */
export function answerFor(question: AskQuestion, picks: QuestionPicks): string {
  const labels = picks.picked[question.question] ?? [];
  const on = picks.otherOn[question.question] === true;
  const free = on ? (picks.otherText[question.question] ?? '').trim() : '';
  // Single-select: `Other` is an option like any other, so choosing it with no
  // comment is a complete answer: it sends the label itself.
  if (on && free.length === 0 && question.multiSelect !== true) return QUESTION_OTHER_LABEL;
  return joinAnswer(free.length > 0 ? [...labels, free] : labels);
}

/** The answers to send: one per question answered, none for a question left blank. */
export function answersOf(
  questions: readonly AskQuestion[],
  picks: QuestionPicks,
): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const q of questions) {
    const answer = answerFor(q, picks);
    if (answer.length > 0) answers[q.question] = answer;
  }
  return answers;
}

/** The picks a resolved card shows, read back from the answers the host recorded. */
export function picksFromAnswers(
  stored: Readonly<Record<string, string>>,
  questions: readonly AskQuestion[],
): QuestionPicks {
  const out: QuestionPicks = { picked: {}, otherOn: {}, otherText: {} };
  for (const q of questions) {
    const answer = stored[q.question];
    if (answer === undefined) continue;
    const parsed = parseStoredAnswer(answer, q.options, q.multiSelect);
    out.picked[q.question] = parsed.picked;
    if (parsed.other !== null) {
      out.otherOn[q.question] = true;
      out.otherText[q.question] = parsed.other;
    }
  }
  return out;
}
