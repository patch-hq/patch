// A notice strip: a tinted line of text with an optional status dot and right-aligned actions.
// Tapping anywhere on it is `onPress`; each `actions` entry is its own 32dp button.
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { fonts, radii, space, textMin, useTheme } from '../../lib/theme';

export type BannerTone = 'info' | 'warn' | 'danger' | 'muted';

interface BannerAction {
  label: string;
  testID: string;
  onPress: () => void;
  disabled?: boolean;
}

export function Banner({
  testID,
  tone,
  lines,
  dot = false,
  icon: Icon,
  onPress,
  disabled = false,
  actions = [],
}: {
  testID: string;
  tone: BannerTone;
  lines: readonly string[];
  /** A status dot before the text: the strip reports a live condition. */
  dot?: boolean;
  /** A glyph before the text, in place of the dot. */
  icon?: LucideIcon;
  onPress?: () => void;
  disabled?: boolean;
  actions?: readonly BannerAction[];
}): React.ReactElement {
  const colors = useTheme();
  const palette = {
    info: { ground: colors.accentTint, ink: colors.leafSoft, button: colors.paperRaised },
    warn: { ground: colors.amberTint, ink: colors.waiting, button: colors.paperRaised },
    danger: { ground: colors.dangerTint, ink: colors.red, button: colors.paperRaised },
    muted: { ground: colors.paperRaised, ink: colors.ink3, button: colors.paper },
  }[tone];
  const body = (
    <>
      {Icon ? <Icon size={18} color={palette.ink} /> : null}
      {dot ? (
        <View
          testID={`${testID}-dot`}
          style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: palette.ink }}
        />
      ) : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        {lines.map((line) => (
          <Text
            key={line}
            style={{
              color: palette.ink,
              fontFamily: fonts.body,
              fontSize: textMin,
              lineHeight: 20,
            }}
          >
            {line}
          </Text>
        ))}
      </View>
      {actions.map((a) => (
        <Pressable
          key={a.testID}
          testID={a.testID}
          accessibilityRole="button"
          disabled={a.disabled === true}
          onPress={a.onPress}
          style={{
            minHeight: 32,
            paddingHorizontal: space.md,
            borderRadius: radii.sm,
            justifyContent: 'center',
            backgroundColor: palette.button,
            opacity: a.disabled === true ? 0.5 : 1,
          }}
        >
          <Text
            style={{
              color: palette.ink,
              fontFamily: fonts.bodyBold,
              fontSize: textMin,
              lineHeight: 20,
            }}
          >
            {a.label}
          </Text>
        </Pressable>
      ))}
    </>
  );
  const style = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: 40,
    marginHorizontal: space.sm,
    marginTop: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radii.radius,
    backgroundColor: palette.ground,
  } as const;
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
