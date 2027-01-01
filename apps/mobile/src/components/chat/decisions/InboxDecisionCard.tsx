// A decision card in the Inbox (spec/15 § Inbox and reports): the dock's body and answers, with a text field of its
// own under them, since the Inbox has no composer. It sends through the same answer path.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Send, X } from 'lucide-react-native';
import { answerPlaceholder, type DecisionView } from '@patch/wire';
import { cardAnswerFor, sendDecisionAnswer, useDeckStore, useShownCards } from '@patch/client';
import { fonts, radii, space, textMin, useTheme } from '../../../lib/theme';
import { CardIcon, InboxCardHead } from '../../InboxCardHead';
import { SEND_SIZE } from '../../composer/metrics';
import { answeringFor, DRAFT_EMPTY } from './answering';
import { DecisionAnswers } from './DecisionAnswers';
import { DecisionBody } from './DecisionBody';
import { offerAllows } from './offer';
import { settleCard } from './settle';

export function InboxDecisionCard({
  chatId,
  card,
  chatName,
  at,
  onOpenChat,
}: {
  chatId: string;
  card: DecisionView;
  chatName: string;
  at: number;
  onOpenChat: () => void;
}): React.ReactElement | null {
  const colors = useTheme();
  const shown = useShownCards(chatId);
  const deck = useDeckStore((s) => s.decks[chatId]);
  const [text, setText] = React.useState('');
  // An answer on its way leaves the card, as in the dock; it is back if the answer does not go.
  if (!shown.some((c) => c.id === card.id)) return null;
  const answering = answeringFor(deck, card);
  const result = cardAnswerFor(answering, text, false);
  const emptied = answering.draft?.trim() === '' ? DRAFT_EMPTY : null;

  const send = async (picks?: string[]): Promise<void> => {
    const now = answeringFor(useDeckStore.getState().decks[chatId], card);
    const chosen = picks ?? now.picks;
    if (!(await offerAllows(card, chosen))) return;
    const typed = cardAnswerFor({ ...now, picks: chosen }, text, false);
    if (!typed.ok) {
      if (card.kind === 'answer' && text.trim() === '') {
        await settleCard(chatId, card.id, { action: 'answer' });
      }
      return;
    }
    const id = await sendDecisionAnswer(chatId, card, {
      text,
      picks: chosen,
      ...(now.draft !== undefined ? { draft: now.draft } : {}),
      ...(now.form !== undefined ? { form: now.form } : {}),
    });
    if (id !== null) setText('');
  };

  return (
    <View
      testID="decision-card"
      style={{
        borderRadius: radii.lg + 4,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
        overflow: 'hidden',
      }}
    >
      <InboxCardHead title={chatName} at={at} onOpenChat={onOpenChat}>
        <CardIcon
          testID="decision-dismiss"
          label="Dismiss"
          hint="Agent receives no response"
          icon={X}
          onPress={() => void settleCard(chatId, card.id, { action: 'dismiss' })}
        />
      </InboxCardHead>
      <View style={{ paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.lg }}>
        <DecisionBody chatId={chatId} card={card} />
        <DecisionAnswers
          chatId={chatId}
          card={card}
          disabled={emptied}
          typed={text.trim() !== ''}
          onAnswer={(picks) => void send(picks)}
        />
        {emptied !== null || (!result.ok && text.trim() !== '') ? (
          <Text
            testID="decision-error"
            accessibilityRole="alert"
            style={{ color: colors.red, fontSize: textMin }}
          >
            {emptied ?? (result.ok ? '' : result.problem)}
          </Text>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: space.sm }}>
          <TextInput
            testID="decision-text"
            multiline
            placeholder={answerPlaceholder(card.kind)}
            placeholderTextColor={colors.ink3}
            value={text}
            onChangeText={setText}
            style={{
              flex: 1,
              minHeight: 44,
              borderWidth: 1,
              borderColor: colors.divider,
              borderRadius: radii.pill,
              paddingHorizontal: space.md + 2,
              paddingVertical: space.sm + 3,
              fontSize: 15,
              fontFamily: fonts.body,
              color: colors.ink,
              backgroundColor: colors.paper,
            }}
          />
          <Pressable
            testID="decision-send-text"
            accessibilityRole="button"
            accessibilityLabel="Send"
            accessibilityState={{ disabled: !result.ok || emptied !== null }}
            disabled={!result.ok || emptied !== null}
            onPress={() => void send()}
            style={{
              width: SEND_SIZE,
              height: SEND_SIZE,
              borderRadius: radii.pill,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: !result.ok || emptied !== null ? colors.divider : colors.leaf,
            }}
          >
            <Send size={18} color={colors.onAccent} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}
