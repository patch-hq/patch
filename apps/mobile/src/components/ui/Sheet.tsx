// A sheet rising from the bottom of the screen over a scrim; tapping the scrim closes it. It owns
// the padding past the system navigation bar, once: portfolio CLAUDE.md § Android nav bar.
import React from 'react';
import { Pressable, ScrollView, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAndroidKeyboardHeight } from '../../lib/keyboardInset';
import { radii, space, useTheme } from '../../lib/theme';
import { Overlay } from './Overlay';

export function Sheet({
  testID,
  name,
  onClose,
  visible = true,
  scroll = true,
  scrollRef,
  fill = false,
  floating,
  children,
}: {
  testID: string;
  /** What the stall watchdog reports while open; defaults to the test id. */
  name?: string;
  onClose: () => void;
  visible?: boolean;
  /** Wrap the body in a ScrollView. Off for a body that scrolls itself (a list). */
  scroll?: boolean;
  /** The body's ScrollView, for a sheet that scrolls to a section when it opens. */
  scrollRef?: React.Ref<ScrollViewInstance>;
  /** Take the full sheet height (a list picker), not just its content's. */
  fill?: boolean;
  /** Drawn over the scrim beside the sheet (a toast): the sheet's own window would hide it elsewhere. */
  floating?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  // A modal window is not resized for the keyboard on Android, so the sheet rises above it itself.
  const keyboard = useAndroidKeyboardHeight();
  return (
    <Overlay
      testID={testID}
      name={name ?? testID}
      onClose={onClose}
      visible={visible}
      place="bottom"
      animation="slide"
    >
      <Pressable
        testID={testID}
        accessible={false}
        onPress={() => {}}
        style={{
          backgroundColor: colors.paperRaised,
          borderTopLeftRadius: radii.lg,
          borderTopRightRadius: radii.lg,
          paddingTop: space.lg,
          paddingHorizontal: space.lg,
          paddingBottom: space.md + insets.bottom + keyboard,
          maxHeight: '90%',
          ...(fill ? { height: '90%' } : {}),
        }}
      >
        <View
          style={{
            alignSelf: 'center',
            width: 36,
            height: 4,
            borderRadius: 2,
            backgroundColor: colors.divider,
            marginTop: -space.sm,
            marginBottom: space.md,
          }}
        />
        {scroll ? (
          <ScrollView
            ref={scrollRef}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            contentContainerStyle={{ gap: space.md }}
          >
            {children}
          </ScrollView>
        ) : (
          children
        )}
      </Pressable>
      {floating}
    </Overlay>
  );
}
