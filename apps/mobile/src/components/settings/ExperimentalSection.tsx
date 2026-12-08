// Settings → Experimental features: a home for half-finished work. Each feature
// has its own switch, all off until the account turns them on. Account-wide
// (`PATCH /api/settings`), so web and the phone agree.

import React from 'react';
import { EXPERIMENTAL_FEATURES } from '@patch/wire';
import { SettingsSection } from '../SettingsSection';
import { SettingsPage } from './SettingsPage';
import { ToggleRow, WithSettings } from './ui';
import { writePreferences } from './PreferenceSections';

export function ExperimentalPage(): React.ReactElement {
  return (
    <SettingsPage title="Experimental features" testID="settings-page-experimental">
      <WithSettings testID="experimental">
        {(data) => (
          <SettingsSection testID="settings-experimental">
            {EXPERIMENTAL_FEATURES.map((f) => (
              <ToggleRow
                key={f.key}
                label={f.label}
                subtitle={f.description}
                testID={`experimental-${f.key.slice('experimental'.length).toLowerCase()}`}
                value={data.preferences[f.key]}
                onChange={(next) => writePreferences({ [f.key]: next })}
              />
            ))}
          </SettingsSection>
        )}
      </WithSettings>
    </SettingsPage>
  );
}
