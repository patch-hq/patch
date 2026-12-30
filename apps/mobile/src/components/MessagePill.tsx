import type { LucideIcon } from 'lucide-react-native';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { fonts, radii, skillChipColors, useTheme } from '../lib/theme';

/** Something a sent message names, drawn inline as a pill that opens it (spec/15 § Skill chips in sent messages). */
export function MessagePill({
  testID,
  icon: Icon,
  label,
  hint,
  onPress,
}: {
  testID: string;
  icon: LucideIcon;
  label: string;
  hint: string;
  onPress(): void;
}): React.ReactElement {
  const chip = skillChipColors(useTheme());
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={hint}
      hitSlop={6}
      // An inline View inside a line of Text sits on the line's bottom edge;
      // nudging it down puts its text on the words' baseline.
      style={{ transform: [{ translateY: 4 }] }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          maxWidth: '100%',
          gap: 5,
          paddingLeft: 8,
          paddingRight: 10,
          // Fully round on one line; a wrapped long name reads as a rounded box.
          borderRadius: radii.lg,
          borderWidth: 1,
          borderColor: chip.border,
          backgroundColor: chip.raised,
        }}
      >
        <Icon size={14} color={chip.text} />
        <Text
          style={{
            color: chip.text,
            fontFamily: fonts.bodyMedium,
            fontSize: 16,
            lineHeight: 22,
            flexShrink: 1,
          }}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}
