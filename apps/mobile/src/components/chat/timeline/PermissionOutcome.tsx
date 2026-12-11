import React from 'react';
import { Spinner } from '../../ui/Spinner';
import { StateChip } from '../../ui/StateChip';
import { View } from 'react-native';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { isRunning } from '../../../stores/types';
import { space, useTheme } from '../../../lib/theme';
import { NO_TIMELINE } from '../shared';

/**
 * The outcome of an answered permission card. An approved call that has not returned yet shows a
 * spinner, so "Approved" never reads as a finished card while the command is still going.
 */
export function PermissionOutcome({
  chatId,
  entry,
  resolved,
}: {
  chatId: string;
  entry: ChatEventEntry;
  resolved: 'approve' | 'deny';
}): React.ReactElement {
  const colors = useTheme();
  const running = useChatStore((s) => {
    if (resolved !== 'approve' || entry.permissionCancelled) return false;
    if (!isRunning(s.chats[chatId])) return false;
    const tl = s.timelines[chatId] ?? NO_TIMELINE;
    const idx = tl.findIndex((e) => e.kind === 'permission' && e.requestId === entry.requestId);
    return idx >= 0 && !tl.slice(idx + 1).some((e) => e.kind === 'tool_result');
  });
  const label =
    resolved === 'approve'
      ? entry.permissionCancelled
        ? 'Not run: the turn was stopped before your approval arrived'
        : running
          ? 'Approved, running'
          : 'Approved'
      : 'Denied';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
      {running ? (
        <View testID="permission-running">
          <Spinner size={14} color={colors.ink3} />
        </View>
      ) : null}
      <StateChip
        testID="permission-outcome"
        tone={resolved === 'deny' || entry.permissionCancelled ? 'quiet' : 'ok'}
      >
        {label}
      </StateChip>
    </View>
  );
}
