// The account's preferences and shared state (spec/14 § `/settings` details), mirrored from the server.
//
// They live on the server, because the Manager watch loop that acts on them runs there. The
// surface keeps the last answer it had in its own storage, so a cold start without the server
// still has the account's settings, and `settings.changed` keeps them current.
//
// `preferences` is null only on a device that has never heard the server's answer, and nothing
// reads a preference before then: surfaces render their screens behind the settings gate, and
// code outside a screen asks `requirePreferences()`, which throws.

import {
  FEATURE_OFFERS,
  type FeatureOffer,
  ACCOUNT_PROVIDERS,
  modelAccountConnected,
  withDisplayLabels,
  type ExperimentalFeatureKey,
  type PromptOverridesPatch,
} from '@patch/wire';
import { createAccountStore } from './accountStore.js';
import { platform, whenConfigured } from '../platform.js';
import { api } from '../rest/endpoints/index.js';
import type { AccountPreferences, SettingsResponse } from '../rest/endpoints/settings.js';
import type { SharedState } from '../rest/endpoints/types.js';

const STORAGE_KEY = 'patch.settings.last.v1';

/** The rest of the settings payload: this account, its linked devices and push, the daemon. */
export type SettingsDetails = Omit<SettingsResponse, 'preferences' | 'shared'>;

export interface PreferencesState {
  /** The last answer the server gave, kept across starts. Null only on a device that has never had one. */
  preferences: AccountPreferences | null;
  /** The accounts and keys as a surface may see them, and which version each host runs. Null until loaded. */
  shared: Omit<SharedState, 'settings'> | null;
  details: SettingsDetails | null;
  /** The last load's failure, verbatim. Cleared by the next successful load. */
  error: string | null;
  /** Take a committed shared state — a write's answer or a `settings.changed`. */
  apply(state: SharedState): void;
  /** The account is being left: drop its settings, here and in storage. */
  forget(): void;
  /** Fetch from the server. Never rejects: a failure lands in `error` and is toasted. */
  load(): Promise<void>;
  /** `load` in place of a read still out, whose late answer then writes nothing. */
  retry(): Promise<void>;
  /** Write a partial update through to the server and settle on its answer. Rejects on failure. */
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

type Stored = Pick<PreferencesState, 'preferences' | 'shared'>;

/** What the last session kept. A copy that cannot be read is said so and dropped: the live load replaces it. */
function readStored(): Stored | null {
  const { storage } = platform();
  const raw = storage.getString(STORAGE_KEY);
  if (raw === undefined) return null;
  try {
    const stored = JSON.parse(raw) as Partial<Stored> | null;
    if (!stored?.preferences) throw new Error('no preferences in it');
    return { preferences: stored.preferences, shared: stored.shared ?? null };
  } catch (e) {
    console.error('stored settings unreadable, dropped:', (e as Error).message);
    storage.remove(STORAGE_KEY);
    return null;
  }
}

let reading: Promise<void> | null = null;
/** The read whose answer counts: a replaced one writes nothing. */
let current: object | null = null;
/** Writes answered so far. A read issued before a write was answered carries the preferences from before it. */
let written = 0;

export const usePreferencesStore = createAccountStore<PreferencesState>((set, get) => ({
  preferences: null,
  shared: null,
  details: null,
  error: null,
  apply(state) {
    const { settings, ...raw } = state;
    const shared = showAgreedNames(raw);
    // A reply can race a push; the higher version is the later state.
    const current = get().shared;
    if (current !== null && current.version > shared.version) return;
    set({ preferences: settings, shared });
  },
  forget() {
    reading = current = null;
    set({ preferences: null, shared: null, details: null, error: null });
  },
  load() {
    // Overlapping callers share one read, so a greeting and an opened page make one request.
    if (reading !== null) return reading;
    const mine = {};
    current = mine;
    const read = (async () => {
      try {
        const writtenBefore = written;
        const { preferences, shared, ...details } = await api.settings();
        if (current !== mine) return;
        // A response without them is a server that does not serve preferences, which is worth
        // saying out loud rather than storing `undefined` as though it were the account's answer.
        if (!preferences) throw new Error('server returned no account preferences');
        // A read can race a push, as a reply can (see apply), and a write's own answer.
        const held = get().shared;
        const staleShared = held !== null && shared && held.version > shared.version;
        const stalePreferences = staleShared || written !== writtenBefore;
        set({
          details,
          error: null,
          ...(stalePreferences ? {} : { preferences }),
          ...(staleShared || !shared ? {} : { shared: showAgreedNames(shared) }),
        });
      } catch (e) {
        if (current === mine) set({ error: (e as Error).message });
      }
    })().finally(() => {
      if (current === mine) reading = null;
    });
    return (reading = read);
  },
  retry() {
    reading = null;
    set({ error: null });
    return get().load();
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
    written += 1;
    set({ preferences });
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
    written += 1;
    set({ preferences });
  },
}));

/** What the surface keeps, in step with what the store holds: read at start, written on every change. */
whenConfigured(() => {
  const stored = readStored();
  if (stored) usePreferencesStore.setState(stored);
  usePreferencesStore.subscribe((state, before) => {
    if (state.preferences === null) {
      platform().storage.remove(STORAGE_KEY);
      return;
    }
    if (state.preferences === before.preferences && state.shared === before.shared) return;
    platform().storage.set(
      STORAGE_KEY,
      JSON.stringify({ preferences: state.preferences, shared: state.shared }),
    );
  });
});

/**
 * Turn on, on an offer card (spec/09 § Offering a feature that is off): this surface's own
 * write of the account setting, made before the card is answered. A host cannot make it.
 */
export async function acceptOffer(offer: string): Promise<void> {
  const known = FEATURE_OFFERS[offer as FeatureOffer] as
    | (typeof FEATURE_OFFERS)[FeatureOffer]
    | undefined;
  if (known === undefined) {
    throw new Error(`This app cannot turn ${offer} on: turn it on in Settings`);
  }
  await usePreferencesStore.getState().update({ [known.setting]: true });
}

/** The preferences, for code that runs only once a surface is past its settings gate. Throws before they have loaded. */
export function requirePreferences(): AccountPreferences {
  const { preferences } = usePreferencesStore.getState();
  if (preferences === null) throw new Error('preferences read before they loaded');
  return preferences;
}

/** What `select` makes of the preferences, for a component under the settings gate. Throws before they have loaded. */
export function usePreference<T>(select: (preferences: AccountPreferences) => T): T {
  return usePreferencesStore((s) => {
    if (s.preferences === null) throw new Error('preferences read before they loaded');
    return select(s.preferences);
  });
}

/**
 * The address word a quiet call gates utterances on. Returns null until the
 * preferences have actually loaded, so the session carries nothing rather than
 * a guess the host would then enforce.
 */
export function addressWordOrNull(): string | null {
  return usePreferencesStore.getState().preferences?.addressWord ?? null;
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

/** Whether one experimental feature is on. Each has its own switch in Settings → Experimental features. */
export function useExperimental(key: ExperimentalFeatureKey): boolean {
  return usePreference((p) => p[key]);
}
