// The commit row of a form sheet or dialog: right-aligned, the way out first and the commit last.
// Only the commit is filled; the way out is plain.
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { fonts, radii, space, TAP_TARGET, useTheme } from '../../lib/theme';

export function SheetActions({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md }}>
      {children}
    </View>
  );
}

export function SheetButton({
  label,
  onPress,
  testID,
  primary = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  testID?: string;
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
        minHeight: TAP_TARGET,
        paddingHorizontal: space.xl - space.xs,
        borderRadius: radii.radius,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        borderColor: primary ? colors.leaf : colors.divider,
        backgroundColor: primary ? colors.leaf : colors.paperRaised,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text
        style={{
          fontFamily: fonts.bodyMedium,
          fontSize: 16,
          color: primary ? colors.onAccent : colors.ink2,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
