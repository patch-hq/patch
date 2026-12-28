// The closed model control: a pill naming the model a chat is on. `compact` is
// the composer's icon-and-short-name form; the full pill sits in a screen header;
// `field` is the boxed form a form's field row uses.
import React from 'react';
import { Pressable, Text, type ViewInstance } from 'react-native';
import { ChevronDown, Cpu } from 'lucide-react-native';
import { fieldHeight, fonts, radii, space, textMin, useTheme } from '../lib/theme';

export type ModelPillVariant = 'full' | 'compact' | 'field';

export function ModelPill({
  ref,
  testID,
  label,
  variant,
  disabled,
  pending,
  highlighted,
  onPress,
}: {
  ref?: React.Ref<ViewInstance>;
  testID: string;
  label: string;
  variant: ModelPillVariant;
  disabled: boolean;
  pending: boolean;
  highlighted: boolean;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const compact = variant === 'compact';
  const field = variant === 'field';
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
        paddingVertical: field ? space.sm : space.xs,
        borderRadius: field ? radii.radius : radii.pill,
        ...(field
          ? {
              alignSelf: 'flex-start',
              minWidth: 160,
              minHeight: fieldHeight,
              justifyContent: 'space-between',
            }
          : {}),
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
        ...(compact || field ? {} : { maxWidth: 170 }),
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
}
