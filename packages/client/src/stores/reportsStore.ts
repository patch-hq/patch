// The open reports as the server last said them (spec/01 § Reports). Server-owned: this store
// holds `reports.state` and never edits the list itself, except to take a report off screen the
// moment the user marks it done; a Done the server refuses puts it back.

import { createAccountStore } from './accountStore.js';
import type { ReportView, ReportsStateEvent } from '@patch/wire';
import { api } from '../rest/endpoints/index.js';

interface ReportsState {
  open: ReportView[];
  /** Set when the server could not read a report file; it names the file. */
  loadError: string | null;
  /** True once the first `reports.state` has landed. */
  loaded: boolean;
  /** Reports marked done here whose Done the server has not answered yet. */
  leaving: Record<string, true>;
  apply(event: ReportsStateEvent): void;
  /** Done on one report: off screen at once, back with the error if the server refuses. */
  markDone(id: string): Promise<void>;
  /** Done on every open report of a chat: its Inbox card was handled. Same rules as `markDone`. */
  markChatDone(chatId: string): Promise<void>;
  _reset(): void;
}

const initial = { open: [], loadError: null, loaded: false, leaving: {} };

export const useReportsStore = createAccountStore<ReportsState>((set, get) => ({
  ...initial,
  // A report the server no longer lists as open has left for good: stop holding it back.
  apply: (event) =>
    set((s) => ({
      open: event.open,
      loadError: event.loadError ?? null,
      loaded: true,
      leaving: Object.fromEntries(
        Object.keys(s.leaving)
          .filter((id) => event.open.some((r) => r.id === id))
          .map((id) => [id, true as const]),
      ),
    })),
  // Held back until `reports.state` drops it, so an answer that beats the broadcast cannot flash it back.
  markDone: (id) => leave([id], () => api.markReportDone(id)),
  markChatDone: async (chatId) => {
    const ids = get()
      .open.filter((r) => r.chatId === chatId)
      .map((r) => r.id);
    if (ids.length > 0) await leave(ids, () => api.markChatReportsDone(chatId));
  },
  _reset: () => set(initial),
}));

/** Take reports off screen while `ask` tells the server; a refusal puts them back and rethrows. */
async function leave(ids: string[], ask: () => Promise<unknown>): Promise<void> {
  useReportsStore.setState((s) => ({
    leaving: { ...s.leaving, ...Object.fromEntries(ids.map((id) => [id, true as const])) },
  }));
  try {
    await ask();
  } catch (err) {
    useReportsStore.setState((s) => ({
      leaving: Object.fromEntries(Object.entries(s.leaving).filter(([id]) => !ids.includes(id))),
    }));
    throw err;
  }
}

/** The open reports still on screen, newest first. */
export function visibleReports(s: Pick<ReportsState, 'open' | 'leaving'>): ReportView[] {
  return s.open.filter((r) => !s.leaving[r.id]);
}
