import { create } from 'zustand';

/** A model pick lands on the chat's next turn; until a message is sent the transcript says so. */
export interface ModelSwitchMark {
  /** The model the chat was on when the first pick of this run was made. */
  from: string | null;
  to: string;
  /** User messages in the transcript when the pick was made. */
  userCount: number;
}

interface ModelSwitchState {
  marks: Record<string, ModelSwitchMark>;
  /** Picking the original model again cancels the mark. */
  choose(chatId: string, current: string | null, to: string, userCount: number): void;
  clear(chatId: string): void;
}

export const useModelSwitchStore = create<ModelSwitchState>((set) => ({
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
