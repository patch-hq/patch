// A notice strip at the top of a list: lines of text, an optional status dot, and either the
// whole strip tappable (`onPress`) or one labelled action at its end (`action`).
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { radii, space, typography, useTheme } from '../../lib/theme';

export type BannerTone = 'waiting' | 'accent';

export function Banner({
  testID,
  tone,
  lines,
  dot = false,
  onPress,
  disabled = false,
  action,
}: {
  testID: string;
  tone: BannerTone;
  lines: readonly string[];
  /** A status dot before the text: the strip reports a live condition. */
  dot?: boolean;
  onPress?: () => void;
  disabled?: boolean;
  action?: { label: string; testID: string; onPress: () => void; disabled?: boolean };
}): React.ReactElement {
  const colors = useTheme();
  const palette =
    tone === 'waiting'
      ? { ground: colors.waitingTint, edge: colors.waiting, ink: colors.waiting }
      : { ground: colors.accentTint, edge: colors.leaf, ink: colors.leafSoft };
  const style = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: palette.ground,
    borderColor: palette.edge,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    margin: space.sm,
  } as const;
  const body = (
    <>
      {dot ? (
        <View
          testID={`${testID}-dot`}
          style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: palette.edge }}
        />
      ) : null}
      <View style={{ flex: 1 }}>
        {lines.map((line) => (
          <Text key={line} style={{ color: palette.ink, ...typography.meta }}>
            {line}
          </Text>
        ))}
      </View>
      {action ? (
        <Pressable
          testID={action.testID}
          accessibilityRole="button"
          disabled={action.disabled === true}
          onPress={action.onPress}
        >
          <Text style={{ color: palette.ink, ...typography.meta, textDecorationLine: 'underline' }}>
            {action.label}
          </Text>
        </Pressable>
      ) : null}
    </>
  );
  if (onPress === undefined) {
    return (
      <View testID={testID} accessibilityRole="alert" style={style}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={lines.join('. ')}
      disabled={disabled}
      onPress={onPress}
      style={style}
    >
      {body}
    </Pressable>
  );
}
