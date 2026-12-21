// One Settings page, pushed over the tabs from the Settings list
// (/settings/providers, /settings/agent, …). The static routes beside this file
// (job-editor, layer, memory, mcp-server) outrank this dynamic one, so those
// ids are never page ids.

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { appliesTo, settingsPage } from '@patch/wire/settings';
import { SettingsSection } from '../../src/components/SettingsSection';
import { NoticeRow } from '../../src/components/settings/hostText';
import { SettingsPageView } from '../../src/components/settings/PageView';
import { SettingsPage } from '../../src/components/settings/SettingsPage';

export default function SettingsPageScreen(): React.ReactElement {
  const { page } = useLocalSearchParams<{ page: string }>();
  const found = settingsPage(page ?? '');
  if (!found || !appliesTo(found, 'phone')) {
    return (
      <SettingsPage title="Settings" testID="settings-page-unknown">
        <SettingsSection>
          <NoticeRow text={`There is no settings page called ${page ?? ''}`} />
        </SettingsSection>
      </SettingsPage>
    );
  }
  return <SettingsPageView pageId={found.id} />;
}
