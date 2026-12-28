import { z } from 'zod';
import { oneShotRun, type OneShotCall } from './oneShotText.js';

const Answer = z.object({ answer: z.string().nullable() });

const ANSWER_SCHEMA = {
  type: 'object',
  properties: { answer: { type: ['string', 'null'] } },
  required: ['answer'],
  additionalProperties: false,
};

export interface ShortAnswerCall extends Omit<
  OneShotCall,
  'answerSchema' | 'abortController' | 'profile' | 'errorFallback'
> {
  /** What the answer is, for the errors: "chat title". */
  what: string;
  /** The answer is one line of at most this many characters. */
  maxLength: number;
}

/**
 * One line of text from a small job: a name, a label, a rule. The model fills
 * in a fixed field, or says null for "no answer", so what it says around the
 * answer can never be taken for one. Anything else throws: an answer that does
 * not fit is refused, never trimmed into something that looks right.
 */
export async function shortAnswer({
  what,
  maxLength,
  ...call
}: ShortAnswerCall): Promise<string | null> {
  const abortController = new AbortController();
  let given: unknown;
  for await (const env of oneShotRun({
    ...call,
    abortController,
    answerSchema: ANSWER_SCHEMA,
    errorFallback: `${what}: the model run failed without saying why`,
  })) {
    if (env.structured !== undefined) given = env.structured;
  }
  if (given === undefined && abortController.signal.aborted)
    throw new Error(`${what}: no answer within ${call.timeoutMs / 1000}s`);
  const parsed = Answer.safeParse(given);
  if (!parsed.success) throw new Error(`${what}: the model did not fill in the answer field`);
  const answer = parsed.data.answer?.trim();
  if (!answer) return null;
  if (answer.includes('\n') || answer.length > maxLength)
    throw new Error(`${what}: the answer is not one line of at most ${maxLength} characters`);
  return answer;
}
