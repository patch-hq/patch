import React from 'react';
import { Text } from 'react-native';
import { typography, useTheme } from '../../lib/theme';

export type StateTone = 'ok' | 'warn' | 'bad' | 'plain' | 'quiet';

/** A state in a word, coloured by tone. */
export function StateChip({
  tone,
  children,
  testID,
}: {
  tone: StateTone;
  children: React.ReactNode;
  testID?: string;
}): React.ReactElement {
  const colors = useTheme();
  const color = {
    ok: colors.leaf,
    warn: colors.waiting,
    bad: colors.red,
    plain: colors.ink,
    quiet: colors.ink3,
  }[tone];
  return (
    <Text testID={testID} style={{ ...typography.meta, color }}>
      {children}
    </Text>
  );
}
