// Settings → Providers: the AI accounts your agents run on, and how much of
// each has been used. One card per provider, each drawn the same way from its
// entry in `providers.tsx`, then your own model servers, what the background
// jobs cost and which chats used the most. What a turn does after a limit is
// under Settings → Agent (spec/10 § Limits). All shared settings (spec/01 §
// Settings): nothing here is about one host.

import React from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { SettingsSection } from '../SettingsSection';
import { NoticeRow } from './HostSwitcher';
import { ModelEndpoints } from './ModelEndpoints';
import { ProviderCard } from './ProviderCard';
import { SettingsPage } from './SettingsPage';
import { useProviderEntries } from './providers';
import { ErrorLine } from './ui';

export function ProvidersPage(): React.ReactElement {
  const entries = useProviderEntries();
  const error = useSettingsStore((s) => s.error);
  return (
    <SettingsPage title="Providers" testID="settings-page-providers">
      {entries === null ? (
        <SettingsSection title="Accounts">
          {error ? (
            <ErrorLine
              testID="usage-error"
              message={`Couldn’t load settings: ${error}`}
              onRetry={() => void useSettingsStore.getState().load()}
            />
          ) : (
            <NoticeRow testID="usage-loading" text="Settings haven’t loaded yet" />
          )}
        </SettingsSection>
      ) : (
        entries.map((entry) => <ProviderCard key={entry.key} entry={entry} />)
      )}
      <ModelEndpoints />
    </SettingsPage>
  );
}
