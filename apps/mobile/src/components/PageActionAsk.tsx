// What a page's script asks to put to its agent, on the app's own control outside the page
// (spec/14 § Artifacts — Page actions). Nothing is sent until the user presses Send.

import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { PageActionsAsked } from '@patch/client';
import { space, typography, useTheme } from '../lib/theme';
import { ButtonRow, SettingsButton } from './settings/ui';

export function PageActionAsk({
  actions,
  ready,
  send,
  discard,
}: PageActionsAsked & { send: () => void; discard: () => void }): React.ReactElement | null {
  const colors = useTheme();
  if (actions.length === 0) return null;
  return (
    <View
      testID="page-ask"
      style={{ padding: space.md, borderBottomWidth: 1, borderColor: colors.divider }}
    >
      <ScrollView style={{ maxHeight: 160 }}>
        {actions.map((a) => (
          <Text key={a.id} style={{ ...typography.body, color: colors.ink }}>
            {a.text}
          </Text>
        ))}
      </ScrollView>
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
