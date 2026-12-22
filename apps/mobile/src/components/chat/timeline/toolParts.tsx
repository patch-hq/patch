import React from 'react';
import { ExternalLink } from 'lucide-react-native';
import { Linking, Pressable, Text } from 'react-native';
import { formatStopwatch } from '@patch/wire';
import { space, typography, useTheme } from '../../../lib/theme';
import { StateChip } from '../../ui/StateChip';
import { useNow } from '@patch/client';

/** The turn's stopwatch (`1:41`) on a running call, in place of the clock time. One clock for the whole turn; the step has none. */
export function ToolTurnClock({ turnSince }: { turnSince: number }): React.ReactElement {
  const now = useNow();
  return (
    <StateChip tone="quiet" testID="tool-running-turn">
      {formatStopwatch(now - turnSince)}
    </StateChip>
  );
}

export function DeepLinkRow({ deepLink }: { deepLink: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      onPress={() => void Linking.openURL(deepLink)}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: space.md,
        paddingBottom: space.sm,
      }}
      accessibilityLabel={`Open link ${deepLink}`}
      testID="tool-call-deeplink"
    >
      <ExternalLink size={13} color={colors.leaf} />
      <Text
        style={{ ...typography.meta, color: colors.leaf, marginLeft: space.xs }}
        numberOfLines={1}
      >
        {deepLink}
      </Text>
    </Pressable>
  );
}

export function ToolCodeText({ value }: { value: unknown }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text style={{ ...typography.code, color: colors.ink2 }} selectable>
      {JSON.stringify(value, null, 2)}
    </Text>
  );
}
