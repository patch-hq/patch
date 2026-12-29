// Render coverage for the bottom-tab layout (app/(tabs)/_layout.tsx). New
// chat is in the true centre + raised (a raised green button so the affordance is
// obvious for one-handed use) via a custom tabBarButton (NewChatTabButton)
// rather than the default icon+label cell that Chats/Jobs/Settings use.
// Files is a plain icon+label tab drawn by React Navigation.
//
// Tabs/Tabs.Screen are host nodes in the expo-router stub (no real
// navigator), so the tabBarIcon/tabBarButton render-prop functions are
// invoked directly here — that's the only way their bodies run under test.

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderRN, findAllHost, findHost, byType, byTestId, actSync } from './testUtils/render';
import { seedSettings } from './testUtils/settingsFixtures';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';

import { routerMock } from './stubs/expo-router';
import { FIRST_TAB, useNavStore, useTabsStore } from '@patch/client';
import { FILES_SUBJECT, resetTabs } from './testUtils/tabs';
import { useVoiceStore } from '../src/stores/voiceStore';
import TabLayout from '../app/(tabs)/_layout';

describe('TabLayout — screen options', () => {
  // the user's order: New chat is the raised button in the true centre (index 2 of
  // 5), with Files as a plain tab to its right.
  it('renders the five tab screens in order (chats, jobs, new-chat, files, settings)', () => {
    const r = renderRN(<TabLayout />);
    const screens = findAllHost(r.root, byType('Tabs.Screen'));
    expect(screens.map((s) => s.props.name)).toEqual(['chats', 'jobs', 'new', 'files', 'settings']);
  });

  // Jobs is a bottom tab, not a Settings sub-screen (spec/15 § Navigation
  // shell). It is a real destination — no tabPress interception, unlike New
  // chat — so tapping it focuses the Jobs tab rather than pushing a route.
  it('the jobs tab is a real destination with a Clock glyph and no press interception', () => {
    const r = renderRN(<TabLayout />);
    const screens = findAllHost(r.root, byType('Tabs.Screen'));
    const jobs = screens.find((s) => s.props.name === 'jobs')!;
    expect(jobs.props.options.title).toBe('Jobs');
    const icon = jobs.props.options.tabBarIcon({ color: '#111', size: 20 });
    expect(icon.type.displayName ?? icon.type.name).toBe('Clock');
    expect(jobs.props.listeners).toBeUndefined();
  });

  // A long label (Settings at 1.3x font scale) shrinks to fit its cell instead of being cut short.
  it('every tab label is one line that shrinks to fit rather than truncating', () => {
    const r = renderRN(<TabLayout />);
    const tabs = findHost(r.root, byType('Tabs'));
    const label = tabs.props.screenOptions.tabBarLabel({
      focused: false,
      color: '#111',
      position: 'below-icon',
      children: 'Settings',
    });
    expect(label.props).toMatchObject({
      numberOfLines: 1,
      adjustsFontSizeToFit: true,
      children: 'Settings',
    });
  });

  it('the chats tab icon renders a MessageCircle glyph', () => {
    const r = renderRN(<TabLayout />);
    const screens = findAllHost(r.root, byType('Tabs.Screen'));
    const chats = screens.find((s) => s.props.name === 'chats')!;
    const icon = chats.props.options.tabBarIcon({ color: '#111', size: 20 });
    expect(icon.type.displayName ?? icon.type.name).toBe('MessageCircle');
  });

  // The root layout already pads past the navigation bar. If the tab bar padded
  // it too, the bar would float above a second gap (the inset counted twice).
  it('the tab bar adds no bottom inset of its own (the root layout owns it)', () => {
    const r = renderRN(<TabLayout />);
    const tabs = findHost(r.root, byType('Tabs'));
    expect(tabs.props.safeAreaInsets).toEqual({ bottom: 0 });
  });

  it('the new-chat tab is the raised button in the true centre of the bar', () => {
    const r = renderRN(<TabLayout />);
    const screens = findAllHost(r.root, byType('Tabs.Screen'));
    const names = screens.map((s) => s.props.name);
    expect(names.indexOf('new')).toBe((names.length - 1) / 2);
    const newChat = screens.find((s) => s.props.name === 'new')!;
    expect(newChat.props.options.tabBarButton).toBeDefined();
  });

  // Files is a regular tab: an icon + title React Navigation draws like the
  // others, sitting right of New chat.
  it('the files tab is a regular tab immediately right of new-chat', () => {
    const r = renderRN(<TabLayout />);
    const screens = findAllHost(r.root, byType('Tabs.Screen'));
    const names = screens.map((s) => s.props.name);
    expect(names.indexOf('files')).toBe(names.indexOf('new') + 1);
    const files = screens.find((s) => s.props.name === 'files')!;
    expect(files.props.options.title).toBe('Files');
    expect(files.props.options.tabBarIcon).toBeDefined();
    expect(files.props.options.tabBarButton).toBeUndefined();
    expect(typeof files.props.listeners).toBe('function');
  });

  it('the bar is hidden while a file fills the Files tab, and back on folders', () => {
    const barOf = (): { display?: string } => {
      const r = renderRN(<TabLayout />);
      const files = findAllHost(r.root, byType('Tabs.Screen')).find(
        (s) => s.props.name === 'files',
      )!;
      return files.props.options.tabBarStyle;
    };
    resetTabs();
    expect(barOf().display).toBeUndefined();
    useTabsStore.getState().open(FILES_SUBJECT, { kind: 'file', hostId: 'h', path: '/a' });
    expect(barOf().display).toBe('none');
    useTabsStore.getState().activate(FILES_SUBJECT, FIRST_TAB);
    expect(barOf().display).toBeUndefined();
  });

  it('tapping the Files tab while on it returns to the top level', () => {
    resetTabs();
    useNavStore.getState().trailPush('h', '/a');
    useTabsStore.getState().open(FILES_SUBJECT, { kind: 'file', hostId: 'h', path: '/a/b' });
    const r = renderRN(<TabLayout />);
    const files = findAllHost(r.root, byType('Tabs.Screen')).find((s) => s.props.name === 'files')!;
    const { tabPress } = files.props.listeners({ navigation: { isFocused: () => false } });
    tabPress();
    expect(useNavStore.getState().trail).toHaveLength(1);
    files.props.listeners({ navigation: { isFocused: () => true } }).tabPress();
    expect(useNavStore.getState().trail).toEqual([]);
    expect(useTabsStore.getState().workspaces[0]!.activeId).toBe(FIRST_TAB);
  });

  it('the files tab icon renders a Folder glyph', () => {
    const r = renderRN(<TabLayout />);
    const screens = findAllHost(r.root, byType('Tabs.Screen'));
    const files = screens.find((s) => s.props.name === 'files')!;
    const icon = files.props.options.tabBarIcon({ color: '#111', size: 20 });
    expect(icon.type.displayName ?? icon.type.name).toBe('Folder');
  });

  // The New chat tab is an ACTION, not a destination. Letting it focus and
  // bouncing off it with <Redirect> is what left the app on a blank screen:
  // Redirect fires from useFocusEffect, so a tab that stays focused re-fires it
  // forever ("Maximum update depth exceeded"), which wedged the whole UI.
  it('the new-chat tab press is intercepted and pushes /new-chat instead of focusing', () => {
    const r = renderRN(<TabLayout />);
    const screens = findAllHost(r.root, byType('Tabs.Screen'));
    const newChat = screens.find((s) => s.props.name === 'new')!;
    const preventDefault = vi.fn();
    routerMock.push.mockClear();
    newChat.props.listeners.tabPress({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(routerMock.push).toHaveBeenCalledWith('/new-chat');
  });

  it('the settings tab icon renders a Settings glyph', () => {
    const r = renderRN(<TabLayout />);
    const screens = findAllHost(r.root, byType('Tabs.Screen'));
    const settings = screens.find((s) => s.props.name === 'settings')!;
    const icon = settings.props.options.tabBarIcon({ color: '#111', size: 20 });
    expect(icon.type.displayName ?? icon.type.name).toBe('Settings');
  });
});

describe('TabLayout — NewChatTabButton (raised plus)', () => {
  function renderNewChatButton(onPress = vi.fn()): ReturnType<typeof renderRN> {
    const r = renderRN(<TabLayout />);
    const screens = findAllHost(r.root, byType('Tabs.Screen'));
    const newChat = screens.find((s) => s.props.name === 'new')!;
    const NewChatTabButton = newChat.props.options.tabBarButton;
    return renderRN(<NewChatTabButton onPress={onPress} />);
  }

  it('tapping (onPress) forwards to the navigator-supplied onPress (pushes /new-chat via the tabPress listener)', () => {
    const onPress = vi.fn();
    const r = renderNewChatButton(onPress);
    const pressable = findHost(r.root, byType('Pressable'));
    actSync(() => {
      (pressable.props as { onPress: () => void }).onPress();
    });
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('long-pressing offers a voice call and a video call, each opening /new-chat asking for it', () => {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalCalls: true } });
    const r = renderNewChatButton();
    actSync(() => {
      findHost(r.root, byType('Pressable')).props.onLongPress();
    });
    routerMock.push.mockClear();
    actSync(() => {
      findHost(r.root, byTestId('new-chat-menu-video')).props.onPress();
    });
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/new-chat',
      params: { call: 'video' },
    });
    expect(findAllHost(r.root, byTestId('new-chat-menu-call'))).toHaveLength(0);
  });

  it('has no long-press while experimental features are off', () => {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalCalls: false } });
    const r = renderNewChatButton();
    expect(findHost(r.root, byType('Pressable')).props.onLongPress).toBeUndefined();
  });

  it('renders the accessibility label for the raised new-chat button', () => {
    const r = renderNewChatButton();
    const pressable = findHost(r.root, byType('Pressable'));
    expect(pressable.props.accessibilityLabel).toBe('New chat');
  });
});

// spec/15 § Voice states — the call strip is pinned by the app shell, so the
// tab layout carries no on-call pill of its own.
describe('TabLayout — no on-call pill', () => {
  it('floats nothing while a call is open', () => {
    useVoiceStore.setState({
      activeSession: { sessionId: 's', chatId: 'thread_manager', audioUrl: '/a', startedAt: 0 },
      callPhase: 'listening',
      callError: null,
      callMode: 'call',
      callConnectedAt: null,
    });
    const r = renderRN(<TabLayout />);
    expect(r.root.findAll((i) => i.props['testID'] === 'call-pill')).toHaveLength(0);
    actSync(() => r.unmount());
    useVoiceStore.setState({ activeSession: null });
  });
});

it('guards a direct launch into tabs when the saved server is missing', async () => {
  const { clearRoute } = await import('../src/config');
  const { seedRoute } = await import('./stubs/mmkv');
  clearRoute();
  try {
    const r = renderRN(<TabLayout />);
    expect(findHost(r.root, byType('Redirect')).props.href).toBe('/pair');
    expect(findAllHost(r.root, byType('Tabs'))).toHaveLength(0);
  } finally {
    seedRoute();
  }
});
