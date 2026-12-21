import React from 'react';
import { Text, View } from 'react-native';
import { space, typography, useTheme } from '../../lib/theme';

/** The title row of a Sheet or Dialog, with an optional control at its end. */
export function SheetHeader({
  title,
  testID,
  action,
}: {
  title: string;
  testID?: string;
  action?: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingBottom: space.sm }}>
      <Text
        testID={testID}
        accessibilityRole="header"
        numberOfLines={1}
        style={{ ...typography.title, fontSize: 18, color: colors.ink, flex: 1 }}
      >
        {title}
      </Text>
      {action}
    </View>
  );
}
