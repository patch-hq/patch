// The one place a full-screen view of something (an image, a page, a message's text) is mounted over a
// screen. It closes when a notification or a link opens a screen, which would otherwise be hidden behind it.
import React from 'react';
import { Modal, type ModalProps } from 'react-native';
import { registerViewer } from '../../lib/openViewers';

export function Viewer({
  onClose,
  visible = true,
  ...modal
}: Pick<ModalProps, 'testID' | 'visible' | 'transparent' | 'animationType' | 'children'> & {
  onClose: () => void;
}): React.ReactElement {
  React.useEffect(() => (visible ? registerViewer(onClose) : undefined), [visible, onClose]);
  return <Modal {...modal} visible={visible} onRequestClose={onClose} />;
}
