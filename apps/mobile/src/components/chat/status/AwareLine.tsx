import React, { type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { fonts, space, textMin, useTheme } from '../../../lib/theme';
import type { StatusItem } from './types';

/** A full-width line for something the user must act on (amber) or that is broken (red tint). */
export function AwareLine({ item }: { item: StatusItem }): ReactElement {
  const colors = useTheme();
  const broken = item.tone === 'broken';
  const accent = broken ? colors.red : colors.waiting;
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
        minHeight: 40,
        paddingHorizontal: space.md,
        paddingVertical: space.xs,
        backgroundColor: broken ? `${colors.red}29` : colors.waitingTint,
        borderBottomWidth: 1,
        borderBottomColor: colors.lineSoft,
      }}
    >
      <Icon size={18} color={accent} />
      {/* No line cap: these lines say what to do, and a cut-off instruction is worse than a tall line. */}
      <Text style={{ flex: 1, color: colors.ink, fontSize: textMin, fontFamily: fonts.body }}>
        {item.summary}
      </Text>
      {action ? (
        <View>
          <Pressable
            testID={`${item.testID ?? item.id}-action`}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            onPress={action.onPress}
            hitSlop={8}
          >
            <Text style={{ color: accent, fontSize: textMin, fontFamily: fonts.bodyMedium }}>
              {action.label}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </Pressable>
  );
}
