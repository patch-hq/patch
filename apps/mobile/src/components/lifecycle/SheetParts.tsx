// The pieces the lifecycle screen's sheets share: a title row with Done, and a
// row that can be ticked.
import React from 'react';
import { Pressable, Text } from 'react-native';
import { Check } from 'lucide-react-native';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { SheetHeader } from '../ui/SheetHeader';

export function SheetTitle({
  title,
  onDone,
}: {
  title: string;
  onDone: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <SheetHeader
      title={title}
      action={
        <Pressable
          testID="sheet-done"
          accessibilityRole="button"
          hitSlop={8}
          onPress={onDone}
          style={{ padding: space.xs }}
        >
          <Text style={{ ...typography.label, color: colors.leaf }}>Done</Text>
        </Pressable>
      }
    />
  );
}

export function PickRow({
  testID,
  label,
  value,
  checked,
  onPress,
}: {
  testID: string;
  label: string;
  value?: string;
  checked?: boolean;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        paddingVertical: space.sm,
      }}
    >
      <Text style={{ ...typography.body, color: colors.ink, flex: 1 }}>{label}</Text>
      {value === undefined ? null : (
        <Text
          numberOfLines={1}
          style={{ ...typography.secondary, color: colors.ink3, flexShrink: 1 }}
        >
          {value}
        </Text>
      )}
      {checked ? <Check size={18} color={colors.leaf} /> : null}
    </Pressable>
  );
}

export function Chip({
  testID,
  label,
  active,
  onPress,
}: {
  testID: string;
  label: string;
  active?: boolean;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={{
        paddingHorizontal: space.md,
        paddingVertical: space.xs,
        borderRadius: radii.pill,
        backgroundColor: active ? colors.accentTint : colors.paper,
      }}
    >
      <Text style={{ ...typography.label, color: active ? colors.leaf : colors.ink2 }}>
        {label}
      </Text>
    </Pressable>
  );
}
