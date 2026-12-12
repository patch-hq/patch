// Settings → Provider settings (design/settings-redesign): what the account tells
// each AI provider's own tooling, the same on every host — the provider's own
// knobs, the prompts Patch adds to Claude Code, and Claude Code's settings.json.

import React from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { SettingsSection } from '../SettingsSection';
import { ClaudeSettingsRow } from './ClaudeSettingsSection';
import { NoticeRow } from './hostText';
import { PromptLink } from './PromptLink';
import { ProviderOwnSettings } from './ProviderOwnSettings';
import { SettingsPage } from './SettingsPage';

export function ProviderSettingsPage(): React.ReactElement {
  const loaded = useSettingsStore((s) => s.data !== null);
  return (
    <SettingsPage title="Provider settings" testID="settings-page-provider-settings">
      {loaded ? (
        <>
          <ProviderOwnSettings />
          <Layers />
          <ClaudeSettingsRow />
        </>
      ) : (
        <SettingsSection>
          <NoticeRow text="Settings haven’t loaded yet" />
        </SettingsSection>
      )}
    </SettingsPage>
  );
}

/** The layers Patch adds on top of Claude Code, each a link into Settings → Prompts. */
function Layers(): React.ReactElement {
  return (
    <SettingsSection title="Added to Claude Code" testID="harness-config">
      <PromptLink
        id="agent.tools-guidance"
        title="Patch tools guidance"
        emptyLabel="Off: agents get no guidance on Patch's tools."
      />
      <PromptLink
        id="agent.system-prompt"
        title="System prompt"
        emptyLabel="Claude Code's own system prompt."
      />
    </SettingsSection>
  );
}
