// The screens read the account's preferences without asking whether they are there. This is
// what makes that true: a screen draws once there are settings (the last the server gave, kept
// across starts, or this load's) and until then says what is happening. Only a device that has
// never had settings stops here, and a failed load shows its reason with a Retry.

import { usePreferencesStore, useRetryView } from '@patch/client';
import React from 'react';
import { View } from 'react-native';
import { space } from '../lib/theme';
import { LoadLine } from './settings/ui';

/** Routes a device without an account reaches, so they cannot wait for its settings. */
const UNGATED_ROUTES = new Set(['index', 'pair', 'voice/first-run']);

export function gatedScreen({
  route,
  children,
}: {
  route: { name: string };
  children: React.ReactElement;
}): React.ReactElement {
  return UNGATED_ROUTES.has(route.name) ? children : <SettingsGate>{children}</SettingsGate>;
}

/** `quiet`: for what sits over the screens, which draws nothing while there are no settings; the screens say why. */
export function SettingsGate({
  children,
  quiet = false,
}: {
  children: React.ReactNode;
  quiet?: boolean;
}): React.ReactElement | null {
  const loaded = usePreferencesStore((s) => s.preferences !== null);
  const error = usePreferencesStore((s) => s.error);
  const { view, retry } = useRetryView(
    { hasValue: loaded, pending: error === null, error },
    usePreferencesStore.getState().retry,
  );
  if (loaded) return <>{children}</>;
  if (quiet) return null;
  return (
    <View style={{ padding: space.md }} testID="settings-gate">
      <LoadLine
        view={view}
        testID={error === null ? undefined : 'settings-gate-error'}
        failed={`Couldn’t load settings: ${error}`}
        onRetry={retry}
      />
    </View>
  );
}
