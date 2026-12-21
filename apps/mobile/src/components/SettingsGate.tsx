// The screens read the account's preferences without asking whether they are there. This is
// what makes that true: a screen draws once there are settings (the last the server gave, kept
// across starts, or this load's) and until then says what is happening. Only a device that has
// never had settings stops here, and a failed load shows its reason with a Retry.

import { usePreferencesStore } from '@patch/client';
import React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { space, useTheme } from '../lib/theme';
import { ErrorLine } from './settings/ui';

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
  const colors = useTheme();
  const loaded = usePreferencesStore((s) => s.preferences !== null);
  const error = usePreferencesStore((s) => s.error);
  if (loaded) return <>{children}</>;
  if (quiet) return null;
  return (
    <View style={{ padding: space.md }} testID="settings-gate">
      {error !== null ? (
        <ErrorLine
          testID="settings-gate-error"
          message={`Couldn’t load settings: ${error}`}
          onRetry={() => void usePreferencesStore.getState().load()}
        />
      ) : (
        <ActivityIndicator size="small" color={colors.ink3} accessibilityLabel="Loading" />
      )}
    </View>
  );
}
