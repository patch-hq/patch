// The frame both apps' root layouts draw in: one safe-area frame (status bar on top,
// nav bar or keyboard below, counted once — nothing inside pads for the nav bar again),
// the strip behind the status bar, and the default body font.

import React from 'react';
import { StatusBar } from 'expo-status-bar';
import { Platform, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { rootBottomInset, useKeyboardHeight } from '../lib/keyboardInset';
import { useStatusBarTone } from '../lib/statusBarTone';
import { fonts, useTheme } from '../lib/theme';
import { PopoverHost } from './ui/PopoverHost';

/** The app's one safe-area frame: status bar on top, nav bar or keyboard below. */
export function RootFrame({
  background,
  children,
}: {
  background: string;
  children: React.ReactNode;
}): React.ReactElement {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const android = Platform.OS === 'android';
  const bottom = rootBottomInset(insets.bottom, android ? keyboard : 0);
  return (
    <PopoverHost top={insets.top} bottom={android ? bottom : Math.max(insets.bottom, keyboard)}>
      <View
        testID="root-frame"
        style={{
          flex: 1,
          backgroundColor: background,
          paddingTop: insets.top,
          paddingBottom: bottom,
        }}
      >
        {children}
      </View>
    </PopoverHost>
  );
}

/**
 * The strip behind the status bar: `paper`, or white while a screen whose own top
 * bar is white is focused (lib/statusBarTone.ts), so the two read as one block.
 * Drawn over the root wrapper's top inset: the app is edge-to-edge, so this is
 * the only status-bar colour there is; <StatusBar> only chooses the glyph tone.
 */
export function StatusBarStrip({
  scheme,
}: {
  scheme: string | null | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const tone = useStatusBarTone((s) => s.tone);
  const color = tone === 'raised' ? colors.paperRaised : colors.paper;
  return (
    <>
      <View
        testID="status-bar-strip"
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: insets.top,
          backgroundColor: color,
        }}
      />
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
    </>
  );
}

/**
 * Apply Inter as the default body font for any <Text> without an explicit
 * fontFamily, by mutating the Text defaultProps. The faces are embedded in
 * the binary (spec/15 § Display font), so the name resolves from the first
 * frame and every measurement is made in the face that is drawn.
 */
export function useDefaultTextStyle(): void {
  const colors = useTheme();
  type TextWithDefaults = typeof Text & {
    defaultProps?: { style?: { fontFamily?: string; color?: string } };
  };
  const T = Text as TextWithDefaults;
  T.defaultProps = T.defaultProps ?? {};
  T.defaultProps.style = { fontFamily: fonts.body, color: colors.ink };
}
