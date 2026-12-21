// One tappable row: icon, label, optional tick. The pressed tint is the same everywhere a list of
// choices is shown (menus, pickers, sheets).
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Check, type LucideIcon } from 'lucide-react-native';
import { fonts, space, useTheme } from '../../lib/theme';

export function PressableRow({
  testID,
  icon: Icon,
  label,
  onPress,
  destructive = false,
  current = false,
  disabled = false,
  popover = false,
}: {
  testID?: string;
  icon?: LucideIcon;
  label: string;
  onPress: () => void;
  destructive?: boolean;
  /** Marks the chosen row: bold and ticked. */
  current?: boolean;
  disabled?: boolean;
  /** In a Popover card, not a Sheet: a Sheet's rows reach its edges so the pressed tint runs edge to edge. */
  popover?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const ink = disabled ? colors.inkFaint : destructive ? colors.red : colors.ink;
  const inset = popover ? space.md : space.lg;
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
        marginHorizontal: popover ? 0 : -space.lg,
        backgroundColor: pressed ? colors.accentTint : 'transparent',
      })}
    >
      {Icon ? (
        <View style={{ width: 24, marginRight: space.md }}>
          <Icon size={18} color={destructive ? colors.red : colors.ink2} />
        </View>
      ) : null}
      <Text
        style={{
          flex: 1,
          fontSize: 15,
          fontFamily: current ? fonts.bodyBold : fonts.body,
          color: ink,
        }}
      >
        {label}
      </Text>
      {current ? <Check size={18} color={colors.leaf} /> : null}
    </Pressable>
  );
}
