import React from 'react';
import { Text, View } from 'react-native';
import { useInboxEmptyLines } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';

/** The Inbox with no cards: what is known to be nothing, and which hosts cannot say. */
export function InboxEmpty(): React.ReactElement {
  const colors = useTheme();
  return (
    <View testID="inbox-empty" style={{ padding: space.xl, gap: space.sm }}>
      {useInboxEmptyLines().map((line) => (
        <Text key={line} style={{ ...typography.body, color: colors.ink3, textAlign: 'center' }}>
          {line}
        </Text>
      ))}
    </View>
  );
}
