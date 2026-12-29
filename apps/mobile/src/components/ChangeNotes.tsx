import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { laneOf } from '@patch/outbox';
import { CHANGE_LABELS, discardChange, sendAgain, useLaneChanges } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';

/** Above a lane's screen: what the person did in this lane (a chat's composer, the tasks list) that the server did not take (a Stop, a removal, a model), and what to do about it. */
export function ChangeNotes({ lane }: { lane: string }): React.ReactElement | null {
  const colors = useTheme();
  const failed = useLaneChanges(lane).filter(
    (c) => c.entry.kind === 'change' && c.phase === 'notSent',
  );
  if (failed.length === 0) return null;
  const action = { ...typography.meta, color: colors.red, fontWeight: '600' } as const;
  return (
    <View testID="chat-change-notes" style={{ paddingHorizontal: space.md, gap: space.xs }}>
      {failed.map((c) => (
        <View
          key={c.entry.localId}
          style={{ flexDirection: 'row', gap: space.md, flexWrap: 'wrap' }}
        >
          <Text
            testID={`chat-change-note-${c.entry.localId}`}
            style={{ ...typography.meta, color: colors.red }}
          >
            {c.entry.kind === 'change' ? `${CHANGE_LABELS[c.entry.name] ?? 'Change'} · ` : ''}
            {c.line ?? 'Not sent'}
          </Text>
          <Pressable
            testID={`chat-change-send-again-${c.entry.localId}`}
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => sendAgain(laneOf(c.entry), c.entry.localId)}
          >
            <Text style={action}>Send again</Text>
          </Pressable>
          <Pressable
            testID={`chat-change-discard-${c.entry.localId}`}
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => discardChange(laneOf(c.entry), c.entry.localId)}
          >
            <Text style={{ ...action, fontWeight: '400' }}>Discard</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}
