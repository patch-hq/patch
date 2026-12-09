// An answer the user sent to a question card that had already expired.
//
// The card resolves optimistically on Send; the host then denies it as expired,
// so the agent never receives it. Rather than lose what the user typed, the
// surface re-sends it as a normal chat message (the same path as the composer).
import { ASK_USER_QUESTION, parseAskUserQuestion } from './askUserQuestion.js';
import type { ChatEventEntry } from '../stores/chatStore.js';

/**
 * The message text for a late answer, or null when the entry is not a question
 * the user answered (still open, cancelled, already flagged as not received).
 */
export function lateAnswerMessage(entry: ChatEventEntry): string | null {
  if (entry.tool !== ASK_USER_QUESTION) return null;
  if (entry.permissionResolved !== 'approve' || entry.permissionCancelled) return null;
  const answers = entry.permissionAnswers;
  const questions = parseAskUserQuestion(entry.toolArgs);
  if (!answers || !questions) return null;
  const lines = questions
    .filter((q) => typeof answers[q.question] === 'string')
    .map((q) => `${q.question} ${answers[q.question]}`);
  if (lines.length === 0) return null;
  return `My answer to your question (it had timed out before I could send it):\n${lines.join('\n')}`;
}
