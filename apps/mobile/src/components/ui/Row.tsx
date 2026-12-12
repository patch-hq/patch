import React from 'react';
import { Pressable, Text, View, type AccessibilityState } from 'react-native';
import { fonts, space, typography, useTheme } from '../../lib/theme';

/**
 * One row of a card: title and optional subtitle on the left, `right` (the
 * control) on the right. `stack` puts the control under the title instead, for
 * one too wide to sit beside it (chips, a field). `children` render full width
 * below — an inline form a row's button opened. `dense` is the compact size for
 * long lists of small rows (tool calls). Pressable when `onPress` is
 * given (a row that opens a page).
 */
export function Row({
  title,
  subtitle,
  right,
  leading,
  onPress,
  onLongPress,
  accessibilityState,
  role = 'button',
  testID,
  titleTestID,
  subtitleTestID,
  accessibilityLabel,
  stack = false,
  dense = false,
  children,
  titleColor,
  titleLines,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  right?: React.ReactNode;
  leading?: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  accessibilityState?: AccessibilityState;
  role?: 'button' | 'checkbox' | 'radio';
  testID?: string;
  titleTestID?: string;
  subtitleTestID?: string;
  accessibilityLabel?: string;
  stack?: boolean;
  dense?: boolean;
  children?: React.ReactNode;
  titleColor?: string;
  /** Clamp the title to this many lines. */
  titleLines?: number;
}): React.ReactElement {
  const colors = useTheme();
  const body = (
    <>
      <View
        style={{
          flexDirection: stack ? 'column' : 'row',
          alignItems: stack ? 'stretch' : 'center',
          gap: stack ? space.sm : space.md,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 }}>
          {leading}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text
              testID={titleTestID}
              numberOfLines={titleLines}
              style={{
                fontFamily: fonts.bodyMedium,
                fontSize: dense ? 14 : 15,
                lineHeight: dense ? 20 : 21,
                color: titleColor ?? colors.ink,
              }}
            >
              {title}
            </Text>
            {subtitle !== undefined && subtitle !== null && subtitle !== '' ? (
              <Text testID={subtitleTestID} style={{ ...typography.meta, color: colors.ink3 }}>
                {subtitle}
              </Text>
            ) : null}
          </View>
        </View>
        {right !== undefined && right !== null ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: space.sm,
              ...(stack ? {} : { flexShrink: 0, maxWidth: '62%', justifyContent: 'flex-end' }),
            }}
          >
            {right}
          </View>
        ) : null}
      </View>
      {stack && children !== undefined && children !== null ? (
        <View style={{ marginTop: space.sm }}>{children}</View>
      ) : (
        children
      )}
    </>
  );
  const style = {
    paddingVertical: dense ? space.sm : space.md,
    paddingHorizontal: space.md + 2,
    minHeight: dense ? 40 : 52,
    justifyContent: 'center' as const,
  };
  if (onPress) {
    return (
      <Pressable
        testID={testID}
        accessibilityRole={role}
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityState={accessibilityState}
        style={({ pressed }) => ({
          ...style,
          backgroundColor: pressed ? colors.bgSoft : colors.paperRaised,
        })}
      >
        {body}
      </Pressable>
    );
  }
  return (
    <View
      testID={testID}
      accessibilityRole={role === 'button' ? undefined : role}
      accessibilityState={accessibilityState}
      style={{ ...style, backgroundColor: colors.paperRaised }}
    >
      {body}
    </View>
  );
}
