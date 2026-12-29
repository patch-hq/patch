import type { StoppedBy, TurnEndCause } from '@patch/wire';
import { editTimeline, noteTurnEnds } from '@patch/wire/rows';
import type { ChatEventEntry } from './types.js';

interface Slice {
  timelines: Record<string, ChatEventEntry[]>;
  replaying: Record<string, true>;
  answered: Record<string, true>;
  historyError: Record<string, string>;
}

export interface HistoryState {
  /** Chats whose first page of history the server has not yet answered. */
  replaying: Record<string, true>;
  /** Chats whose first page the server has answered: an empty transcript is then really empty. */
  answered: Record<string, true>;
  /** Why the server refused the first page, until it is asked again. */
  historyError: Record<string, string>;
  setReplaying(chatId: string, on: boolean): void;
  /** The server refused the history of `chatId`. */
  noteHistoryFailed(chatId: string, message: string): void;
  /** Nothing in flight any more: the socket that carried the asks is gone. */
  clearReplaying(): void;
  /**
   * Empty a chat's transcript. A restart (the track changed) also forgets that the first page was answered,
   * since the host's replay is the authority and until it lands the chat is not known to be empty.
   */
  clearTimeline(chatId: string, restart?: boolean): void;
  /** The transcripts of `chatIds` left memory: whether their first page was answered goes with them. */
  forgetAnswered(chatIds: readonly string[]): void;
  /** Turn ends a history page states, each drawn after the entry at its `seq`; ones already held are kept. */
  noteHistoryTurnEnds(
    chatId: string,
    ends: ReadonlyArray<{
      turnId: string;
      cause: TurnEndCause;
      stoppedBy?: StoppedBy;
      seq: number;
    }>,
  ): void;
}

export const emptyHistory = (): Pick<HistoryState, 'replaying' | 'answered' | 'historyError'> => ({
  replaying: {},
  answered: {},
  historyError: {},
});

export function historyActions(
  set: (fn: (s: Slice) => Partial<Slice>) => void,
  get: () => Slice,
): Omit<HistoryState, 'replaying' | 'answered' | 'historyError'> {
  return {
    setReplaying: (chatId, on) =>
      set((s) => {
        const asked = s.replaying[chatId] === true;
        // A page settles the chat whether or not this surface asked: the feed's own catch-up answers a
        // followed chat that no screen has opened, and an empty answer is then the chat's first page.
        if (!on && !asked)
          return s.answered[chatId] ? s : { answered: { ...s.answered, [chatId]: true } };
        if (asked === on) return s;
        const next = { ...s.replaying };
        if (on) next[chatId] = true;
        else delete next[chatId];
        if (!on) return { replaying: next, answered: { ...s.answered, [chatId]: true } };
        const { [chatId]: _asked, ...errors } = s.historyError;
        return { replaying: next, historyError: errors };
      }),
    noteHistoryFailed: (chatId, message) =>
      set((s) => {
        const { [chatId]: _held, ...answered } = s.answered;
        return { answered, historyError: { ...s.historyError, [chatId]: message } };
      }),
    clearReplaying() {
      set((s) => (Object.keys(s.replaying).length === 0 ? s : { replaying: {} }));
    },
    clearTimeline(chatId, restart = false) {
      set((s) => {
        const { [chatId]: _answered, ...answered } = s.answered;
        return { timelines: { ...s.timelines, [chatId]: [] }, ...(restart ? { answered } : {}) };
      });
    },
    forgetAnswered(chatIds) {
      set((s) => {
        const answered = { ...s.answered };
        for (const id of chatIds) delete answered[id];
        return { answered };
      });
    },
    noteHistoryTurnEnds(chatId, ends) {
      const held = get().timelines[chatId] ?? [];
      set((s) => ({
        timelines: { ...s.timelines, [chatId]: editTimeline(held, (r) => noteTurnEnds(r, ends)) },
      }));
    },
  };
}
