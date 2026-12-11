import React from 'react';
import { ProviderKeys } from './ProviderKeys';
import { SecretsSection } from './SecretsSection';
import { SettingsPage } from './SettingsPage';

export function ServicesPage(): React.ReactElement {
  return (
    <SettingsPage title="Connected services" testID="settings-page-services">
      <ProviderKeys />
      <SecretsSection />
    </SettingsPage>
  );
}
