// The text field at the top of a searchable popover list.
import React from 'react';
import { TextInput, View } from 'react-native';
import { fonts, radii, space, useTheme } from '../../lib/theme';

export function SearchField({
  testID,
  placeholder,
  value,
  onChangeText,
}: {
  testID: string;
  placeholder: string;
  value: string;
  onChangeText: (text: string) => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{
        marginHorizontal: space.md,
        marginBottom: space.xs,
        paddingHorizontal: space.sm,
        paddingVertical: space.xs,
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: radii.radius,
      }}
    >
      <TextInput
        testID={testID}
        placeholder={placeholder}
        placeholderTextColor={colors.ink3}
        value={value}
        onChangeText={onChangeText}
        autoCorrect={false}
        autoCapitalize="none"
        style={{ color: colors.ink, fontFamily: fonts.body, fontSize: 15, paddingVertical: 0 }}
      />
    </View>
  );
}
