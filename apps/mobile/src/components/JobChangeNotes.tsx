import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { laneOf, notSentDetail, notSentText, phaseOf, type QueueEntry } from '@patch/outbox';
import {
  CHANGE_LABELS,
  discardChange,
  outbox,
  sendAgain,
  useOutboxVersion,
  useQueueStats,
} from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';

/** What the server said about a change it refused, in its own words; the code in front of it is left out. */
function reasonOf(e: QueueEntry): string {
  const detail = notSentDetail(e);
  if (detail !== null) return `Not sent: ${detail.replace(/^[a-z_]+: /, '')}`;
  return notSentText(e) ?? 'Not sent';
}

/** Above the job list: a job change the server did not take (a delete, an edit), and what to do about it. */
export function JobChangeNotes(): React.ReactElement | null {
  const colors = useTheme();
  const version = useOutboxVersion();
  const stats = useQueueStats();
  const failed = React.useMemo(
    () =>
      outbox
        .list()
        .filter(
          (e) => e.kind === 'change' && e.name.startsWith('job.') && phaseOf(e) === 'notSent',
        ),
    [version, stats],
  );
  if (failed.length === 0) return null;
  const action = { ...typography.meta, color: colors.red, fontWeight: '600' } as const;
  return (
    <View
      testID="job-change-notes"
      style={{ paddingHorizontal: space.lg, paddingTop: space.md, gap: space.xs }}
    >
      {failed.map((e) => (
        <View key={e.localId} style={{ flexDirection: 'row', gap: space.md, flexWrap: 'wrap' }}>
          <Text
            testID={`job-change-note-${e.localId}`}
            style={{ ...typography.meta, color: colors.red }}
          >
            {e.kind === 'change' ? `${CHANGE_LABELS[e.name] ?? 'Job'} · ` : ''}
            {reasonOf(e)}
          </Text>
          <Pressable
            testID={`job-change-send-again-${e.localId}`}
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => sendAgain(laneOf(e), e.localId)}
          >
            <Text style={action}>Send again</Text>
          </Pressable>
          <Pressable
            testID={`job-change-discard-${e.localId}`}
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => discardChange(laneOf(e), e.localId)}
          >
            <Text style={{ ...action, fontWeight: '400' }}>Discard</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}
