// Settings → Provider settings (design/settings-redesign): what the account tells
// each AI provider's own tooling, the same on every host — the provider's own
// knobs, the prompts Patch adds to Claude Code, and Claude Code's settings.json.

import React from 'react';
import { useRouter } from 'expo-router';
import { useSettingsStore } from '../../stores/settingsStore';
import { SettingsSection } from '../SettingsSection';
import {
  LAYER_TITLE,
  promptSummary,
  toolsPromptSummary,
  useToolsDefault,
  type Layer,
} from './AgentBehaviorSection';
import { ClaudeSettingsRow } from './ClaudeSettingsSection';
import { NoticeRow } from './hostText';
import { ProviderOwnSettings } from './ProviderOwnSettings';
import { SettingsPage } from './SettingsPage';
import { SettingsButton } from './ui';
import { Row } from '../ui/Row';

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

/** The layers Patch adds on top of Claude Code, each with Edit. */
function Layers(): React.ReactElement | null {
  const preferences = useSettingsStore((s) => s.data?.preferences ?? null);
  const router = useRouter();
  const toolsDefault = useToolsDefault();
  if (preferences === null) return null;
  const edit = (layer: Layer): void =>
    router.push({ pathname: '/settings/layer', params: { layer } });
  const row = (layer: Layer, subtitle: string): React.ReactElement => (
    <Row
      key={layer}
      title={LAYER_TITLE[layer]}
      subtitle={subtitle}
      subtitleTestID={`${layer}-summary`}
      right={
        <SettingsButton
          testID={`${layer}-edit`}
          label="Edit"
          variant="quiet"
          onPress={() => edit(layer)}
        />
      }
    />
  );
  return (
    <SettingsSection title="Added to Claude Code" testID="harness-config">
      {row('tools', toolsPromptSummary(preferences.harnessToolsPrompt, toolsDefault))}
      {row('system', promptSummary(preferences.harnessSystemPrompt))}
    </SettingsSection>
  );
}
