import React, { type ReactElement } from 'react';
import { Text } from 'react-native';
import { textMin, useTheme } from '../../../../lib/theme';

/** A sheet row's full text, when the row itself shows one line of it. */
export function TextDetail({ text, testID }: { text: string; testID: string }): ReactElement {
  const colors = useTheme();
  return (
    <Text testID={testID} selectable style={{ color: colors.ink2, fontSize: textMin }}>
      {text}
    </Text>
  );
}
