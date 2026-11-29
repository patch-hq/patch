// The provider keys the account holds (Settings → Connected services), as voice
// readiness reads them: one answer for every host, since every host is given the
// account's keys. Null until the settings have loaded: nothing known yet is not
// a gap (spec/07 § Readiness).

import { accountKeyIds } from '@patch/wire';
import type { VoiceKeys } from '@patch/wire/audio';
import { useSettingsStore } from '../stores/settingsStore';

export function accountKeys(): VoiceKeys | null {
  const shared = useSettingsStore.getState().data?.shared ?? null;
  return shared === null ? null : accountKeyIds(shared.secrets.providerKeys);
}

/** The same, as a hook, for a component that shows what a key is missing. */
export function useAccountKeys(): VoiceKeys | null {
  const shared = useSettingsStore((s) => s.data?.shared ?? null);
  return shared === null ? null : accountKeyIds(shared.secrets.providerKeys);
}
