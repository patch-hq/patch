// The frame every Settings page is drawn in (design/settings-redesign, phone
// layout): a back arrow, the page title and its intro, then the page's groups.
//
// A page is pushed on the root stack ABOVE the tabs, so no tab bar sits under
// it. Both insets are already claimed app-wide by the root frame (RootFrame.tsx:
// status bar on top, navigation bar below), so nothing here pads for either.

import React from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type HostInstance,
  type ScrollViewInstance,
} from 'react-native';
import { ArrowLeft } from 'lucide-react-native';
import { isVoiceApp } from '../../lib/appVariant';
import { useGoBack } from '../../lib/goBack';
import { fonts, space, textMin, useTheme } from '../../lib/theme';
import { RevealContext } from './SettingAnchor';

export function SettingsPage({
  title,
  intro,
  experimental = false,
  testID,
  right,
  children,
}: {
  title: string;
  intro?: string;
  experimental?: boolean;
  testID: string;
  /** The screen's one main action, on the title row (an editor's Save). */
  right?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const scroll = React.useRef<ScrollViewInstance>(null);
  const content = React.useRef<HostInstance>(null);
  const reveal = React.useCallback((view: HostInstance): void => {
    if (content.current === null) return;
    view.measureLayout(content.current, (_x, y) =>
      scroll.current?.scrollTo({ y: Math.max(0, y - space.xl), animated: false }),
    );
  }, []);
  const goBack = useGoBack(isVoiceApp() ? '/voice' : '/(tabs)/settings');
  return (
    <View testID={testID} style={{ flex: 1, backgroundColor: colors.paper }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: space.sm,
          paddingTop: space.md,
          paddingBottom: space.sm,
          paddingHorizontal: space.md,
        }}
      >
        <Pressable
          testID="settings-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={goBack}
          hitSlop={space.sm}
          style={{ paddingVertical: space.xs, paddingRight: space.xs }}
        >
          <ArrowLeft size={22} color={colors.ink2} />
        </Pressable>
        <Text
          testID="settings-page-title"
          accessibilityRole="header"
          numberOfLines={1}
          style={{
            flex: 1,
            fontFamily: fonts.display,
            fontSize: 22,
            lineHeight: 28,
            color: colors.ink,
          }}
        >
          {title}
        </Text>
        {experimental ? (
          <Text
            testID="settings-experimental-tag"
            style={{
              fontFamily: fonts.bodyMedium,
              fontSize: textMin,
              color: colors.waiting,
              backgroundColor: colors.waitingTint,
              borderRadius: 12,
              overflow: 'hidden',
              paddingHorizontal: space.sm,
              paddingVertical: 2,
            }}
          >
            Experimental
          </Text>
        ) : null}
        {right}
      </View>
      {intro ? (
        <Text
          testID="settings-intro"
          style={{
            fontFamily: fonts.body,
            fontSize: 15,
            lineHeight: 21,
            color: colors.ink3,
            paddingHorizontal: space.md,
            paddingBottom: space.sm,
          }}
        >
          {intro}
        </Text>
      ) : null}
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: space.md,
          paddingTop: space.sm,
          paddingBottom: space.xl,
        }}
        keyboardShouldPersistTaps="handled"
      >
        <View ref={content}>
          <RevealContext.Provider value={reveal}>{children}</RevealContext.Provider>
        </View>
      </ScrollView>
    </View>
  );
}
