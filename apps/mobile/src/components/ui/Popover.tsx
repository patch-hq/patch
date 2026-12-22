// A floating card over a clear scrim: the shell of every menu and picker. `place` comes from
// `usePopoverPlace`; the children are the card's content.
import React from 'react';
import { Text, View } from 'react-native';
import type { PopoverPlace } from '../../lib/popoverPlace';
import { fonts, radii, shadows, space, textMin, useTheme } from '../../lib/theme';
import { Overlay } from './Overlay';

export function Popover({
  testID,
  name,
  onClose,
  visible = true,
  place,
  dismissLabel,
  nonModal,
  children,
}: {
  testID: string;
  name: string;
  onClose: () => void;
  visible?: boolean;
  place: PopoverPlace;
  dismissLabel?: string;
  nonModal?: boolean;
  children: React.ReactNode;
}): React.ReactElement | null {
  const colors = useTheme();
  return (
    <Overlay
      testID={testID}
      name={name}
      onClose={onClose}
      visible={visible}
      place="free"
      dim={false}
      {...(dismissLabel === undefined ? {} : { dismissLabel })}
      {...(nonModal === undefined ? {} : { nonModal })}
    >
      <View
        testID={testID}
        style={{
          position: 'absolute',
          ...place,
          backgroundColor: colors.paperRaised,
          borderRadius: radii.radius,
          borderWidth: 1,
          borderColor: colors.divider,
          paddingVertical: space.xs,
          overflow: 'hidden',
          ...shadows.popover,
        }}
      >
        {children}
      </View>
    </Overlay>
  );
}

/** A line of text standing in a popover's list: a state, a heading or a hint. */
export function PopoverNote({
  testID,
  tone = 'quiet',
  children,
}: {
  testID?: string;
  tone?: 'quiet' | 'error';
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      testID={testID}
      style={{
        color: tone === 'error' ? colors.red : colors.ink3,
        fontFamily: fonts.body,
        fontSize: textMin,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
      }}
    >
      {children}
    </Text>
  );
}
