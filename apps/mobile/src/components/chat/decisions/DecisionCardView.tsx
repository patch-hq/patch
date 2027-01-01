// An open decision card: the head with its arrows and ⋯, the body, and the answers (spec/15 § Decision cards).

import React from 'react';
import { Text } from 'react-native';
import type { CardAnswering, DockItem } from '@patch/client';
import type { DecisionView } from '@patch/wire';
import { textMin, useTheme } from '../../../lib/theme';
import { DRAFT_EMPTY } from './answering';
import { DecisionAnswers } from './DecisionAnswers';
import { DecisionBody } from './DecisionBody';
import { DecisionMore, DockHead } from './DockHead';
import { DockFrame } from './DockFrame';

export function DecisionCardView({
  chatId,
  answering,
  items,
  typed,
  onAnswer,
}: {
  chatId: string;
  answering: CardAnswering;
  typed: boolean;
  items: readonly DockItem[];
  onAnswer: (card: DecisionView, picks?: string[]) => void;
}): React.ReactElement {
  const colors = useTheme();
  const { card } = answering;
  const emptied = answering.draft?.trim() === '' ? DRAFT_EMPTY : null;
  return (
    <DockFrame
      chatId={chatId}
      testID="decision-card"
      head={
        <DockHead
          deckKey={chatId}
          items={items}
          currentId={card.id}
          steps
          actions={
            <DecisionMore
              chatId={chatId}
              card={card}
              cards={items.flatMap((i) => (i.kind === 'decision' ? [i.card] : []))}
            />
          }
        />
      }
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
    </DockFrame>
  );
}
