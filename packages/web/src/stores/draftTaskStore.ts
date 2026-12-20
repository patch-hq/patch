// Which task each new-chat draft was started from. Kept on this device with the draft.

import { create } from 'zustand';

const DRAFT_TASK_KEY = 'patch.newchat.task';

function load(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DRAFT_TASK_KEY) ?? '{}');
    if (typeof raw !== 'object' || raw === null) return {};
    return Object.fromEntries(
      Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  } catch {
    // Unreadable is a first run: this is only which task a draft was started from.
    return {};
  }
}

interface DraftTaskState {
  draftTask: Record<string, string>;
  setDraftTask(draftId: string, taskId: string | null): void;
}

export const useDraftTaskStore = create<DraftTaskState>((set, get) => ({
  draftTask: load(),
  setDraftTask(draftId, taskId) {
    const next = { ...get().draftTask };
    if (taskId === null) delete next[draftId];
    else next[draftId] = taskId;
    set({ draftTask: next });
    localStorage.setItem(DRAFT_TASK_KEY, JSON.stringify(next));
  },
}));
