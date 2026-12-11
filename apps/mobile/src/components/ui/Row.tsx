import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { fonts, space, typography, useTheme } from '../../lib/theme';

/**
 * One row of a card: title and optional subtitle on the left, `right` (the
 * control) on the right. `stack` puts the control under the title instead, for
 * one too wide to sit beside it (chips, a field). `children` render full width
 * below — an inline form a row's button opened. Pressable when `onPress` is
 * given (a row that opens a page).
 */
export function Row({
  title,
  subtitle,
  right,
  leading,
  onPress,
  testID,
  titleTestID,
  subtitleTestID,
  accessibilityLabel,
  stack = false,
  children,
  titleColor,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  right?: React.ReactNode;
  leading?: React.ReactNode;
  onPress?: () => void;
  testID?: string;
  titleTestID?: string;
  subtitleTestID?: string;
  accessibilityLabel?: string;
  stack?: boolean;
  children?: React.ReactNode;
  titleColor?: string;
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
              style={{
                fontFamily: fonts.bodyMedium,
                fontSize: 15,
                lineHeight: 21,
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
      {children}
    </>
  );
  const style = {
    paddingVertical: space.md,
    paddingHorizontal: space.md + 2,
    minHeight: 52,
    justifyContent: 'center' as const,
  };
  if (onPress) {
    return (
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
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
    <View testID={testID} style={{ ...style, backgroundColor: colors.paperRaised }}>
      {body}
    </View>
  );
}
