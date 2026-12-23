// The one place a floating layer is mounted: Modal, back button, scrim and tap-outside dismissal.
// Sheet and Dialog are the shapes built on it.
import React from 'react';
import { Modal, Pressable } from 'react-native';
import { registerOverlay } from '../../lib/stallWatchdog';
import { fixed, space } from '../../lib/theme';

export type OverlayPlace = 'bottom' | 'center';

export function Overlay({
  testID,
  name,
  onClose,
  visible = true,
  place,
  animation = 'fade',
  dismissLabel = 'Dismiss',
  children,
}: {
  /** Prefix of the scrim's test id: `${testID}-scrim`. */
  testID?: string;
  /** What the stall watchdog reports while this is open. */
  name: string;
  onClose: () => void;
  visible?: boolean;
  place: OverlayPlace;
  animation?: 'fade' | 'slide';
  dismissLabel?: string;
  children: React.ReactNode;
}): React.ReactElement {
  React.useEffect(() => {
    if (!visible) return undefined;
    return registerOverlay(name);
  }, [name, visible]);

  return (
    <Modal visible={visible} transparent animationType={animation} onRequestClose={onClose}>
      <Pressable
        testID={testID === undefined ? undefined : `${testID}-scrim`}
        accessibilityLabel={dismissLabel}
        onPress={onClose}
        style={{
          flex: 1,
          justifyContent: place === 'bottom' ? 'flex-end' : 'center',
          padding: place === 'center' ? space.xl : 0,
          backgroundColor: fixed.backdrop,
        }}
      >
        {children}
      </Pressable>
    </Modal>
  );
}
