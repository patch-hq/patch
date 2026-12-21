// A card centred over the scrim; tapping the scrim closes it.
import React from 'react';
import { Pressable } from 'react-native';
import { radii, space, useTheme } from '../../lib/theme';
import { Overlay } from './Overlay';

export function Dialog({
  testID,
  onClose,
  visible = true,
  children,
}: {
  testID: string;
  onClose: () => void;
  visible?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Overlay testID={testID} name={testID} onClose={onClose} visible={visible} place="center">
      <Pressable
        testID={testID}
        accessible={false}
        onPress={() => {}}
        style={{
          backgroundColor: colors.paperRaised,
          borderRadius: radii.lg,
          padding: space.lg,
          width: '100%',
          maxWidth: 380,
          alignSelf: 'center',
          gap: space.sm,
        }}
      >
        {children}
      </Pressable>
    </Overlay>
  );
}
