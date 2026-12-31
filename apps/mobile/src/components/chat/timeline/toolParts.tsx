import React from 'react';
import { ExternalLink } from 'lucide-react-native';
import { Pressable, Text } from 'react-native';
import { formatStopwatch } from '@patch/wire';
import { useOpenFile, type FileAt } from '../../../lib/workspace';
import { openLink } from '../../../lib/openLink';
import { space, typography, useTheme } from '../../../lib/theme';
import { LinkedText } from '../../markdown/LinkedText';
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
      onPress={() => openLink(deepLink)}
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

/** A tappable row on a file-changing call: opens the file where the change is. */
export function OpenFileRow({
  hostId,
  path,
  at,
}: {
  hostId: string;
  path: string;
  at: FileAt;
}): React.ReactElement {
  const colors = useTheme();
  const openFile = useOpenFile();
  return (
    <Pressable
      onPress={() => openFile(hostId, path, at)}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: space.md,
        paddingBottom: space.sm,
      }}
      accessibilityLabel={`Open ${path}`}
      testID="tool-call-open-file"
    >
      <ExternalLink size={13} color={colors.leaf} />
      <Text
        style={{ ...typography.meta, color: colors.leaf, marginLeft: space.xs }}
        numberOfLines={1}
      >
        Open {path.slice(path.lastIndexOf('/') + 1)}
      </Text>
    </Pressable>
  );
}

export function ToolCodeText({ value }: { value: unknown }): React.ReactElement {
  const colors = useTheme();
  return (
    <LinkedText
      style={{ ...typography.code, color: colors.ink2 }}
      selectable
      text={JSON.stringify(value, null, 2) ?? ''}
    />
  );
}
