import type { DecisionAnswer } from '@patch/wire';

/** An answer as plain words, for when its card is gone: what was picked, the edited draft, a form's answers and what was typed. */
export const answerWords = ({ picks, draft, form }: DecisionAnswer, typed: string): string =>
  [picks?.join(', '), draft, form?.map((a) => a.join(', ')).join('\n'), typed]
    .filter(Boolean)
    .join('\n\n');
