// The top bar every workspace screen shares: back, a title block, and whatever actions the screen has
// (spec/15 § Chat detail, § Files). What sits in the title block and the actions is the screen's own.

import React from 'react';
import { Pressable, Text, View, type ViewInstance } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import { space, typography, useTheme } from '../lib/theme';

const quiet = (node: React.ReactNode, style: object): React.ReactNode =>
  typeof node === 'string' ? (
    <Text numberOfLines={1} style={style}>
      {node}
    </Text>
  ) : (
    node
  );

export function ScreenHeader({
  title,
  above,
  below,
  onBack,
  onTitle,
  actions,
  testID = 'files-header',
  titleTestID = 'files-title',
  backLabel,
}: {
  title: string;
  /** Over the title: a quiet line, or any element. */
  above?: React.ReactNode;
  /** Under the title: a quiet line, or any element. */
  below?: React.ReactNode;
  onBack(): void;
  /** The title block is a button: its name for assistive tech, and what it does. */
  onTitle?: { label: string; press(): void };
  actions?: React.ReactNode;
  testID?: string;
  titleTestID?: string;
  backLabel?: string;
}): React.ReactElement {
  const colors = useTheme();
  const line = { ...typography.meta, color: colors.ink3 };
  const block = (
    <>
      {quiet(above, line)}
      <Text
        testID={titleTestID}
        numberOfLines={1}
        style={{ ...typography.title, color: colors.ink }}
      >
        {title}
      </Text>
      {quiet(below, line)}
    </>
  );
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 60,
        paddingLeft: space.xs,
        paddingRight: space.sm,
        backgroundColor: colors.paper,
      }}
    >
      <BackButton onPress={onBack} {...(backLabel && { label: backLabel })} />
      {onTitle ? (
        <Pressable
          onPress={onTitle.press}
          accessibilityRole="button"
          accessibilityLabel={onTitle.label}
          style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}
        >
          {block}
        </Pressable>
      ) : (
        <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>{block}</View>
      )}
      {actions}
    </View>
  );
}

export function BackButton({
  onPress,
  label = 'Back',
}: {
  onPress(): void;
  label?: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID="files-back"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      <ChevronLeft size={22} color={colors.ink} />
    </Pressable>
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
