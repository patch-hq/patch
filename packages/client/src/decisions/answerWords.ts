import type { DecisionAnswer } from '@patch/wire';

/** An answer as plain words, for when its card is gone: what was picked, the edited draft and what was typed. */
export const answerWords = ({ picks, draft }: DecisionAnswer, typed: string): string =>
  [picks?.join(', '), draft, typed].filter(Boolean).join('\n\n');
