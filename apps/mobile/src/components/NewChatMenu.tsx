// The new-chat header's ⋯ (spec/15 § New chat flow): Open a file, once a project is chosen, and Start hands-free.

import React from 'react';
import { Ear, FileSearch, MoreHorizontal } from 'lucide-react-native';
import { AnchoredMenu, type AnchoredMenuEntry } from './AnchoredMenu';
import { HeaderButton } from './ScreenHeader';
import { usePopover } from './ui/Popover';
import { useTheme } from '../lib/theme';
import { useOpenFileScreen } from '../lib/workspace';

export function NewChatMenu({
  canOpenFile,
  handsFree,
}: {
  canOpenFile: boolean;
  /** Starts hands-free; null where calls are off. */
  handsFree: (() => void) | null;
}): React.ReactElement | null {
  const colors = useTheme();
  const menu = usePopover();
  const openFileScreen = useOpenFileScreen();
  const items: AnchoredMenuEntry[] = [
    ...(canOpenFile
      ? [{ id: 'open-file', label: 'Open a file', icon: FileSearch, testID: 'new-chat-open-file' }]
      : []),
    ...(handsFree
      ? [{ id: 'hands-free', label: 'Start hands-free', icon: Ear, testID: 'new-chat-hands-free' }]
      : []),
  ];
  if (items.length === 0) return null;
  return (
    <>
      <HeaderButton
        ref={menu.ref}
        testID="new-chat-more"
        label="More"
        icon={<MoreHorizontal size={22} color={colors.ink} />}
        onPress={menu.open}
      />
      <AnchoredMenu
        of={menu}
        items={items}
        onSelect={(id) => (id === 'open-file' ? openFileScreen() : handsFree?.())}
      />
    </>
  );
}
