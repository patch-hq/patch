import React from 'react';
import { ProviderKeys } from './ProviderKeys';
import { SettingsPage } from './SettingsPage';

export function ServicesPage(): React.ReactElement {
  return (
    <SettingsPage title="Connected services" testID="settings-page-services">
      <ProviderKeys />
    </SettingsPage>
  );
}
