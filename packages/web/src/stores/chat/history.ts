import type { StoppedBy, TurnEndCause } from '@patch/wire';
import { editTimeline, noteTurnEnds } from '@patch/wire/rows';
import type { ChatEventEntry } from './types.js';

interface Slice {
  timelines: Record<string, ChatEventEntry[]>;
  replaying: Record<string, true>;
}

export interface HistoryState {
  /** Chats whose transcript has been asked for and not yet fully delivered. */
  replaying: Record<string, true>;
  setReplaying(chatId: string, on: boolean): void;
  /** Nothing in flight any more: the socket that carried the asks is gone. */
  clearReplaying(): void;
  /** Drop a chat's transcript because the track changed; the host's replay is the authority. */
  clearTimeline(chatId: string): void;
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

export const emptyHistory = (): Pick<HistoryState, 'replaying'> => ({ replaying: {} });

export function historyActions(
  set: (fn: (s: Slice) => Partial<Slice>) => void,
  get: () => Slice,
): Omit<HistoryState, 'replaying'> {
  return {
    setReplaying: (chatId, on) =>
      set((s) => {
        if ((s.replaying[chatId] === true) === on) return s;
        const next = { ...s.replaying };
        if (on) next[chatId] = true;
        else delete next[chatId];
        return { replaying: next };
      }),
    clearReplaying() {
      set((s) => (Object.keys(s.replaying).length === 0 ? s : { replaying: {} }));
    },
    clearTimeline(chatId) {
      set((s) => ({ timelines: { ...s.timelines, [chatId]: [] } }));
    },
    noteHistoryTurnEnds(chatId, ends) {
      const held = get().timelines[chatId] ?? [];
      set((s) => ({
        timelines: { ...s.timelines, [chatId]: editTimeline(held, (r) => noteTurnEnds(r, ends)) },
      }));
    },
  };
}
