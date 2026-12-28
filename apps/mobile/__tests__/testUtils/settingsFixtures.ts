// Shared fixtures for the Settings section tests: a full `/api/settings`
// response, and helpers that put hosts into the presence store exactly as the
// wire does (`host.host`, `host.account`).

import { usePresenceStore, type SettingsResponse, usePreferencesStore } from '@patch/client';
import { act, type ReactTestInstance } from 'react-test-renderer';
import type { HostAccountSummary, HostInfoEvent } from '@patch/wire';
import { CLAUDE_BACKEND_ID, DEFAULT_SHARED_SETTINGS, ProviderKeyId } from '@patch/wire';
import type { PhoneDictationEngine } from '@patch/wire/audio';
import { EXPERIMENTAL_ON } from './experimentalOn';

/**
 * The provider keys the ACCOUNT holds (Settings → Connected services): every
 * one unless a test says otherwise, since a voice feature is only ever gated on
 * the account's keys, never on what a host reports.
 */
let heldKeys: Partial<Record<ProviderKeyId, boolean>> = Object.fromEntries(
  ProviderKeyId.options.map((id) => [id, true]),
);
const keySummary = () => ProviderKeyId.options.map((id) => ({ id, set: heldKeys[id] === true }));

/** Set which keys the account holds, in the seeded settings and in every later fixture. */
export function setAccountKeys(held: Partial<Record<ProviderKeyId, boolean>>): void {
  heldKeys = held;
  const { shared } = usePreferencesStore.getState();
  if (shared) {
    usePreferencesStore.setState({
      shared: { ...shared, secrets: { ...shared.secrets, providerKeys: keySummary() } },
    });
  }
}

/** The store's settings as the `/api/settings` payload they came from, or null before anything has loaded. */
export function currentSettings(): SettingsResponse | null {
  const { preferences, shared, details } = usePreferencesStore.getState();
  return preferences && details ? { ...details, preferences, ...(shared ? { shared } : {}) } : null;
}

/** Put a `/api/settings` payload in the store as though it had loaded; null leaves only the preferences every start has. */
export function putSettings(
  data: Partial<SettingsResponse> | null,
  extra: Partial<ReturnType<typeof usePreferencesStore.getState>> = {},
): void {
  const store = usePreferencesStore;
  store.getState().forget();
  if (data === null) {
    store.setState({ preferences: DEFAULT_SHARED_SETTINGS, ...extra });
    return;
  }
  const { preferences, shared, ...details } = data;
  store.setState({
    preferences: { ...DEFAULT_SHARED_SETTINGS, ...preferences },
    shared: shared ?? null,
    details: details as never,
    ...extra,
  });
}

/** Shared state with one Claude account signed in, so the model list is expected to load. */
export function signedInShared(): SettingsResponse['shared'] {
  const { shared } = settingsFixture();
  return {
    ...shared,
    secrets: { ...shared.secrets, claude: [{ id: 'c1', label: 'Work', connected: true }] },
  };
}

export function settingsFixture(patch: Partial<SettingsResponse> = {}): SettingsResponse {
  return {
    devices: [],
    push: { tokenCount: 1 },
    // The shared settings (spec/01 § Settings) as the server starts them.
    // Dictation and calls sit behind the experimental switch, which the
    // product ships off; tests exercising them start with it on.
    preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    shared: {
      version: 1,
      secrets: {
        claude: [],
        codex: [],
        providerKeys: keySummary(),
      },
      hosts: [],
    },
    ...patch,
  };
}

/** Seed the settings store as though `/api/settings` had answered. */
export function seedSettings(patch: Partial<SettingsResponse> = {}): SettingsResponse {
  const data = settingsFixture(patch);
  putSettings(data);
  return data;
}

/** Seed settings with the phone dictating on `phone` (spec/07 § Dictation engines). */
export function seedDictation(phone: PhoneDictationEngine, tidy = false): SettingsResponse {
  const data = settingsFixture();
  const voiceConfig = data.preferences.voiceConfig;
  data.preferences = {
    ...data.preferences,
    voiceConfig: { ...voiceConfig, dictation: { ...voiceConfig.dictation, phone, tidy } },
  };
  putSettings(data);
  return data;
}

/** An empty roster with a live link. */
export function resetHosts(connection: 'connected' | 'offline' = 'connected'): void {
  heldKeys = Object.fromEntries(ProviderKeyId.options.map((id) => [id, true]));
  usePresenceStore.setState({ hosts: {}, connection, hostOnline: false, hostsSeeded: false });
}

/** One host, online, having reported itself (`host.host`). */
export function reportHost(
  hostId: string,
  patch: Partial<Omit<HostInfoEvent, 'type' | 'hostId'>> & {
    /** The ACCOUNT's keys, not something a host reports (see `setAccountKeys`). */
    voiceKeys?: Partial<Record<ProviderKeyId, boolean>>;
  } = {},
  online = true,
): void {
  const { voiceKeys, ...hostPatch } = patch;
  if (voiceKeys !== undefined) setAccountKeys(voiceKeys);
  const s = usePresenceStore.getState();
  s.setHostOnline(hostId, online);
  s.setHostReport({
    type: 'host.host',
    voiceLocal: { whisper: true, parakeet: true, kokoro: true },
    voiceCatalog: {},
    autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
    hostId,
    hostName: hostId,
    platform: 'darwin',
    arch: 'arm64',
    hostVersion: '0.1.375',
    updateAvailable: false,
    permissionModeDefault: 'default',
    backends: [],
    components: [],
    claudeMcp: [],
    ...hostPatch,
  });
}

/** One host's Claude credential report (`host.account`). */
export function reportClaude(
  hostId: string,
  patch: {
    connected?: boolean;
    accountEmail?: string | null;
    accounts?: HostAccountSummary[];
    usage?: HostAccountSummary['usage'];
    credentialError?: { message: string; accountId?: string };
  } = {},
): void {
  usePresenceStore.getState().setHostAccount({
    type: 'host.account',
    hostId,
    backendId: CLAUDE_BACKEND_ID,
    connected: patch.connected ?? false,
    accountEmail: patch.accountEmail ?? null,
    ...(patch.accounts ? { accounts: patch.accounts } : {}),
    ...(patch.usage ? { usage: patch.usage } : {}),
    ...(patch.credentialError
      ? { credentialError: { kind: 'rejected', ...patch.credentialError } }
      : {}),
  } as Parameters<ReturnType<typeof usePresenceStore.getState>['setHostAccount']>[0]);
}

/**
 * Open a row's ⋯ menu and press one of its items (AnchoredMenu). The menu's
 * Modal only mounts while open, so the item exists only after the ⋯ press.
 */
export async function pressMenuItem(
  root: ReactTestInstance,
  menuTestID: string,
  itemTestID: string,
): Promise<void> {
  const menu = root.findAll((i) => typeof i.type === 'string' && i.props.testID === menuTestID);
  if (menu.length !== 1) throw new Error(`pressMenuItem: no single ⋯ with testID ${menuTestID}`);
  await act(async () => {
    menu[0]!.props.onPress();
  });
  const item = root.findAll((i) => typeof i.type === 'string' && i.props.testID === itemTestID);
  if (item.length !== 1) throw new Error(`pressMenuItem: no single item with testID ${itemTestID}`);
  await act(async () => {
    item[0]!.props.onPress();
  });
}
