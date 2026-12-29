// Another device asks to be allowed to approve (spec/10 § Device check): "Let <device> approve agent requests?"
// with Deny and Allow, from the shared `useCheckStore`. Mounted at the root layout; renders only while one asks.

import React from 'react';
import { Text } from 'react-native';
import { allowDevice, denyDevice, useCheckStore } from '@patch/client';
import { typography, useTheme } from '../lib/theme';
import { reportFailure } from '../lib/dialogs';
import { Dialog } from './ui/Dialog';
import { SheetActions, SheetButton } from './ui/SheetActions';

export function DeviceAskSheet(): React.ReactElement | null {
  const colors = useTheme();
  const request = useCheckStore((s) => s.requests[0]);
  const [busy, setBusy] = React.useState(false);
  if (!request) return null;
  const answer = (send: (id: string) => Promise<unknown>): void => {
    setBusy(true);
    send(request.id)
      .catch((e: Error) => reportFailure('permission', e))
      .finally(() => setBusy(false));
  };
  return (
    // A request is answered, not dismissed: the scrim does nothing.
    <Dialog testID="device-ask" onClose={() => {}}>
      <Text
        testID="device-ask-title"
        accessibilityRole="header"
        style={{ ...typography.title, color: colors.ink }}
      >
        {`Let ${request.label} approve agent requests?`}
      </Text>
      <SheetActions>
        <SheetButton
          testID="device-ask-deny"
          label="Deny"
          disabled={busy}
          onPress={() => answer(denyDevice)}
        />
        <SheetButton
          testID="device-ask-allow"
          label="Allow"
          primary
          disabled={busy}
          onPress={() => answer(allowDevice)}
        />
      </SheetActions>
    </Dialog>
  );
}
