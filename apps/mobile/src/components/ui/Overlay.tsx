// The one place a floating layer is mounted: Modal, back button, scrim and tap-outside dismissal.
// Sheet, Dialog and Popover are the shapes built on it; nothing else renders a <Modal>.
import React from 'react';
import { BackHandler, Modal, Pressable, useWindowDimensions, View } from 'react-native';
import { registerOverlay } from '../../lib/stallWatchdog';
import { space, useTheme } from '../../lib/theme';

export type OverlayPlace = 'bottom' | 'center' | 'free';

export function Overlay({
  testID,
  name,
  onClose,
  visible = true,
  place,
  animation = 'fade',
  dim = true,
  dismissLabel = 'Dismiss',
  nonModal = false,
  children,
}: {
  /** Prefix of the scrim's test id: `${testID}-scrim`. */
  testID?: string;
  /** What the stall watchdog reports while this is open. */
  name: string;
  onClose: () => void;
  visible?: boolean;
  /** `free` leaves placement to the child (a popover positions itself against the window). */
  place: OverlayPlace;
  animation?: 'fade' | 'slide';
  /** Shade the screen behind; popovers leave it clear. */
  dim?: boolean;
  dismissLabel?: string;
  /**
   * Draw over the window instead of in a Modal. On Android a Modal takes window focus and drops
   * the keyboard of the window beneath it; the composer's padlock menu opens mid-typing. Only
   * correct for a component flush with the screen's bottom edge: the scrim is sized to the window
   * and anchored to that edge, not measured.
   */
  nonModal?: boolean;
  children: React.ReactNode;
}): React.ReactElement | null {
  const colors = useTheme();
  const { height } = useWindowDimensions();

  React.useEffect(() => {
    if (!visible) return undefined;
    return registerOverlay(`${name} (${nonModal ? 'non-modal' : 'modal'})`);
  }, [name, nonModal, visible]);

  React.useEffect(() => {
    if (!nonModal || !visible) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [nonModal, visible, onClose]);

  const scrim = (
    <Pressable
      testID={testID === undefined ? undefined : `${testID}-scrim`}
      accessibilityLabel={dismissLabel}
      onPress={onClose}
      style={{
        flex: 1,
        justifyContent: place === 'bottom' ? 'flex-end' : place === 'center' ? 'center' : undefined,
        padding: place === 'center' ? space.xl : 0,
        backgroundColor: dim ? colors.shade : undefined,
      }}
    >
      {children}
    </Pressable>
  );

  if (nonModal) {
    if (!visible) return null;
    return (
      <View
        pointerEvents="box-none"
        style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height }}
      >
        {scrim}
      </View>
    );
  }
  return (
    <Modal visible={visible} transparent animationType={animation} onRequestClose={onClose}>
      {scrim}
    </Modal>
  );
}
