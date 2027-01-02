// What a voice-only app may answer (spec/07 § Voice-only app → What its credential can do). It may allow or deny one
// plain card of the chat it is calling, and answer that chat's agent's question: nothing else. Judged here, on the
// server, when the answer arrives, never by what the app chose to show.

import type { ChatPermissionResponseEvent } from '@patch/wire';
import type { Approvals } from './approvals.js';
import type { HostCards } from './host-cards.js';

/** The fields of an answer a voice-only app may send. The rest belong to the host's echo, to a person's app or to a level. */
const ALLOWED = new Set(['type', 'requestId', 'chatId', 'approve', 'decision', 'editedNewString']);

/** `null`: the answer may go on to the host. Otherwise why not, in words for the person and the log. */
export type VoiceAnswerVerdict = null | { refused: string; why: string };

export type VoiceAnswers = (
  answer: ChatPermissionResponseEvent,
  surfaceId: string,
) => VoiceAnswerVerdict;

/** Shown on the call screen as well as sent back: a request that needs the Patch app says so. */
export const ANSWER_IN_PATCH = 'Answer this in Patch.';

export function voiceAnswers(deps: {
  /** The chats this surface holds a live call on, now. */
  heldBy: (surfaceId: string) => ReadonlySet<string>;
  approvals: Pick<Approvals, 'has'>;
  hostCards: Pick<HostCards, 'chatOf' | 'requestOf' | 'isQuestion'>;
}): VoiceAnswers {
  const { heldBy, approvals, hostCards } = deps;
  return (answer, surfaceId) => {
    const refuse = (why: string, refused = ANSWER_IN_PATCH): VoiceAnswerVerdict => ({
      refused,
      why,
    });
    const { chatId, requestId } = answer;
    if (chatId === undefined) return refuse('no chat named');
    if (!heldBy(surfaceId).has(chatId)) {
      return refuse('no live call on that chat', 'This call is not on that chat.');
    }
    // The chat the host showed the card for, not the one the app says.
    if (hostCards.chatOf(requestId) !== chatId) return refuse('not a request of that chat');
    // A request Patch holds and a card that is for anything but a tool or a question (a folder, the screen) are a
    // person's, whatever the words on it.
    if (approvals.has(requestId)) return refuse('a request for agent access');
    if (hostCards.requestOf(requestId) !== undefined) return refuse('a request of Patch itself');
    const extra = Object.keys(answer).filter((key) => !ALLOWED.has(key));
    if (extra.length > 0)
      return refuse(`fields a voice-only app may not send: ${extra.join(', ')}`);
    const decision = answer.decision ?? (answer.approve ? 'approve' : 'deny');
    if (decision === 'deny') {
      return answer.approve ? refuse('a denial that says approve') : null;
    }
    if (decision === 'approve') {
      return answer.approve ? null : refuse('an approval that says deny');
    }
    // A chosen answer to the agent's question. On any other card it would put words of its own in a file or a command.
    if (decision === 'approve_with_edits') {
      if (!hostCards.isQuestion(requestId)) return refuse('an edit to a card that is no question');
      return answer.approve && typeof answer.editedNewString === 'string'
        ? null
        : refuse('an answer with no choices');
    }
    // `approve_with_session_allow`: allow from now on.
    return refuse('an answer that allows from now on');
  };
}
