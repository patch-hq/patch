// Whether this phone may ring full screen when an agent calls (spec/15 § Ringing full screen).
// It is changed on Android's settings page, so it is read again each time Patch comes back to the
// front. Shown only while agents may call and the leave is missing, with the button that asks.

import { usePreference } from '@patch/client';
import React from 'react';
import { AppState, Text } from 'react-native';
import { typography, useTheme } from '../../lib/theme';
import { ensurePermission } from '../../lib/permissionGate';
import { canRingFullScreen } from '../../lib/ringModule';
import { Row } from '../ui/Row';
import { SettingsButton } from './ui';

function useCanRingFullScreen(): boolean | null {
  const [can, setCan] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    let live = true;
    const read = (): void => {
      canRingFullScreen().then(
        (v) => live && setCan(v),
        (e: unknown) => console.error('full-screen ringing:', (e as Error).message),
      );
    };
    read();
    const sub = AppState.addEventListener('change', (st) => st === 'active' && read());
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return can;
}

export function FullScreenRing(): React.ReactElement | null {
  const colors = useTheme();
  const canRing = useCanRingFullScreen();
  const on = usePreference((p) => p.agentsCanCall);
  if (!on || canRing !== false) return null;
  return (
    <Row
      title="Full-screen ring"
      subtitle={
        <Text style={{ ...typography.meta, color: colors.red }}>
          Can’t ring this phone full screen
        </Text>
      }
      subtitleTestID="agents-can-call-full-screen"
      right={
        <SettingsButton
          label="Allow"
          testID="agents-can-call-allow"
          onPress={() => void ensurePermission('fullScreen')}
        />
      }
    />
  );
}
