// The open card (spec/15 § Decision cards): the head, then the body and the answers scrolling together. It is as tall
// as its content and no taller than the room the layout leaves it, so the head above and the composer below stay in
// view with the keyboard up. It takes half that room at most while a request waits in the transcript above it.

import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useChatStore, waitingCards } from '@patch/client';
import type { DecisionView } from '@patch/wire';
import { radii, space, textMin, useTheme } from '../../../lib/theme';
import { DRAFT_EMPTY, type Answering } from './answering';
import { DecisionAnswers } from './DecisionAnswers';
import { DecisionBody } from './DecisionBody';
import { DecisionHead } from './DecisionHead';

export function DecisionCardView({
  chatId,
  answering,
  shown,
  typed,
  onAnswer,
}: {
  chatId: string;
  answering: Answering;
  typed: boolean;
  shown: readonly DecisionView[];
  onAnswer: (card: DecisionView, picks?: string[]) => void;
}): React.ReactElement {
  const colors = useTheme();
  const { card } = answering;
  const requestWaits = useChatStore(
    (s) => waitingCards(s.chats[chatId], s.timelines[chatId] ?? []) !== null,
  );
  const emptied = answering.draft?.trim() === '' ? DRAFT_EMPTY : null;
  return (
    <View
      testID="decision-card"
      style={{
        flexShrink: 1,
        ...(requestWaits ? { maxHeight: '50%' } : {}),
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
      <DecisionHead chatId={chatId} card={card} shown={shown} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: space.lg,
          paddingBottom: space.lg,
          gap: space.lg,
        }}
      >
        <DecisionBody chatId={chatId} card={card} />
        {emptied !== null ? (
          <Text
            testID="decision-error"
            accessibilityRole="alert"
            style={{ color: colors.red, fontSize: textMin }}
          >
            {emptied}
          </Text>
        ) : null}
        <DecisionAnswers
          chatId={chatId}
          card={card}
          disabled={emptied}
          typed={typed}
          onAnswer={(picks) => onAnswer(card, picks)}
        />
      </ScrollView>
    </View>
  );
}
