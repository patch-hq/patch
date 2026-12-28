// Bottom-tab layout, left to right: Chats, Jobs, New chat, Files, Settings.
// New chat is the raised green button in the TRUE centre (third of five), so
// the primary action sits under the thumb for one-handed use. Files is an
// ordinary tab to its right, drawn like Chats/Jobs/Settings.

import { FIRST_TAB, useExperimental, useNavStore, useWorkspace } from '@patch/client';
import React from 'react';
import { Pressable, Text, View, type ColorValue } from 'react-native';
import { Redirect, Tabs, useRouter } from 'expo-router';
import {
  Clock,
  Folder,
  MessageCircle,
  Phone,
  Plus,
  Settings as SettingsIcon,
  Video,
} from 'lucide-react-native';
import { AnchoredMenu } from '../../src/components/AnchoredMenu';
import { usePopover } from '../../src/components/ui/Popover';
import { fixed, fonts, radii, textMin, useTheme } from '../../src/lib/theme';
import { getRoute } from '../../src/config';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { FILES, showFirstTab } from '../../src/lib/workspace';

/** The tab bar's drawn height (its `tabBarStyle.height`) — the pill floats above it. */
const TAB_BAR_HEIGHT = 64;
void SPECIAL_THREAD_IDS; // imported for side-effect of forcing wire dep into the bundle

// expo-router/react-navigation passes `BottomTabBarButtonProps` whose
// `onPress` signature is wider than ours. We just forward the call.
const NewChatTabButton = (props: {
  onPress?: (...args: unknown[]) => void;
}): React.ReactElement => {
  const colors = useTheme();
  const router = useRouter();
  const experimental = useExperimental('experimentalCalls');
  const callMenu = usePopover();
  return (
    // The tab CELL: flex:1 claims an equal fifth of the 5-tab bar, and its
    // centre-alignment places the fixed-size raised button on the cell centre.
    // Without this wrapper the bare 64px Pressable took only its own width
    // and hugged the LEFT of its slot.
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Pressable
        ref={callMenu.ref}
        onPress={() => {
          props.onPress?.();
        }}
        onLongPress={experimental ? callMenu.open : undefined}
        style={{
          top: -16,
          width: 64,
          height: 64,
          borderRadius: 32,
          backgroundColor: colors.leaf,
          alignItems: 'center',
          justifyContent: 'center',
          elevation: 6,
          shadowColor: fixed.shadow,
          shadowOpacity: 0.2,
          shadowRadius: 8,
        }}
        accessibilityLabel="New chat"
      >
        <View style={{ borderRadius: radii.radius }}>
          <Plus size={28} color={colors.onAccent} />
        </View>
      </Pressable>
      <AnchoredMenu
        of={callMenu}
        items={[
          { id: 'call', label: 'Voice call', icon: Phone, testID: 'new-chat-menu-call' },
          { id: 'video', label: 'Video call', icon: Video, testID: 'new-chat-menu-video' },
        ]}
        onSelect={(call) => router.push({ pathname: '/new-chat', params: { call } })}
      />
    </View>
  );
};

/** Every tab's label: one line, shrunk to fit its cell at large font scales, never cut short. */
function TabLabel({
  color,
  children,
}: {
  color: ColorValue;
  children: string;
}): React.ReactElement {
  return (
    <Text
      numberOfLines={1}
      adjustsFontSizeToFit
      style={{ color, fontFamily: fonts.bodyMedium, fontSize: textMin, textAlign: 'center' }}
    >
      {children}
    </Text>
  );
}

export default function TabLayout(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  // A file open in the Files tab fills the screen; folders keep the bar.
  const filesWorkspace = useWorkspace(FILES);
  const fileFilling = filesWorkspace !== undefined && filesWorkspace.activeId !== FIRST_TAB;
  if (getRoute() === null) return <Redirect href="/pair" />;
  const tabBarStyle = {
    backgroundColor: colors.paperRaised,
    borderTopColor: colors.lineSoft,
    height: TAB_BAR_HEIGHT,
  };
  return (
    <View style={{ flex: 1 }}>
      <Tabs
        // The root layout already pads past the navigation bar; the bar must not add
        // the same inset again (it would float above a second gap).
        safeAreaInsets={{ bottom: 0 }}
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: colors.leaf,
          tabBarInactiveTintColor: colors.ink3,
          tabBarStyle,
          tabBarLabel: TabLabel,
        }}
      >
        <Tabs.Screen
          name="chats"
          options={{
            title: 'Chats',
            tabBarIcon: ({ color, size }) => <MessageCircle size={size} color={color} />,
          }}
        />
        <Tabs.Screen
          name="jobs"
          options={{
            title: 'Jobs',
            tabBarIcon: ({ color, size }) => <Clock size={size} color={color} />,
          }}
        />
        <Tabs.Screen
          name="new"
          // New chat is an ACTION, not a tab you sit on: the press pushes the
          // full-screen flow (a root route, above the tab bar) and the tab itself
          // is never focused. Doing it the other way — letting the tab focus and
          // bouncing off it with <Redirect> — is what left the app on a blank
          // screen, because Redirect re-fires every time the tab regains focus.
          listeners={{
            tabPress: (e: { preventDefault: () => void }) => {
              e.preventDefault();
              router.push('/new-chat');
            },
          }}
          options={{
            title: 'New chat',
            tabBarButton: NewChatTabButton as unknown as never,
          }}
        />
        <Tabs.Screen
          name="files"
          // Tapping the tab while on it goes back to its top level.
          listeners={({ navigation }) => ({
            tabPress: () => {
              if (!navigation.isFocused()) return;
              useNavStore.getState().trailCutTo(-1);
              showFirstTab(FILES);
            },
          })}
          options={{
            title: 'Files',
            tabBarStyle: fileFilling ? { display: 'none' } : tabBarStyle,
            tabBarIcon: ({ color, size }) => <Folder size={size} color={color} />,
          }}
        />
        <Tabs.Screen
          name="settings"
          options={{
            title: 'Settings',
            tabBarIcon: ({ color, size }) => <SettingsIcon size={size} color={color} />,
          }}
        />
      </Tabs>
    </View>
  );
}
