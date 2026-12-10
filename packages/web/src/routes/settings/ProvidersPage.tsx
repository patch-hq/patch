// Settings → Providers: the AI accounts your agents run on, and how much of
// each has been used. One card per provider, each drawn the same way from its
// entry in `providers.tsx`, then your own model servers, what the background
// jobs cost and which chats used the most. What a turn does after a limit is
// under Settings → Agent (spec/10 § Limits). All shared settings (spec/01 §
// Settings): nothing here is about one host.

import type { JSX } from 'react';
import { ModelEndpoints } from './ModelEndpoints.js';
import { ProviderCard } from './ProviderCard.js';
import { Note, SettingsPage } from './ui.js';
import { useProviderEntries } from './providers.js';

export function ProvidersPage(): JSX.Element {
  const entries = useProviderEntries();
  return (
    <SettingsPage
      intro="The AI accounts your chats run on."
      title="Providers"
      testid="settings-providers"
    >
      {entries === null ? (
        <Note testid="accounts-loading">Loading…</Note>
      ) : (
        entries.map((entry) => <ProviderCard key={entry.key} entry={entry} />)
      )}
      <ModelEndpoints />
    </SettingsPage>
  );
}
