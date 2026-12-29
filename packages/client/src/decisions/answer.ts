// Answering a decision card from a surface (spec/09 § `patch_decide`): the cards to show, and the one way an answer is sent.

import { useMemo } from 'react';
import {
  DECISION_ANSWERS_PROTOCOL,
  decisionAnswer,
  decisionTurnText,
  type DecisionAnswer,
  type DecisionTyped,
  type DecisionView,
} from '@patch/wire';
import { phaseOf, type OutboxFile } from '@patch/outbox';
import { useChatStore } from '../chat/store.js';
import { useOutboxVersion, useQueueStats } from '../changes/hooks.js';
import { outbox, sendTurn } from '../delivery/outbox.js';
import { sendRefused } from '../lib/storageRefused.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { answerWords } from './answerWords.js';
import { useDeckStore, type Deck } from './deck.js';

/** What failed when a request of the card's own did not go, for `errorCopy.failed`. */
export const SETTLE_VERB = { tick: 'update', dismiss: 'remove', answer: 'send' } as const;

/** What of a transcript entry says it answers a card: still unconfirmed, with the sender's id. */
interface Held {
  localId?: string | undefined;
  answers?: DecisionAnswer | undefined;
  /** The chat refused it. */
  refused?: unknown;
}

/**
 * The cards to show: the open ones, less those an answer has been sent for that the host has not yet settled. That is an
 * unconfirmed message in the transcript (this surface's own echo, or the server's `chat.queued` for another's), unless it
 * did not go, refused by the chat or given up by the outbox: its words and its reason are on the message, and the card is back.
 */
export function visibleCards(
  open: readonly DecisionView[],
  timeline: readonly Held[],
  notSent: (localId: string) => boolean,
): DecisionView[] {
  if (open.length === 0) return [];
  const answered = new Set(
    timeline.flatMap((e) =>
      e.answers !== undefined &&
      e.localId !== undefined &&
      e.refused === undefined &&
      !notSent(e.localId)
        ? [e.answers.decisionId]
        : [],
    ),
  );
  return open.filter((c) => !answered.has(c.id));
}

const stuck = (chatId: string) => (localId: string) => {
  const entry = outbox.get(chatId, localId);
  return entry !== undefined && phaseOf(entry) === 'notSent';
};

/** The cards to show for a chat, now. */
export function shownCards(chatId: string): DecisionView[] {
  const { chats, timelines } = useChatStore.getState();
  return visibleCards(chats[chatId]?.decisions ?? [], timelines[chatId] ?? [], stuck(chatId));
}

/** The cards to show for a chat, kept up to date as the host, the transcript and the outbox change. */
export function useShownCards(chatId: string): DecisionView[] {
  const open = useChatStore((s) => s.chats[chatId]?.decisions);
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const sent = useOutboxVersion();
  // An hour with no word turns an answer to not sent; the stats re-read at that moment.
  const stats = useQueueStats();
  return useMemo(
    () => visibleCards(open ?? [], timeline ?? [], stuck(chatId)),
    [chatId, open, timeline, sent, stats],
  );
}

/**
 * What a message reads as. An answer the host has not settled reads as the turn it will become, from the card it names;
 * with that card gone (settled elsewhere) it reads as what was picked and typed.
 */
export function useTurnText(
  chatId: string,
  { content = '', answers }: { content?: string; answers?: DecisionAnswer },
): string {
  const card = useChatStore((s) =>
    answers ? s.chats[chatId]?.decisions?.find((c) => c.id === answers.decisionId) : undefined,
  );
  if (!answers) return content;
  if (card) return decisionTurnText(card, answers, content);
  return answerWords(answers, content);
}

/** The card up in a deck: the one it names, or the first shown when that one has gone from the list. */
export function currentCard(
  deck: Deck | undefined,
  shown: readonly DecisionView[],
): DecisionView | undefined {
  return shown.find((c) => c.id === deck?.currentId) ?? shown[0];
}

/**
 * Send `typed` as the answer to `card` through the outbox, as any message goes: it is kept, uploaded, retried and
 * confirmed in turn, and the deck moves on to the next card. Whether Send is allowed is `decisionAnswer(card, typed).ok`,
 * so asking is the caller's; this throws when it was not asked. Resolves with the message's id, or null when it could
 * not be stored (said already).
 */
export async function sendDecisionAnswer(
  chatId: string,
  card: DecisionView,
  typed: Omit<DecisionTyped, 'attached'>,
  files: readonly OutboxFile[] = [],
): Promise<string | null> {
  const result = decisionAnswer(card, { ...typed, attached: files.length > 0 });
  if (!result.ok) throw new Error(result.problem);
  // An older server would pass the words on as a plain message and leave the card open.
  const server = usePresenceStore.getState().serverProtocol;
  if (server !== null && server < DECISION_ANSWERS_PROTOCOL) {
    sendRefused(new Error('Your Patch server is too old to take this answer. Update the server.'));
    return null;
  }
  const localId = await sendTurn({
    chatId,
    text: result.message,
    files: [...files],
    answers: result.answers,
  });
  if (localId !== null) useDeckStore.getState().answered(chatId, shownCards(chatId));
  return localId;
}
