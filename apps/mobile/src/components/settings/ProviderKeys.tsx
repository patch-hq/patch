// Settings → Connected services: the account's provider keys (spec/02 § Provider keys), one
// row each. Shared settings held on the server and sent to every host; the value is
// never shown back.

import React from 'react';
import { knownProviderKeys, voiceLimitFor } from '@patch/wire';
import { useSettingsStore } from '../../stores/settingsStore';
import { usePresenceStore } from '../../stores/presenceStore';
import { SettingsSection } from '../SettingsSection';
import { NoticeRow } from './hostText';
import { ProviderKeyRow } from './ProviderKeyRow';

export function ProviderKeys(): React.ReactElement {
  const reachable = usePresenceStore((s) => s.connection) === 'connected';
  const hosts = usePresenceStore((s) => s.hosts);
  const shared = useSettingsStore((s) => s.data?.shared ?? null);
  const hostInfo = Object.values(hosts).flatMap((h) => (h.host ? [h.host] : []));
  return (
    <SettingsSection title="Keys for voice and speech" testID="providers-keys">
      {shared === null ? (
        <NoticeRow testID="providers-keys-loading" text="Settings haven’t loaded yet" />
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
    </SettingsSection>
  );
}
