// The `/api/settings` payload the Settings tab draws from (spec/14 § `/settings`
// details — the same call web's Settings page polls).
//
// One store rather than a fetch per section, because several sections read the
// same response (Linked devices and every account-wide preference) and they
// must agree with each other.
//
// NO FALLBACK: until the server has answered, `data` is null and the sections
// that need it say so; a failed read is kept verbatim in `error` for them to
// show. There is no seeded "default" set of preferences standing in for the
// account's real ones.

import type { AccountPreferences, SettingsResponse, SharedState } from '@patch/client';
import { create } from 'zustand';
import {
  withDisplayLabels,
  type ExperimentalFeatureKey,
  type PromptOverridesPatch,
} from '@patch/wire';
import { api } from '../api/rest';

interface SettingsState {
  data: SettingsResponse | null;
  /** The last load's failure, verbatim. Cleared by the next successful load. */
  error: string | null;
  /** Fetch `/api/settings`. Never rejects — a failure lands in `error`. */
  load(): Promise<void>;
  /**
   * Write a partial preferences update and settle on the server's answer.
   * Rejects on failure so the control that asked can report it.
   */
  updatePreferences(patch: Partial<AccountPreferences>): Promise<void>;
  /**
   * Save or delete prompts (a merge by id, `null` deletes). Rejects when the server refuses
   * (`invalid_prompt`) or did not commit what was asked.
   */
  updatePrompts(patch: PromptOverridesPatch): Promise<void>;
  /**
   * Take a committed shared state (spec/01 § Settings) — a write's answer or a
   * `settings.changed` push. A state older than the one held is ignored.
   */
  applyShared(state: SharedState): void;
  _reset(): void;
}

/** A read that has not answered by now is a failure, not a spinner forever. */
const SETTINGS_TIMEOUT_MS = 10_000;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  data: null,
  error: null,
  async load() {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SETTINGS_TIMEOUT_MS);
    try {
      const data = await api.settings(ctrl.signal);
      if (!data.preferences) throw new Error('server returned no account preferences');
      // A read can race a push; keep a newer shared state than it carries
      // (the same rule as applyShared).
      const current = get().data;
      const stale = current?.shared && data.shared && current.shared.version > data.shared.version;
      // Account labels are shown by their agreed names (spec/10 § Naming).
      const shown = data.shared
        ? { ...data, shared: { ...data.shared, secrets: withDisplayLabels(data.shared.secrets) } }
        : data;
      set({
        data: stale
          ? { ...shown, preferences: current.preferences, shared: current.shared }
          : shown,
        error: null,
      });
    } catch (e) {
      set({
        error: ctrl.signal.aborted
          ? `no answer from the server after ${SETTINGS_TIMEOUT_MS / 1000}s`
          : (e as Error).message,
      });
    } finally {
      clearTimeout(timer);
    }
  },
  async updatePreferences(patch) {
    const { preferences } = await api.setPreferences(patch);
    const current = get().data;
    if (current) set({ data: { ...current, preferences } });
  },
  async updatePrompts(patch) {
    const { preferences } = await api.setPreferences({ promptOverrides: patch });
    // NO FALLBACK: a prompt the server did not commit as asked is a failure, not a success.
    for (const [id, want] of Object.entries(patch)) {
      const got = preferences.promptOverrides[id];
      if (want === null ? got !== undefined : got !== undefined && got.text !== want.text) {
        throw new Error(`the server did not save ${id}`);
      }
    }
    const current = get().data;
    if (current) set({ data: { ...current, preferences } });
  },
  applyShared(state) {
    const current = get().data;
    if (!current) return;
    if (current.shared && current.shared.version > state.version) return;
    const { settings, ...raw } = state;
    set({
      data: {
        ...current,
        preferences: settings,
        shared: { ...raw, secrets: withDisplayLabels(raw.secrets) },
      },
    });
  },
  _reset() {
    set({ data: null, error: null });
  },
}));

/**
 * Whether one experimental feature is on. Not a seeded default: until the
 * server has answered this is false, which is also what an account that never
 * switched it on has.
 */
export function useExperimental(key: ExperimentalFeatureKey): boolean {
  return useSettingsStore((s) => s.data?.preferences[key] === true);
}

/** Whether the Triage screen is on: its own switch, false until the server has answered. */
export function useExperimentalTriage(): boolean {
  return useSettingsStore((s) => s.data?.preferences.experimentalTriage === true);
}
