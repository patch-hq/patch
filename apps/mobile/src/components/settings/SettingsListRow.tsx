import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { fonts, space, textMin, useTheme } from '../../lib/theme';

/** One full-width row of the Settings tab: a name, a line under it, and a › that opens a page. */
export function SettingsListRow({
  testID,
  accessibilityLabel,
  title,
  titleMark,
  detail,
  detailTestID,
  right,
  onPress,
}: {
  testID: string;
  accessibilityLabel: string;
  title: React.ReactNode;
  /** Beside the title, e.g. the Experimental dot. */
  titleMark?: React.ReactNode;
  /** Absent for a page that says nothing about itself. */
  detail?: React.ReactNode;
  detailTestID?: string;
  right?: React.ReactNode;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: space.md + 2,
        paddingHorizontal: space.lg,
        marginTop: -1,
        borderWidth: 1,
        borderColor: colors.lineSoft,
        backgroundColor: pressed ? colors.bgSoft : colors.paperRaised,
      })}
    >
      <View style={{ flex: 1, paddingRight: space.sm }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs }}>
          <Text
            style={{
              flexShrink: 1,
              fontFamily: fonts.bodyMedium,
              fontSize: 15,
              lineHeight: 21,
              color: colors.ink2,
            }}
          >
            {title}
          </Text>
          {titleMark}
        </View>
        {detail === undefined ? null : (
          <Text
            testID={detailTestID}
            numberOfLines={2}
            style={{
              fontFamily: fonts.body,
              fontSize: textMin,
              lineHeight: 19,
              color: colors.ink3,
              marginTop: 2,
            }}
          >
            {detail}
          </Text>
        )}
      </View>
      {right}
      <Text style={{ fontSize: 18, color: colors.inkFaint }}>›</Text>
    </Pressable>
  );
}
