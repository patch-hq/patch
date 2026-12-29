import { SENSITIVE_ACTIONS_PROTOCOL } from '@patch/wire';
import type { SettingId } from '@patch/wire/settings';
import { usePresenceStore } from '../stores/presenceStore.js';

/** The protocol from which a server has a setting, for one that every supported server does not have. */
const SINCE: Partial<Record<SettingId, number>> = {
  'sensitive-actions': SENSITIVE_ACTIONS_PROTOCOL,
  'sensitive-allowances': SENSITIVE_ACTIONS_PROTOCOL,
};

export const SERVER_LACKS_IT = 'This server is too old to show this.';

/** Whether the connected server is too old for this setting. A server not yet heard from is not said to lack it. */
export function useServerLacks(id: SettingId): boolean {
  const since = SINCE[id];
  return usePresenceStore(
    (s) => since !== undefined && s.serverProtocol !== null && s.serverProtocol < since,
  );
}
