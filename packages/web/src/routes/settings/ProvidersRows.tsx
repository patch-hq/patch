// The Providers rows: every AI account, drawn the same way from its entry in
// providers.tsx. ACP agents that take an API key are listed after Claude and ChatGPT.

import type { JSX } from 'react';
import { ProviderCard } from './ProviderCard.js';
import { useProviderEntries, type ProviderEntry } from './providers.js';
import { SettingsWait } from './ui.js';

const isAcp = (e: ProviderEntry): boolean => e.key.startsWith('acp-');

function Cards({ pick }: { pick: (e: ProviderEntry) => boolean }): JSX.Element {
  const entries = useProviderEntries();
  if (entries === null) return <SettingsWait testid="accounts-loading" />;
  return (
    <>
      {entries.filter(pick).map((entry) => (
        <ProviderCard key={entry.key} entry={entry} />
      ))}
    </>
  );
}

export const ProviderAccounts = (): JSX.Element => <Cards pick={(e) => !isAcp(e)} />;
export const AcpAgents = (): JSX.Element => <Cards pick={isAcp} />;
