// The Chats tab's slim header (spec/15 ## Chats tab § Header): the wordmark with its
// connection dot on the left; the lifecycle menu (⋯), notifications and search on the
// right. Searching swaps the row's content for the search field and a close button.
// Fixed at HEADER_HEIGHT either way, so opening search never shifts the list.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { Bell, MoreHorizontal, Search, X } from 'lucide-react-native';
import { CHATS_SEARCH_PLACEHOLDER } from '../../lib/labels';
import { connectionDotColor, hostsDown, hostsDownSummary } from '../../lib/connection';
import { fonts, space, TAP_TARGET, typography, useTheme } from '../../lib/theme';
import { usePresenceStore } from '../../stores/presenceStore';
import { useNotificationsStore } from '../../stores/notificationsStore';
import { showNotificationsDrawer } from '../NotificationsDrawer';

export const HEADER_HEIGHT = TAP_TARGET;
const ICON = 20;

export function ChatsHeader({
  searching,
  query,
  onQuery,
  onOpenSearch,
  onCloseSearch,
  menuOpen,
  onToggleMenu,
}: {
  searching: boolean;
  query: string;
  onQuery: (q: string) => void;
  onOpenSearch: () => void;
  onCloseSearch: () => void;
  menuOpen: boolean;
  onToggleMenu: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  // The dot reflects the WS link ONLY (spec/15 § Offline / error states); the
  // host being down is its own app-level banner, never this dot.
  const conn = usePresenceStore((s) => s.connection);
  const hosts = usePresenceStore((s) => s.hosts);
  const unread = useNotificationsStore((s) => s.unread);
  const hostDown = conn === 'connected' && hostsDown(hosts).length > 0;
  const dotColor = connectionDotColor(conn, colors, hostDown);
  // Side by side, never overlapping: each button is its own TAP_TARGET square.
  const iconButton = {
    width: TAP_TARGET,
    height: TAP_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
  return (
    <View
      testID="chats-header"
      style={{
        height: HEADER_HEIGHT,
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: space.lg,
        // The last button's glyph, not its tap area, lines up with the rows' right-hand content.
        paddingRight: space.lg - (TAP_TARGET - ICON) / 2,
      }}
    >
      {searching ? (
        <>
          <TextInput
            autoFocus
            value={query}
            onChangeText={onQuery}
            returnKeyType="search"
            onKeyPress={(e) => {
              if (e.nativeEvent.key === 'Escape') onCloseSearch();
            }}
            placeholder={CHATS_SEARCH_PLACEHOLDER}
            placeholderTextColor={colors.ink3}
            accessibilityLabel="chats-search"
            style={{
              flex: 1,
              color: colors.ink,
              fontFamily: fonts.body,
              fontSize: 15,
              paddingVertical: 0,
            }}
          />
          <Pressable
            onPress={onCloseSearch}
            accessibilityRole="button"
            accessibilityLabel="Close search"
            style={iconButton}
          >
            <X size={ICON} color={colors.ink2} />
          </Pressable>
        </>
      ) : (
        <>
          <Text style={{ ...typography.wordmark, color: colors.leafSoft }}>patch</Text>
          {/* Rides the wordmark's ascender, as on web (spec/14 § Sidebar §1).
              No dot at all before the first connect lands. */}
          {dotColor === null ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                hostDown ? `hosts down:\n${hostsDownSummary(hosts)}` : 'connection state'
              }
              testID={hostDown ? 'connection-dot-host-down' : `connection-dot-${conn}`}
              onPress={() => router.push('/settings/hosts' as Href)}
              style={{ width: TAP_TARGET, height: TAP_TARGET, justifyContent: 'center' }}
            >
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: dotColor,
                  marginLeft: space.xs,
                  marginBottom: space.md,
                }}
              />
            </Pressable>
          )}
          <View style={{ flex: 1 }} />
          <Pressable
            testID="chats-menu-button"
            onPress={onToggleMenu}
            accessibilityRole="button"
            accessibilityLabel="Archived, hidden and more"
            accessibilityState={{ expanded: menuOpen }}
            style={iconButton}
          >
            <MoreHorizontal size={ICON} color={menuOpen ? colors.leafSoft : colors.ink2} />
          </Pressable>
          <Pressable
            onPress={showNotificationsDrawer}
            accessibilityRole="button"
            accessibilityLabel={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
            style={iconButton}
          >
            <Bell size={ICON} color={unread > 0 ? colors.ink : colors.ink2} />
          </Pressable>
          <Pressable
            onPress={onOpenSearch}
            accessibilityRole="button"
            accessibilityLabel="Search chats"
            style={iconButton}
          >
            <Search size={ICON} color={colors.ink2} />
          </Pressable>
        </>
      )}
    </View>
  );
}
