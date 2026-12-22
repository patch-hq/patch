// The closed model control: a pill naming the model a chat is on. `compact` is
// the composer's icon-and-short-name form; the full pill sits in a screen header.
import React from 'react';
import { Pressable, Text } from 'react-native';
import { ChevronDown, Cpu } from 'lucide-react-native';
import { fonts, radii, space, textMin, useTheme } from '../lib/theme';

export const ModelPill = React.forwardRef<
  React.ComponentRef<typeof Pressable>,
  {
    testID: string;
    label: string;
    compact: boolean;
    disabled: boolean;
    pending: boolean;
    highlighted: boolean;
    onPress: () => void;
  }
>(function ModelPill({ testID, label, compact, disabled, pending, highlighted, onPress }, ref) {
  const colors = useTheme();
  return (
    <Pressable
      ref={ref}
      testID={testID}
      accessibilityLabel="model"
      accessibilityRole="button"
      accessibilityState={{ disabled, busy: pending }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: compact ? 6 : space.xs,
        paddingHorizontal: compact ? space.sm : space.md,
        paddingVertical: space.xs,
        borderRadius: radii.pill,
        ...(compact
          ? {}
          : { borderWidth: 1, borderColor: highlighted ? colors.leaf : colors.divider }),
        backgroundColor: highlighted
          ? colors.leaf
          : pressed
            ? compact
              ? colors.divider
              : colors.accentTint
            : compact
              ? 'transparent'
              : colors.paperRaised,
        // The full pill is capped so a long id can't squeeze the title beside it;
        // the compact pill carries the short name and never truncates it.
        ...(compact ? {} : { maxWidth: 170 }),
        flexShrink: 0,
        opacity: pending ? 0.6 : 1,
      })}
    >
      {compact ? <Cpu size={20} strokeWidth={1.75} color={colors.ink3} /> : null}
      <Text
        numberOfLines={compact ? undefined : 1}
        style={{
          color: highlighted ? colors.onAccent : colors.ink2,
          fontFamily: highlighted ? fonts.bodyBold : fonts.body,
          fontSize: textMin,
          ...(compact ? {} : { flexShrink: 1 }),
        }}
      >
        {label}
      </Text>
      {compact ? null : (
        <ChevronDown size={14} color={highlighted ? colors.onAccent : colors.ink3} />
      )}
    </Pressable>
  );
});
