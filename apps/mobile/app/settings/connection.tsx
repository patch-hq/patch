import React from 'react';
import { SettingsSection } from '../../src/components/SettingsSection';
import { ReachChain } from '../../src/components/settings/ReachChain';
import { SettingsPage } from '../../src/components/settings/SettingsPage';

export default function ConnectionScreen(): React.ReactElement {
  return (
    <SettingsPage title="Connection" testID="settings-connection">
      <SettingsSection>
        <ReachChain />
      </SettingsSection>
    </SettingsPage>
  );
}
