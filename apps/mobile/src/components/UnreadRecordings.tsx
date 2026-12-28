// The recordings the phone holds that could not be read yet (spec/07 § Nothing said is lost). It draws what
// `useUnreadReads` says and owns nothing: one waiting for a host says so and carries on when one is there;
// a refused one says why in a plain sentence, with Retry and Discard. A bar in the layout under the other bars,
// taking its own space (a recording can wait for hours; it never covers a header). One with a Send row is
// drawn under its message while that chat is on screen, and here the rest of the time.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useUnreadReads } from '@patch/client';
import { useDictationSessionStore } from '../lib/dictationSession';
import { space, textMin, useTheme } from '../lib/theme';

export function UnreadRecordings(): React.ReactElement | null {
  const colors = useTheme();
  const all = useUnreadReads((s) => s.reads);
  const shown = useDictationSessionStore((s) => s.shown);
  const reads = Object.values(all).filter(
    (r) => r.row === undefined || (shown[r.target] ?? 0) === 0,
  );
  if (reads.length === 0) return null;
  return (
    <View
      testID="unread-recordings"
      style={{
        gap: space.sm,
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
        borderBottomWidth: 1,
        borderBottomColor: colors.lineSoft,
      }}
    >
      {reads.map((r) => (
        <View
          key={r.id}
          testID="unread-recording"
          style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}
        >
          <Text style={{ color: colors.ink2, fontSize: textMin, flexShrink: 1 }}>
            {r.state.kind === 'waiting'
              ? `Waiting for a host to read your recording into ${r.label}`
              : `${r.state.sentence}. Your recording into ${r.label} is kept`}
            {r.state.kind === 'refused' && r.state.detail !== '' ? (
              <Text testID="unread-reason" style={{ color: colors.ink3 }}>
                {` ${r.state.detail}`}
              </Text>
            ) : null}
          </Text>
          {r.state.kind === 'refused' ? (
            <Pressable
              testID="unread-retry"
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => r.retry()}
            >
              <Text style={{ color: colors.ink, fontSize: textMin, fontWeight: '600' }}>Retry</Text>
            </Pressable>
          ) : null}
          <Pressable
            testID="unread-discard"
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => r.discard()}
          >
            <Text style={{ color: colors.ink3, fontSize: textMin }}>Discard</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}
