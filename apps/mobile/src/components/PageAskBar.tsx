// What a page's script asks to put to its agent, on the app's own control outside the page
// (spec/14 § Artifacts — Page actions). Nothing is sent until the user presses Send.

import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { AskGateControls, PageAsk } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';
import { ButtonRow, SettingsButton } from './settings/ui';

/** The text, which says when its end has been on screen. Drawn anew for each change of it. */
function AskText({
  asks,
  reachedEnd,
}: {
  asks: readonly PageAsk[];
  reachedEnd: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const at = React.useRef({ shown: 0, whole: Infinity, from: 0 });
  const look = (seen: Partial<typeof at.current>): void => {
    Object.assign(at.current, seen);
    const { shown, whole, from } = at.current;
    if (shown > 0 && from + shown >= whole - 2) reachedEnd();
  };
  return (
    <ScrollView
      testID="page-ask-text"
      style={{ maxHeight: 160 }}
      persistentScrollbar
      scrollEventThrottle={50}
      onLayout={(e) => look({ shown: e.nativeEvent.layout.height })}
      onContentSizeChange={(_w, whole) => look({ whole })}
      onScroll={(e) => look({ from: e.nativeEvent.contentOffset.y })}
    >
      {asks.map((a) => (
        <Text key={a.id} style={{ ...typography.body, color: colors.ink }}>
          {a.text}
        </Text>
      ))}
    </ScrollView>
  );
}

export function PageAskBar({
  asks,
  ready,
  reachedEnd,
  send,
  discard,
}: Omit<AskGateControls, 'ask'>): React.ReactElement | null {
  const colors = useTheme();
  if (asks.length === 0) return null;
  return (
    <View
      testID="page-ask"
      style={{ padding: space.md, borderBottomWidth: 1, borderColor: colors.divider }}
    >
      <AskText key={asks.map((a) => a.id).join()} asks={asks} reachedEnd={reachedEnd} />
      <ButtonRow>
        <SettingsButton
          testID="page-ask-discard"
          variant="quiet"
          label="Discard"
          onPress={discard}
        />
        <SettingsButton testID="page-ask-send" label="Send" disabled={!ready} onPress={send} />
      </ButtonRow>
    </View>
  );
}
