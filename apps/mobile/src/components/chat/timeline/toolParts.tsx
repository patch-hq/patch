import React from 'react';
import { ExternalLink, X } from 'lucide-react-native';
import { Linking, Pressable, Text, View } from 'react-native';
import { formatElapsed as formatToolElapsed } from '../../../lib/backgroundTasks';
import { getWs } from '../../../api/ws';
import { radii, space, typography, useTheme } from '../../../lib/theme';

/** Calls the user asked to cancel; the chip shows only once the call comes back as an error. */
export const cancelRequested = new Set<string>();

/** Icon-only cancel for one running Bash command. 44px, the touch minimum. */
export function CancelCommandButton({
  chatId,
  callId,
}: {
  chatId: string;
  callId: string;
}): React.ReactElement {
  const colors = useTheme();
  const [asked, setAsked] = React.useState(false);
  return (
    <Pressable
      testID="tool-cancel"
      accessibilityRole="button"
      accessibilityLabel="Cancel this command"
      disabled={asked}
      onPress={() => {
        setAsked(true);
        cancelRequested.add(callId);
        getWs().send({ type: 'chat.tool_cancel_request', chatId, callId });
      }}
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      <View
        style={{
          width: 32,
          height: 32,
          borderRadius: radii.md,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.diffDel,
          opacity: asked ? 0.5 : 1,
        }}
      >
        <X size={16} color={colors.red} />
      </View>
    </Pressable>
  );
}

/** A running call's elapsed time, from the host's start stamp. Display only. */
export function ToolElapsed({
  since,
  turnSince,
}: {
  since: number;
  turnSince?: number | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <Text
      testID="tool-running-elapsed"
      style={{ ...typography.meta, color: colors.ink3, marginLeft: space.sm }}
    >
      {turnSince !== undefined ? 'this step ' : ''}
      {formatToolElapsed(since, now)}
      {turnSince !== undefined ? (
        <Text testID="tool-running-turn"> · whole turn {formatToolElapsed(turnSince, now)}</Text>
      ) : null}
    </Text>
  );
}

export function CancelledChip(): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="tool-cancelled"
      style={{
        borderRadius: 999,
        paddingHorizontal: space.sm,
        paddingVertical: 2,
        backgroundColor: colors.diffDel,
      }}
    >
      <Text style={{ ...typography.meta, color: colors.red }}>Cancelled by you</Text>
    </View>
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
