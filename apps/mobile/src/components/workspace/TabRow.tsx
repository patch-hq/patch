// The row of tabs under the top bar (spec/15 § Files): the subject first, each open file after it, and a fixed
// + that opens Open a file. Nothing is drawn while no file is open.

import { FIRST_TAB, useTabsStore, type FileRef, type PhoneWorkspace } from '@patch/client';
import React from 'react';
import { Pressable, ScrollView, Text, View, type LayoutChangeEvent } from 'react-native';
import { File, Folder, MessageSquare, Plus, X, type LucideIcon } from 'lucide-react-native';
import { AnchoredMenu } from '../AnchoredMenu';
import { usePopover } from '../ui/Popover';
import { baseName } from '../../lib/filePaths';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { SubjectContext, useOpenFileScreen, usePaneActive } from '../../lib/workspace';

const TAB_HEIGHT = 44;
/** How much of the tab before the active one shows when the row scrolls to it. */
const PEEK = 48;

export interface WorkspaceView {
  workspace: PhoneWorkspace | undefined;
  /** The subject's own tab: the chat's name, the draft's, the folder open in Files. */
  label: string;
}

export const WorkspaceContext = React.createContext<WorkspaceView>({
  workspace: undefined,
  label: '',
});

function WorkspaceTab({
  id,
  name,
  icon: Icon,
  active,
  onPress,
  onClose,
  onLayout,
}: {
  id: string;
  name: string;
  icon: LucideIcon;
  active: boolean;
  onPress: () => void;
  /** Absent on the first tab, which cannot be closed. */
  onClose: (() => void) | undefined;
  onLayout: ((e: LayoutChangeEvent) => void) | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const menu = usePopover();
  const color = active ? colors.ink : colors.ink3;
  return (
    <View
      ref={menu.ref}
      collapsable={false}
      onLayout={onLayout}
      style={{
        flexDirection: 'row',
        height: TAB_HEIGHT,
        borderTopLeftRadius: radii.md,
        borderTopRightRadius: radii.md,
        backgroundColor: active ? colors.paper : 'transparent',
      }}
    >
      <Pressable
        testID={`tab-${id}`}
        accessibilityRole="tab"
        accessibilityLabel={name}
        accessibilityState={{ selected: active }}
        onPress={onPress}
        onLongPress={onClose && menu.open}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.xs + 2,
          maxWidth: 170,
          paddingHorizontal: space.md,
        }}
      >
        <Icon size={16} color={color} />
        <Text numberOfLines={1} style={{ ...typography.meta, flexShrink: 1, color }}>
          {name}
        </Text>
      </Pressable>
      {active && onClose ? (
        <Pressable
          testID="tab-close"
          accessibilityRole="button"
          accessibilityLabel={`Close ${name}`}
          onPress={onClose}
          style={{
            width: 36,
            marginLeft: -space.sm,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <X size={16} color={colors.ink3} />
        </Pressable>
      ) : null}
      {onClose ? (
        <AnchoredMenu
          of={menu}
          items={[{ id: 'close', label: 'Close tab', icon: X, testID: 'tab-menu-close' }]}
          onSelect={onClose}
        />
      ) : null}
    </View>
  );
}

export function TabRow({
  onClose,
}: {
  /** Closes the file this row is drawn over; absent over the first tab, which cannot be closed. */
  onClose?: () => void;
}): React.ReactElement | null {
  const colors = useTheme();
  const subject = React.useContext(SubjectContext);
  const { workspace, label } = React.useContext(WorkspaceContext);
  const openFileScreen = useOpenFileScreen();
  const showing = usePaneActive();
  const strip = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  // Every pane has the row; only the one in front draws it.
  if (!showing || !subject || !workspace || workspace.tabs.length < 2) return null;
  const FirstIcon = subject.kind === 'files' ? Folder : MessageSquare;
  return (
    <View testID="tab-row" style={{ flexDirection: 'row', backgroundColor: colors.lineSoft }}>
      <ScrollView
        ref={strip}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: space.xs, paddingTop: space.xs, paddingHorizontal: space.sm }}
      >
        {workspace.tabs.map(({ id, ref }) => {
          const first = id === FIRST_TAB;
          const active = id === workspace.activeId;
          const name = first ? label : baseName((ref as FileRef).path);
          return (
            <WorkspaceTab
              key={id}
              id={id}
              name={name}
              icon={first ? FirstIcon : File}
              active={active}
              onPress={() => useTabsStore.getState().activate(subject, id)}
              onClose={
                first
                  ? undefined
                  : active
                    ? onClose
                    : () => useTabsStore.getState().close(subject, id)
              }
              onLayout={
                active
                  ? (e) =>
                      strip.current?.scrollTo({
                        x: Math.max(0, e.nativeEvent.layout.x - PEEK),
                        animated: false,
                      })
                  : undefined
              }
            />
          );
        })}
      </ScrollView>
      <Pressable
        testID="tab-add"
        accessibilityRole="button"
        accessibilityLabel="Open a file"
        onPress={() => openFileScreen()}
        style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
      >
        <Plus size={20} color={colors.ink2} />
      </Pressable>
    </View>
  );
}
