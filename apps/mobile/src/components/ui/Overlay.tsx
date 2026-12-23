// The one place a floating layer is mounted: Modal, back button, scrim and tap-outside dismissal.
// Sheet and Dialog are the shapes built on it.
import React from 'react';
import { Modal, Pressable } from 'react-native';
import { registerOverlay } from '../../lib/stallWatchdog';
import { fixed, space } from '../../lib/theme';
import { PopoverHost, type PopoverLayer } from './PopoverHost';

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

  // The back button reaches an open Modal here and nowhere else, so a popover inside it is closed from here.
  const popovers = React.useRef<PopoverLayer>(null);
  const onBack = (): void => {
    if (!popovers.current?.closeTop()) onClose();
  };

  return (
    <Modal visible={visible} transparent animationType={animation} onRequestClose={onBack}>
      <PopoverHost ref={popovers}>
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
      </PopoverHost>
    </Modal>
  );
}
