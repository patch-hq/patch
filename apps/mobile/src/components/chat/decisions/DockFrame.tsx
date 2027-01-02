// The open card's shell (spec/15 § Decision cards): the head, then the body and the answers scrolling together. It is
// as tall as its content and no taller than the room the layout leaves it, so the head above and the composer below
// stay in view with the keyboard up. It takes half that room at most while a question waits in the transcript above.

import React from 'react';
import { ScrollView, View } from 'react-native';
import { requestCard } from '@patch/wire';
import { useChatStore } from '@patch/client';
import { radii, space, useTheme } from '../../../lib/theme';

export function DockFrame({
  chatId,
  testID,
  head,
  alone = false,
  children,
}: {
  chatId: string;
  testID: string;
  head: React.ReactNode;
  /** No transcript above to leave room for, as on a call's screen: a question that waits does not halve it. */
  alone?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const halved = useChatStore(
    (s) =>
      !alone &&
      (s.chats[chatId]?.pendingPermissions.some((p) => requestCard(p) === 'question') ?? false),
  );
  return (
    <View
      testID={testID}
      style={{
        flexShrink: 1,
        ...(halved ? { maxHeight: '50%' } : {}),
        minHeight: 0,
        marginHorizontal: 10,
        marginBottom: space.sm,
        borderRadius: radii.lg + 2,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
        overflow: 'hidden',
      }}
    >
      {head}
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: space.lg,
          paddingBottom: space.lg,
          gap: space.lg,
        }}
      >
        {children}
      </ScrollView>
    </View>
  );
}
