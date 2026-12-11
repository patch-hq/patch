// Settings → Connected services: the account's provider keys, one row each. They are
// shared by every host, so the page has no host switch.

import type { JSX } from 'react';
import { knownProviderKeys, voiceLimitFor } from '@patch/wire';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { ProviderKeyRow } from './ProviderKeyRow.js';
import { Note, SettingsPage } from './ui.js';

export function ServicesPage(): JSX.Element {
  const shared = usePreferencesStore((s) => s.shared);
  const reachable = usePresenceStore((s) => s.connection) === 'connected';
  const hosts = usePresenceStore((s) => s.hosts);
  const hostInfo = Object.values(hosts).flatMap((h) => (h.host ? [h.host] : []));
  return (
    <SettingsPage
      intro="Keys for voice and speech. Shared by every host."
      title="Connected services"
      testid="settings-services"
    >
      <div className="set-card" data-testid="providers-keys">
        {shared === null ? (
          <Note testid="providers-keys-loading">Loading…</Note>
        ) : (
          knownProviderKeys(shared.secrets.providerKeys).map((k) => (
            <ProviderKeyRow
              key={k.id}
              entry={k}
              limit={voiceLimitFor(hostInfo, k.id)}
              reachable={reachable}
            />
          ))
        )}
      </div>
    </SettingsPage>
  );
}
