// The accounts each provider's agents run on, one card per provider, each drawn the same way
// from its entry in `providers.tsx`: Claude and ChatGPT, then every ACP agent that takes a key.
// Shared settings (spec/01 § Settings): nothing here is about one host.

import { usePreferencesStore } from '@patch/client';
import React from 'react';
import { SettingsSection } from '../SettingsSection';
import { NoticeRow } from './hostText';
import { ProviderCard } from './ProviderCard';
import { useProviderEntries } from './providers';
import { ErrorLine } from './ui';

function Cards({ acp }: { acp: boolean }): React.ReactElement | null {
  const entries = useProviderEntries();
  const error = usePreferencesStore((s) => s.error);
  if (entries === null) {
    if (acp) return null;
    return (
      <SettingsSection title="Accounts">
        {error ? (
          <ErrorLine
            testID="usage-error"
            message={`Couldn’t load settings: ${error}`}
            onRetry={() => void usePreferencesStore.getState().retry()}
          />
        ) : (
          <NoticeRow testID="usage-loading" text="Settings haven’t loaded yet" />
        )}
      </SettingsSection>
    );
  }
  return (
    <>
      {entries
        .filter((e) => e.key.startsWith('acp-') === acp)
        .map((entry) => (
          <ProviderCard key={entry.key} entry={entry} />
        ))}
    </>
  );
}

export const ProviderAccounts = (): React.ReactElement => <Cards acp={false} />;
export const AcpAccounts = (): React.ReactElement => <Cards acp />;
