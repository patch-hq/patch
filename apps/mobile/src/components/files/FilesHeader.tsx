// The top bar of the Files screens: back, a title with a quiet line beside it, and the actions (spec/15 § Files).

import React from 'react';
import { Pressable, Text, View, type ViewInstance } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import { space, typography, useTheme } from '../../lib/theme';

export function FilesHeader({
  title,
  above,
  below,
  onBack,
  actions,
}: {
  title: string;
  /** A quiet line over the title (a folder screen's host). */
  above?: string;
  /** A quiet line under the title (a file's folder). */
  below?: string;
  onBack(): void;
  actions?: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const quiet = { ...typography.meta, color: colors.ink3 };
  return (
    <View
      testID="files-header"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 60,
        paddingLeft: space.xs,
        paddingRight: space.sm,
        backgroundColor: colors.paper,
      }}
    >
      <Pressable
        testID="files-back"
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel="Back"
        style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      >
        <ChevronLeft size={22} color={colors.ink} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        {above ? (
          <Text numberOfLines={1} style={quiet}>
            {above}
          </Text>
        ) : null}
        <Text
          testID="files-title"
          numberOfLines={1}
          style={{ ...typography.title, color: colors.ink }}
        >
          {title}
        </Text>
        {below ? (
          <Text numberOfLines={1} style={quiet}>
            {below}
          </Text>
        ) : null}
      </View>
      {actions}
    </View>
  );
}

export function HeaderButton({
  ref,
  icon,
  label,
  onPress,
  testID,
}: {
  ref?: React.Ref<ViewInstance>;
  icon: React.ReactNode;
  label: string;
  onPress(): void;
  testID?: string;
}): React.ReactElement {
  return (
    <Pressable
      ref={ref}
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{ width: 40, height: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      {icon}
    </Pressable>
  );
}
