// Where Settings → Hosts opens, with a host selected when one is named.
import type { RefOf } from '../model/types.js';

export const hostSettingsRef = (hostId?: string): RefOf<'settings'> => ({
  kind: 'settings',
  page: 'hosts',
  ...(hostId ? { host: hostId } : {}),
});
