// The soft keyboard's height on Android, for the root layout to pad by.
//
// Up to SDK 52 the window was `adjustResize`: Android shrank the whole window
// when the keyboard opened, so every screen's bottom row (the chat composer,
// the pairing code field, the new-chat box) moved up above it for free. SDK 58
// draws edge-to-edge (targetSdk 36), and an edge-to-edge window is NEVER
// resized for the keyboard — the keyboard just covers the bottom of the app,
// and the field being typed in is hidden behind it.
//
// So the app does the resize itself, once, at the root: the root view's bottom
// padding is the navigation bar inset plus the keyboard height. React Native
// reports the keyboard's height ABOVE the navigation bar (its IME inset minus
// the system-bar inset), so the two add up to the keyboard's top edge.
// Every in-tree screen gets the old behaviour back without knowing about it;
// nothing else in the tree should pad for the keyboard on Android. iOS keeps
// its per-screen KeyboardAvoidingViews and gets 0 here.

import React from 'react';
import { Keyboard, Platform, type KeyboardEvent } from 'react-native';

/** Bottom padding for the root: the nav bar, plus the keyboard above it when it is up. */
export function rootBottomInset(navBarInset: number, keyboardHeight: number): number {
  return navBarInset + keyboardHeight;
}

/** The keyboard's current height in dp on Android; always 0 on iOS. */
export function useAndroidKeyboardHeight(): number {
  const [height, setHeight] = React.useState(0);
  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    const show = Keyboard.addListener('keyboardDidShow', (e: KeyboardEvent) =>
      setHeight(e.endCoordinates.height),
    );
    const hide = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}
