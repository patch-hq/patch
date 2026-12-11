// A sheet rising from the bottom of the screen over a scrim; tapping the scrim
// closes it. It pads past the system navigation bar once (`insets.bottom`):
// portfolio CLAUDE.md § Android nav bar.
import React from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radii, space, useTheme } from '../lib/theme';

export function BottomSheet({
  testID,
  onClose,
  children,
}: {
  testID: string;
  onClose: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        testID={`${testID}-scrim`}
        style={{ flex: 1, backgroundColor: colors.shade }}
        onPress={onClose}
      >
        <View style={{ flex: 1 }} />
        <Pressable
          testID={testID}
          onPress={() => {}}
          style={{
            backgroundColor: colors.paperRaised,
            borderTopLeftRadius: radii.lg,
            borderTopRightRadius: radii.lg,
            paddingTop: space.lg,
            paddingHorizontal: space.lg,
            paddingBottom: space.md + insets.bottom,
            maxHeight: '90%',
          }}
        >
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: space.md }}>
            {children}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
