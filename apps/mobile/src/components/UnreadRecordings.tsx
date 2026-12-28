// The recordings the phone holds that could not be read yet (spec/07 § Nothing said is lost). It draws what
// `useUnreadReads` says and owns nothing: one waiting for a host says so and carries on when one is there;
// a refused one says why in a plain sentence, with Retry and Discard. One with a Send row in its chat's transcript
// is drawn there, under the message, and not here.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUnreadReads } from '@patch/client';
import { fixed, fonts, radii, space, textMin } from '../lib/theme';

export function UnreadRecordings(): React.ReactElement | null {
  const reads = Object.values(useUnreadReads((s) => s.reads)).filter((r) => r.row === undefined);
  const insets = useSafeAreaInsets();
  if (reads.length === 0) return null;
  return (
    <View
      testID="unread-recordings"
      pointerEvents="box-none"
      style={{ position: 'absolute', left: space.md, right: space.md, top: insets.top + space.sm }}
    >
      {reads.map((r) => {
        return (
          <View
            key={r.id}
            testID="unread-recording"
            style={{
              backgroundColor: fixed.stripGround,
              borderRadius: radii.md,
              padding: space.sm,
              marginBottom: space.xs,
            }}
          >
            <Text style={{ color: fixed.onShade, fontFamily: fonts.body, fontSize: textMin }}>
              {r.state.kind === 'waiting'
                ? `Waiting for a host to read your recording into ${r.label}`
                : `${r.state.sentence}. Your recording into ${r.label} is kept`}
            </Text>
            <View style={{ flexDirection: 'row', gap: space.md }}>
              {r.state.kind === 'refused' ? (
                <Pressable
                  testID="unread-retry"
                  accessibilityRole="button"
                  onPress={() => r.retry()}
                >
                  <Text style={{ color: fixed.stripAccent, fontFamily: fonts.body }}>Retry</Text>
                </Pressable>
              ) : null}
              <Pressable
                testID="unread-discard"
                accessibilityRole="button"
                onPress={() => r.discard()}
              >
                <Text style={{ color: fixed.stripText, fontFamily: fonts.body }}>Discard</Text>
              </Pressable>
            </View>
          </View>
        );
      })}
    </View>
  );
}
