// Settings → Providers: each provider's own settings (spec/10 § Provider
// settings; decision 9), the same groups the web Settings shows: every
// provider's from the table, then each ACP agent's that declares some. The
// value shown is the user's choice, else what the account's Claude Code
// settings hold (where the provider has them), else the provider's default, and the row says which.
// Saving writes the choice to the server; hosts write it into the provider's
// own configuration.

import { usePresenceStore, usePreference } from '@patch/client';
import React from 'react';
import { View } from 'react-native';
import {
  PROVIDERS as WIRE_PROVIDERS,
  ownSettingsGroups,
  type OwnSettingsGroup,
  type ProviderDescriptor,
  type ProviderSettingDescriptor,
} from '@patch/wire';
import { space } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { saveSettings } from '@patch/client';
import { useDraftField } from './rows/shared';
import { ErrorLine, Field, Muted, ToggleSwitch } from './ui';
import { Row } from '../ui/Row';

export function ProviderOwnSettings(): React.ReactElement {
  const acpAgents = usePreference((p) => p.acpAgents);
  return (
    <>
      {ownSettingsGroups(acpAgents).map((g) => (
        <SettingsSection
          key={g.id}
          title={`${g.label} settings`}
          testID={`provider-settings-${g.id}`}
        >
          {g.settings.map((setting) => (
            <ProviderSettingRow key={setting.key} group={g} setting={setting} />
          ))}
          {g.note !== undefined ? (
            <View style={{ paddingHorizontal: space.md, paddingVertical: space.sm }}>
              <Muted testID={`provider-settings-note-${g.id}`}>{g.note}</Muted>
            </View>
          ) : null}
        </SettingsSection>
      ))}
    </>
  );
}

/** A dotted path's number in a JSON document, or undefined. */
function numberAt(doc: unknown, key: string): number | undefined {
  let at = doc;
  for (const part of key.split('.')) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return typeof at === 'number' ? at : undefined;
}

function ProviderSettingRow({
  group,
  setting,
}: {
  group: OwnSettingsGroup;
  setting: ProviderSettingDescriptor;
}): React.ReactElement {
  const conn = usePresenceStore((s) => s.connection);
  const preferences = usePreference((p) => p);
  const chosen = preferences.providerSettings[group.id]?.[setting.key];
  const reportedByHost = (WIRE_PROVIDERS as readonly ProviderDescriptor[]).some(
    (p) => p.id === group.id && p.ownSettingsReportedByHost,
  );
  let value: number | null = setting.providerDefault;
  let source = '';
  if (chosen !== undefined) {
    value = chosen;
    source = '';
  } else if (reportedByHost && preferences.claudeSettingsJson.trim() !== '') {
    const own = numberAt(JSON.parse(preferences.claudeSettingsJson), setting.key);
    if (own !== undefined) {
      value = own;
      source = 'Set in the Claude Code settings below. ';
    }
  }
  const save = (n: number): Promise<boolean> =>
    saveSettings(setting.label, {
      providerSettings: {
        ...preferences.providerSettings,
        [group.id]: { ...preferences.providerSettings[group.id], [setting.key]: n },
      },
    });
  const id = `provider-setting-${group.id}-${setting.key}`;
  const subtitle = `${source}${setting.description}`;
  const field = useDraftField(
    value === null ? '' : String(value),
    (text) => {
      const n = Number(text.trim());
      return text.trim() !== '' && Number.isInteger(n) && n >= setting.min && n <= setting.max
        ? { ok: true, value: n }
        : {
            ok: false,
            message: `${setting.label} must be a whole number from ${setting.min} to ${setting.max}`,
          };
    },
    save,
  );
  if (setting.kind === 'toggle') {
    return (
      <Row
        title={setting.label}
        subtitle={subtitle}
        right={
          <ToggleSwitch
            testID={`${id}-input`}
            label={setting.label}
            value={value === 1}
            disabled={conn !== 'connected'}
            onChange={(on) => void save(on ? 1 : 0)}
          />
        }
      />
    );
  }
  return (
    <Row
      testID={id}
      title={setting.label}
      subtitle={subtitle}
      right={
        <>
          <Field
            testID={`${id}-input`}
            accessibilityLabel={`${group.label}: ${setting.label}`}
            value={field.draft}
            placeholder={value === null ? 'No limit' : undefined}
            editable={conn === 'connected'}
            onChangeText={field.edit}
            onBlur={field.finish}
            onSubmitEditing={field.finish}
            keyboardType="number-pad"
            style={{ width: 80, textAlign: 'center' }}
          />
          <Muted>{setting.kind === 'days' ? 'days' : 'MB'}</Muted>
        </>
      }
    >
      {field.error !== null ? <ErrorLine testID={`${id}-error`} message={field.error} /> : null}
    </Row>
  );
}
