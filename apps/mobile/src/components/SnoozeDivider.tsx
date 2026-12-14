// SnoozeDivider — the permanent marks in a transcript where a snooze began
// ("Snoozed until Mon 09:00") and where the chat came back from it ("Returned
// from snooze 08:00 · time ran out · finished 03:52"; spec/04 § Snooze → Back).
// They stay in history after the Back state clears.

import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { AlarmClock } from 'lucide-react-native';
import type { SnoozeRow } from '@patch/wire/rows';
import { space, typography, useTheme } from '../lib/theme';

export function SnoozeDivider({ row }: { row: SnoozeRow }): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = useState(false);
  const { record } = row;
  const error =
    row.part === 'return' && record.outcome.kind === 'errored' ? record.outcome.error : undefined;
  const line = { flex: 1, height: 1, backgroundColor: colors.divider } as const;
  return (
    <View style={{ marginVertical: space.lg, paddingHorizontal: space.lg, gap: space.sm }}>
      <View
        testID="snooze-divider"
        accessibilityRole="text"
        style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}
      >
        <View style={line} />
        <AlarmClock size={13} color={colors.ink3} />
        <Text style={{ ...typography.meta, color: colors.ink3 }}>{row.text}</Text>
        {error ? (
          <Pressable
            testID="snooze-error-toggle"
            accessibilityRole="button"
            onPress={() => setOpen((v) => !v)}
          >
            <Text
              style={{ ...typography.meta, color: colors.red, textDecorationLine: 'underline' }}
            >
              {open ? 'Hide details' : 'Details'}
            </Text>
          </Pressable>
        ) : null}
        <View style={line} />
      </View>
      {error && open ? (
        <Text
          testID="snooze-error-detail"
          selectable
          style={{ ...typography.meta, color: colors.ink2 }}
        >
          {error.code}: {error.message}
        </Text>
      ) : null}
    </View>
  );
}
