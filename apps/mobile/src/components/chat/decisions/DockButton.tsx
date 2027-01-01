// A button in the dock's answers (spec/15 § Decision cards): a pill, filled for the answer the card leads with.

import React from 'react';
import { Pressable, Text } from 'react-native';
import { fonts, radii, space, typography, useTheme } from '../../../lib/theme';

export function DockButton({
  testID,
  text,
  onPress,
  primary = false,
  disabled = false,
}: {
  testID: string;
  text: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        flex: 1,
        minHeight: 48,
        borderRadius: radii.pill,
        borderWidth: 1,
        borderColor: primary ? colors.leaf : colors.divider,
        backgroundColor: primary ? colors.leaf : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text
        style={{
          textAlign: 'center',
          ...typography.body,
          lineHeight: 22,
          fontFamily: fonts.bodyMedium,
          color: primary ? colors.onAccent : colors.ink,
        }}
      >
        {text}
      </Text>
    </Pressable>
  );
}
