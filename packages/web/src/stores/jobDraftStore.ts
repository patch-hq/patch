// A job form's unsaved edits, kept when the user moves off the job tab and
// shared by the editor and the prompt tab (spec/14 § Jobs view — Unsaved changes).
//
// LOCAL ONLY, keyed by job id (`new` for the unsaved new-job form). Only the
// edits are stored: the loaded job (`base`) is read again from the jobs query
// cache, so a stored draft can never hold a stale copy of the job it edits.
//
// NO FALLBACK: corrupt or absent storage yields no draft; a failed write is
// surfaced as an error toast rather than swallowed.

import { create } from 'zustand';
import { errorCopy } from '@patch/wire';
import { useUiStore } from './uiStore.js';
import { blankForm, type JobDraft } from '@patch/client';

const STORAGE_KEY = 'patch.job-drafts.v2';

export type JobEdits = Omit<JobDraft, 'base'>;

function loadCache(): Record<string, JobEdits> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    // A draft kept before the form remembered its choices has none to remember.
    return Object.fromEntries(
      Object.entries(parsed as Record<string, JobEdits>).map(([id, d]) => [
        id,
        { ...d, form: d.form ?? blankForm() },
      ]),
    );
  } catch {
    return {};
  }
}

function persist(drafts: Record<string, JobEdits>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.title('draftNotSaved'), { detail: err as Error });
  }
}

interface JobDraftStore {
  drafts: Record<string, JobEdits>;
  /** Keep a draft; its `base` is not stored. */
  set(jobId: string, draft: JobDraft): void;
  clear(jobId: string): void;
  /** Test seam — the store loads once at module init and outlives a render. */
  _reset(): void;
}

export const useJobDraftStore = create<JobDraftStore>((set, get) => ({
  drafts: loadCache(),

  set(jobId, draft) {
    const { base: _base, ...edits } = draft;
    const drafts = { ...get().drafts, [jobId]: edits };
    persist(drafts);
    set({ drafts });
  },

  clear(jobId) {
    if (!(jobId in get().drafts)) return;
    const { [jobId]: _gone, ...drafts } = get().drafts;
    persist(drafts);
    set({ drafts });
  },

  _reset() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Nothing to clear if storage is unavailable.
    }
    set({ drafts: {} });
  },
}));
