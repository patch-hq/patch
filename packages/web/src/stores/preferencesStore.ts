// Account-wide preferences (spec/14 § `/settings` details — Manager).
//
// These live on the server, because the Manager watch loop that acts on them
// runs there. The surface caches them for the two places that need them
// without an await: the Settings page's controls, and the address word a quiet
// voice call carries into its own audio session (spec/07 § Session modes).
//
// NO FALLBACK on a failed load: `loaded` stays false and the error is surfaced
// by whoever asked, rather than a made-up set of preferences being presented as
// the account's.

import type { AccountPreferences, SharedState } from '@patch/client';
import { create } from 'zustand';
import {
  DEFAULT_SHARED_SETTINGS,
  type ExperimentalFeatureKey,
  type PromptOverridesPatch,
  ACCOUNT_PROVIDERS,
  modelAccountConnected,
  withDisplayLabels,
  whenReached,
} from '@patch/wire';
import { setAutoUpdateHosts } from '../lib/autoUpdatePref.js';
import { api } from '../api/rest.js';

/** What the server uses when the account has never set anything. */
export const DEFAULT_PREFERENCES: AccountPreferences = DEFAULT_SHARED_SETTINGS;

interface PreferencesState {
  preferences: AccountPreferences;
  loaded: boolean;
  /**
   * The rest of the shared state (spec/01 § Settings): the accounts and keys as
   * a surface may see them, and which version each host runs. Null until loaded.
   */
  shared: Omit<SharedState, 'settings'> | null;
  set(preferences: AccountPreferences): void;
  /** Take a committed shared state — a write's answer or a `settings.changed`. */
  apply(state: SharedState): void;
  /** Fetch from the server. Rejects on failure — the caller surfaces it. */
  load(): Promise<void>;
  /** Write a partial update through to the server and settle on its answer. */
  update(patch: Partial<AccountPreferences>): Promise<void>;
  /** Save or delete prompts: a merge by id, `null` deletes. Settles on the server's committed state. */
  updatePrompts(patch: PromptOverridesPatch): Promise<void>;
}

/**
 * Same value regardless of object key order: the server re-emits an object in
 * its schema's key order, so a nested setting (voiceAgent) sent in another
 * order is still the one that was saved. An absent key equals an undefined one.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameValue(v, b[i]))
    );
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
    return [...keys].every((k) => sameValue(ao[k], bo[k]));
  }
  return a === b;
}

/** Account labels as shown: the agreed names (spec/10 § Naming), the stored ones untouched. */
function showAgreedNames<S extends { secrets: Parameters<typeof withDisplayLabels>[0] }>(
  shared: S,
): S {
  return { ...shared, secrets: withDisplayLabels(shared.secrets) };
}

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  preferences: DEFAULT_PREFERENCES,
  loaded: false,
  shared: null,
  set(preferences) {
    set({ preferences, loaded: true });
  },
  apply(state) {
    const { settings, ...raw } = state;
    const shared = showAgreedNames(raw);
    // A reply can race a push; the higher version is the later state.
    const current = get().shared;
    if (current !== null && current.version > shared.version) return;
    set({ preferences: settings, shared, loaded: true });
  },
  async load() {
    const settings = await whenReached(() => api.settings());
    // NO FALLBACK, and no half-loaded state either: a response without them is
    // a server that does not serve preferences, which is worth saying out loud
    // rather than storing `undefined` as though it were the account's answer.
    if (!settings.preferences) throw new Error('server returned no account preferences');
    // A read can race a push, as a reply can (see apply).
    const current = get().shared;
    if (current !== null && settings.shared && current.version > settings.shared.version) {
      set({ loaded: true });
      return;
    }
    set({
      preferences: settings.preferences,
      ...(settings.shared ? { shared: showAgreedNames(settings.shared) } : {}),
      loaded: true,
    });
  },
  async update(patch) {
    const { preferences } = await api.setPreferences(patch);
    // NO FALLBACK: a save the server did not commit as asked is a failure, not a success.
    for (const [key, want] of Object.entries(patch)) {
      const got = (preferences as unknown as Record<string, unknown>)[key];
      if (!sameValue(got, want)) {
        throw new Error(`the server did not save ${key}`);
      }
    }
    set({ preferences, loaded: true });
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
    set({ preferences, loaded: true });
  },
}));

/**
 * The address word a quiet call gates utterances on. Returns null until the
 * preferences have actually loaded, so the session carries nothing rather than
 * a guess the host would then enforce.
 */
export function addressWordOrNull(): string | null {
  const { preferences, loaded } = usePreferencesStore.getState();
  return loaded ? preferences.addressWord : null;
}

/**
 * Whether a chat on `model` has a connected provider account to run on. The
 * accounts are the server's, shared by every host (spec/10), so this never
 * names a host. `null` until the shared state has loaded: not known yet is
 * not "signed out". A provider with no accounts (a local endpoint) has nothing
 * to sign in to, so it is never signed out.
 */
export function providerConnectedForModel(
  shared: PreferencesState['shared'],
  model?: string | null,
): boolean | null {
  const secrets = shared?.secrets;
  if (!secrets) return null;
  return modelAccountConnected(secrets, model);
}

/** Any provider at all connected, for any model. `null` until loaded. */
export function anyProviderConnected(shared: PreferencesState['shared']): boolean | null {
  const secrets = shared?.secrets;
  if (!secrets) return null;
  return ACCOUNT_PROVIDERS.some((p) => secrets[p.accountsKey].some((a) => a.connected));
}

usePreferencesStore.subscribe((s) => setAutoUpdateHosts(s.preferences.autoUpdateHosts));

/** Whether one experimental feature is on. Each has its own switch in Settings → Experimental features. */
export function useExperimental(key: ExperimentalFeatureKey): boolean {
  return usePreferencesStore((s) => s.preferences[key]);
}
