import React from 'react';
import { Pressable, Text } from 'react-native';
import { fonts, radii, space, textMin, useTheme } from '../../lib/theme';

/** One choice of a small set: filled when selected. */
export function Chip({
  label,
  selected,
  onPress,
  testID,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        paddingHorizontal: space.md,
        paddingVertical: space.xs,
        borderRadius: radii.pill,
        backgroundColor: selected ? colors.ink : colors.bgSoft,
      }}
    >
      <Text
        style={{
          fontSize: textMin,
          fontFamily: fonts.bodyMedium,
          color: selected ? colors.paperRaised : colors.ink2,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
