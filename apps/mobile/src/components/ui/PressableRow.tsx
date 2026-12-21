// One tappable row: icon, label, optional tick. The pressed tint is the same everywhere a list of
// choices is shown (menus, pickers, sheets).
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { fonts, space, useTheme } from '../../lib/theme';

export function PressableRow({
  testID,
  icon,
  label,
  onPress,
  destructive = false,
  current = false,
  disabled = false,
  bleed = false,
}: {
  testID?: string;
  icon?: React.ReactNode;
  label: string;
  onPress: () => void;
  destructive?: boolean;
  /** Marks the chosen row: bold and ticked. */
  current?: boolean;
  disabled?: boolean;
  /** Reach the edges of a padded container (a Sheet) so the pressed tint runs edge to edge. */
  bleed?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const inset = bleed ? space.lg : space.md;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: current, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: inset,
        paddingVertical: space.md,
        marginHorizontal: bleed ? -space.lg : 0,
        backgroundColor: pressed ? colors.accentTint : 'transparent',
      })}
    >
      {icon ? <View style={{ width: 24, marginRight: space.md }}>{icon}</View> : null}
      <Text
        style={{
          flex: 1,
          fontSize: 15,
          fontFamily: current ? fonts.bodyBold : fonts.body,
          color: disabled ? colors.inkFaint : destructive ? colors.red : colors.ink,
        }}
      >
        {label}
      </Text>
      {current ? <Check size={18} color={colors.leaf} /> : null}
    </Pressable>
  );
}
