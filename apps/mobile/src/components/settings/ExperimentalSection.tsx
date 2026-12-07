// Settings → Experimental features: a home for half-finished work, off until
// the account switches it on. Account-wide (`PATCH /api/settings`), so web and
// the phone agree.

import React from 'react';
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
            <ToggleRow
              label="Show experimental features"
              subtitle="Manager, Batch, Meeting mode, Files, Editor, Terminal, Browser and calls"
              testID="experimental-features"
              value={data.preferences.experimentalFeatures}
              onChange={(next) => writePreferences({ experimentalFeatures: next })}
            />
            <ToggleRow
              label="Show Inbox"
              subtitle="The Inbox page of agent questions and updates"
              testID="experimental-inbox"
              value={data.preferences.experimentalInbox}
              onChange={(next) => writePreferences({ experimentalInbox: next })}
            />
            <ToggleRow
              label="Show Triage"
              subtitle="Every chat waiting on you, on one page, to reply to in turn"
              testID="experimental-triage"
              value={data.preferences.experimentalTriage}
              onChange={(next) => writePreferences({ experimentalTriage: next })}
            />
          </SettingsSection>
        )}
      </WithSettings>
    </SettingsPage>
  );
}
