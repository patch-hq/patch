// Another device asks to be allowed to approve (spec/10 § Device check): "Let <device> approve agent requests?"
// with Deny and Allow, from the shared `useCheckStore`. Mounted at the root layout; renders only while one asks.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { allowDevice, denyDevice, refreshCheckState, useCheckStore } from '@patch/client';
import { fonts, space, TAP_TARGET, typography, useTheme } from '../lib/theme';
import { reportFailure } from '../lib/dialogs';
import { Dialog } from './ui/Dialog';

export function DeviceAskSheet(): React.ReactElement | null {
  const colors = useTheme();
  // A device that cannot approve is not asked, and the list holds its own ask: whether this one can is
  // read again as an ask arrives, since being set up by its first approval does not reach the store.
  const pending = useCheckStore((s) => s.requests[0]);
  const enrolled = useCheckStore((s) => s.server?.enrolled === true);
  React.useEffect(() => {
    if (pending) refreshCheckState().catch((e: Error) => reportFailure('permission', e));
  }, [pending?.id]);
  const request = enrolled ? pending : undefined;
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
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md }}>
        <TextAction
          testID="device-ask-deny"
          label="Deny"
          color={colors.ink}
          disabled={busy}
          onPress={() => answer(denyDevice)}
        />
        <TextAction
          testID="device-ask-allow"
          label="Allow"
          color={colors.leaf}
          disabled={busy}
          onPress={() => answer(allowDevice)}
        />
      </View>
    </Dialog>
  );
}

function TextAction({
  label,
  color,
  onPress,
  testID,
  disabled,
}: {
  label: string;
  color: string;
  onPress: () => void;
  testID: string;
  disabled: boolean;
}): React.ReactElement {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: TAP_TARGET,
        justifyContent: 'center',
        paddingHorizontal: space.sm,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text style={{ fontFamily: fonts.bodyMedium, fontSize: 16, color }}>{label}</Text>
    </Pressable>
  );
}
