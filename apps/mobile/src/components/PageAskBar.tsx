// What a page's script puts to its agent, on the app's own control outside the page (spec/14
// § Artifacts — Page actions): the bar that asks, where nothing is sent until the user presses Send,
// and the quiet line under a page that sends by itself.

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { ASK_WHY, sendsLine, wordsOf, type AskGateControls, type PageAsk } from '@patch/client';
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
      {wordsOf(asks).map((line, i) => (
        <Text key={i} style={{ ...typography.body, color: colors.ink }}>
          {line}
        </Text>
      ))}
    </ScrollView>
  );
}

export function PageAskBar({
  asks,
  ready,
  why,
  canAlways,
  reachedEnd,
  send,
  discard,
  always,
}: Omit<AskGateControls, 'ask'>): React.ReactElement | null {
  const colors = useTheme();
  if (asks.length === 0) return null;
  const head = why === null ? null : ASK_WHY[why];
  return (
    <View
      testID="page-ask"
      style={{ padding: space.md, borderBottomWidth: 1, borderColor: colors.divider }}
    >
      {head === null ? null : (
        <Text style={{ ...typography.meta, color: colors.ink3 }}>{head}</Text>
      )}
      <AskText key={asks.map((a) => a.id).join()} asks={asks} reachedEnd={reachedEnd} />
      <ButtonRow>
        <SettingsButton
          testID="page-ask-discard"
          variant="quiet"
          label="Discard"
          onPress={discard}
        />
        {canAlways ? (
          <SettingsButton
            testID="page-ask-always"
            variant="quiet"
            label="Always send"
            disabled={!ready}
            onPress={always}
          />
        ) : null}
        <SettingsButton testID="page-ask-send" label="Send" disabled={!ready} onPress={send} />
      </ButtonRow>
    </View>
  );
}

/** The one line under a page that sends by itself: a press shows what went, and how to stop it. */
export function PageSendsLine(shown: AskGateControls): React.ReactElement | null {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  const line = sendsLine(shown);
  if (line === null) return null;
  const { waiting, sent, stop } = shown;
  return (
    <View
      testID="page-sends"
      style={{ paddingHorizontal: space.md, borderTopWidth: 1, borderColor: colors.divider }}
    >
      <Pressable
        testID="page-sends-line"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((o) => !o)}
        style={{ paddingVertical: space.sm }}
      >
        <Text style={{ ...typography.meta, color: colors.ink3 }}>{line}</Text>
      </Pressable>
      {open ? (
        <View style={{ paddingBottom: space.md }}>
          <ScrollView testID="page-sends-text" style={{ maxHeight: 160 }} persistentScrollbar>
            {wordsOf(waiting.length > 0 ? waiting : sent).map((text, i) => (
              <Text key={i} style={{ ...typography.body, color: colors.ink2 }}>
                {text}
              </Text>
            ))}
          </ScrollView>
          <ButtonRow>
            <SettingsButton
              testID="page-sends-stop"
              variant="quiet"
              label="Ask first"
              onPress={stop}
            />
          </ButtonRow>
        </View>
      ) : null}
    </View>
  );
}
