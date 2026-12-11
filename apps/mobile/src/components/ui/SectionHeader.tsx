import React from 'react';
import { Text, View } from 'react-native';
import { space, typography, useTheme } from '../../lib/theme';

/** The quiet header over a group: a title, small meta beside it, an action at the end. */
export function SectionHeader({
  title,
  meta,
  action,
  testID,
}: {
  title: string;
  meta?: string;
  action?: React.ReactNode;
  testID?: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: space.sm,
        marginHorizontal: space.xs,
        marginBottom: space.sm,
      }}
    >
      <Text
        testID={testID}
        accessibilityRole="header"
        style={{ ...typography.groupHeader, color: colors.ink2 }}
      >
        {title}
      </Text>
      {meta ? (
        <Text style={{ ...typography.meta, color: colors.inkFaint, flex: 1 }}>{meta}</Text>
      ) : (
        <View style={{ flex: 1 }} />
      )}
      {action}
    </View>
  );
}
