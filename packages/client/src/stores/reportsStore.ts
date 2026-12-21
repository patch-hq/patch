// The open reports as the server last said them (spec/01 § Reports). Server-owned: this store
// holds `reports.state` and never edits the list itself, except to take a report off screen the
// moment the user marks it done; a Done the server refuses puts it back.

import { create } from 'zustand';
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
  _reset(): void;
}

const initial = { open: [], loadError: null, loaded: false, leaving: {} };

export const useReportsStore = create<ReportsState>((set) => ({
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
  markDone: async (id) => {
    set((s) => ({ leaving: { ...s.leaving, [id]: true } }));
    try {
      await api.markReportDone(id);
    } catch (err) {
      set((s) => {
        const { [id]: _back, ...leaving } = s.leaving;
        return { leaving };
      });
      throw err;
    }
  },
  _reset: () => set(initial),
}));

/** The open reports still on screen, newest first. */
export function visibleReports(s: Pick<ReportsState, 'open' | 'leaving'>): ReportView[] {
  return s.open.filter((r) => !s.leaving[r.id]);
}

/** A chat's newest open report, or null: what its Triage card shows. */
export function openReportFor(
  s: Pick<ReportsState, 'open' | 'leaving'>,
  chatId: string,
): ReportView | null {
  return visibleReports(s).find((r) => r.chatId === chatId) ?? null;
}
