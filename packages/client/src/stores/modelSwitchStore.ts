// A model switch lands on the chat's NEXT turn (spec/04 § Model). Until that
// message is sent the chat has not switched yet, so the transcript carries a
// "Switching to …" rule at its bottom. Held per chat on this surface only.

import { createAccountStore } from './accountStore.js';

export interface ModelSwitchMark {
  /** The model the chat was on when the first switch of this run was chosen. */
  from: string | null;
  to: string;
  /** User messages in the transcript when the switch was chosen. */
  userCount: number;
}

interface ModelSwitchState {
  marks: Record<string, ModelSwitchMark>;
  /** Choosing a model. Choosing the original again cancels the mark. */
  choose(chatId: string, current: string | null, to: string, userCount: number): void;
  clear(chatId: string): void;
}

export const useModelSwitchStore = createAccountStore<ModelSwitchState>((set) => ({
  marks: {},
  choose(chatId, current, to, userCount) {
    set((s) => {
      const from = s.marks[chatId] !== undefined ? s.marks[chatId]!.from : current;
      const marks = { ...s.marks };
      if (from === to) delete marks[chatId];
      else marks[chatId] = { from, to, userCount };
      return { marks };
    });
  },
  clear(chatId) {
    set((s) => {
      if (s.marks[chatId] === undefined) return s;
      const marks = { ...s.marks };
      delete marks[chatId];
      return { marks };
    });
  },
}));
