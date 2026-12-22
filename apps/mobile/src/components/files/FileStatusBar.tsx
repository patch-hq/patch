// The line under a file: Saved, the problem, or who is editing it, and the cursor (spec/15 § Files).

import React from 'react';
import { Text, View } from 'react-native';
import { Dot } from './FileRow';
import { fileStatus, type StatusInput } from '../../lib/fileStatus';
import { space, typography, useTheme } from '../../lib/theme';

export function FileStatusBar({
  status,
  cursor,
}: {
  status: StatusInput;
  cursor: { line: number; col: number } | null;
}): React.ReactElement {
  const colors = useTheme();
  const line = fileStatus(status);
  return (
    <View
      testID="file-status"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
        borderTopWidth: 1,
        borderTopColor: colors.lineSoft,
        backgroundColor: colors.paper,
      }}
    >
      {line.live ? <Dot color={colors.leaf} /> : null}
      <Text
        testID="file-status-text"
        numberOfLines={1}
        style={{ ...typography.meta, flex: 1, color: line.problem ? colors.red : colors.ink3 }}
      >
        {line.text}
      </Text>
      {cursor ? (
        <Text style={{ ...typography.meta, color: colors.ink3 }}>
          Ln {cursor.line}, Col {cursor.col}
        </Text>
      ) : null}
    </View>
  );
}
