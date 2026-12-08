// Which chat is being offered a drafted goal for "Snooze until complete" (spec/04 § Snooze).
// Its own module so the snooze logic can open the sheet without importing a component.

import { create } from 'zustand';

interface GoalDraftState {
  chatId: string | null;
  open(chatId: string): void;
  close(): void;
}

export const useSnoozeGoalDraftStore = create<GoalDraftState>((set) => ({
  chatId: null,
  open: (chatId) => set({ chatId }),
  close: () => set({ chatId: null }),
}));

export function showSnoozeGoalDraft(chatId: string): void {
  useSnoozeGoalDraftStore.getState().open(chatId);
}
