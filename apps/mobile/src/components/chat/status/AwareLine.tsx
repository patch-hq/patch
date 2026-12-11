import React, { type ReactElement } from 'react';
import { Pressable, Text } from 'react-native';
import { fonts, radii, space, typography, useTheme } from '../../../lib/theme';
import type { StatusItem } from './types';

/** A tinted card for something the user must act on (accent tint) or that is broken (red tint). */
export function AwareLine({ item }: { item: StatusItem }): ReactElement {
  const colors = useTheme();
  const broken = item.tone === 'broken';
  const accent = broken ? colors.red : colors.leafSoft;
  const action = item.actions?.[0];
  const Icon = item.icon;
  return (
    <Pressable
      testID={item.testID ?? `status-aware-${item.id}`}
      accessibilityRole={broken ? 'alert' : 'button'}
      accessibilityLabel={item.summary}
      disabled={item.onPress === undefined}
      onPress={item.onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        minHeight: 44,
        marginHorizontal: space.md,
        marginBottom: space.sm,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        backgroundColor: broken ? `${colors.red}1f` : colors.accentTint,
        borderRadius: radii.lg,
      }}
    >
      <Icon size={18} color={accent} />
      {/* No line cap: these lines say what to do, and a cut-off instruction is worse than a tall line. */}
      <Text style={{ ...typography.meta, flex: 1, color: colors.ink }}>{item.summary}</Text>
      {action ? (
        <Pressable
          testID={`${item.testID ?? item.id}-action`}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={action.onPress}
          hitSlop={8}
        >
          <Text
            style={{
              color: accent,
              fontSize: typography.meta.fontSize,
              fontFamily: fonts.bodyMedium,
            }}
          >
            {action.label}
          </Text>
        </Pressable>
      ) : null}
    </Pressable>
  );
}
