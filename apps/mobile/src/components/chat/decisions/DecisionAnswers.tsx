// A card's answers by kind (spec/15 § Decision cards): `yesno` two buttons, `choice` one outlined row per option,
// `multi` rows with a tick box and a Send, `text` Nothing to add, `answer` Got it, `form` Send answers once every
// required question has one. The dock and the Inbox draw the same answers; each says what an answer sends with it.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { DECISION_NOTHING_TO_ADD, decisionLabels, formLeft, type DecisionView } from '@patch/wire';
import { formOf, sendDecisionAnswer, useDeckStore } from '@patch/client';
import { fonts, radii, space, useTheme } from '../../../lib/theme';
import { useJustShown } from './useJustShown';

const NO_PICKS: readonly string[] = [];

export function DecisionAnswers({
  chatId,
  card,
  disabled,
  typed,
  onAnswer,
}: {
  chatId: string;
  card: DecisionView;
  /** Why no answer can be sent now, or null. */
  disabled: string | null;
  /** Words or files wait to be sent; an answer of its own fixed words would leave them for the next card. */
  typed: boolean;
  /** Answer with these picks, or with the ones already ticked when none are given. */
  onAnswer: (picks?: string[]) => void;
}): React.ReactElement | null {
  const colors = useTheme();
  const deck = useDeckStore((s) => s.decks[chatId]);
  const picks = deck?.picks[card.id] ?? NO_PICKS;
  const ready = useJustShown(card.id);
  const off = disabled !== null;
  const press = (go: () => void) => () => {
    if (!off && ready()) go();
  };
  const pill = {
    minHeight: 48,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.divider,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    opacity: off ? 0.4 : 1,
  };
  const label = { color: colors.ink, fontSize: 16, lineHeight: 22, fontFamily: fonts.bodyMedium };
  const filled = { ...pill, backgroundColor: colors.leaf, borderColor: colors.leaf };

  const button = (
    testID: string,
    text: string,
    onPress: () => void,
    primary: boolean,
    on = true,
  ): React.ReactElement => (
    <Pressable
      key={testID}
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: off || !on }}
      disabled={off || !on}
      onPress={press(onPress)}
      style={{ ...(primary ? filled : pill), flex: 1, opacity: off || !on ? 0.4 : 1 }}
    >
      <Text
        style={{ ...label, textAlign: 'center', color: primary ? colors.onAccent : colors.ink }}
      >
        {text}
      </Text>
    </Pressable>
  );

  const options = (card.options ?? []).map((opt, i) => {
    const on = picks.includes(opt);
    return (
      <Pressable
        key={opt}
        testID="decision-option"
        accessibilityRole={card.multi ? 'checkbox' : 'button'}
        accessibilityState={{ disabled: off, ...(card.multi ? { checked: on } : { selected: on }) }}
        disabled={off}
        onPress={press(() =>
          card.multi
            ? useDeckStore
                .getState()
                .setPicks(chatId, card.id, on ? picks.filter((p) => p !== opt) : [...picks, opt])
            : onAnswer([opt]),
        )}
        style={{
          minHeight: 52,
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingVertical: space.md,
          paddingHorizontal: space.md + 2,
          borderTopWidth: i === 0 ? 0 : 1,
          borderTopColor: colors.lineSoft,
          opacity: off ? 0.4 : 1,
        }}
      >
        {card.multi ? (
          <View
            style={{
              width: 22,
              height: 22,
              borderRadius: radii.sm,
              borderWidth: 1.5,
              borderColor: on ? colors.leaf : colors.ink3,
              backgroundColor: on ? colors.leaf : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {on ? <Check size={15} color={colors.onAccent} /> : null}
          </View>
        ) : null}
        <Text style={{ ...label, flex: 1 }}>{opt}</Text>
        {!card.multi && on ? <Check size={18} color={colors.leaf} /> : null}
      </Pressable>
    );
  });

  switch (card.kind) {
    case 'yesno':
      return (
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          {decisionLabels(card).map((l, i) =>
            button(i === 0 ? 'decision-yes' : 'decision-no', l, () => onAnswer([l]), i === 0),
          )}
        </View>
      );
    case 'choice':
      return (
        <View style={{ gap: space.sm }}>
          <View
            style={{
              borderWidth: 1,
              borderColor: colors.divider,
              borderRadius: radii.lg - 2,
              overflow: 'hidden',
            }}
          >
            {options}
          </View>
          {card.multi ? (
            <View style={{ flexDirection: 'row' }}>
              {button('decision-send', 'Send', () => onAnswer(), true, picks.length > 0)}
            </View>
          ) : null}
        </View>
      );
    case 'text':
      return (
        <View style={{ flexDirection: 'row' }}>
          {button(
            'decision-nothing',
            'Nothing to add',
            () => void sendDecisionAnswer(chatId, card, { text: DECISION_NOTHING_TO_ADD }),
            false,
            !typed,
          )}
        </View>
      );
    case 'answer':
      return (
        <View style={{ flexDirection: 'row' }}>
          {button('decision-got-it', 'Got it', () => onAnswer(), true)}
        </View>
      );
    case 'form':
      return (
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
          <View style={{ minWidth: 160 }}>
            {button(
              'decision-send',
              'Send answers',
              () => onAnswer(),
              true,
              formLeft(card.questions ?? [], formOf(deck, card) ?? []) === 0,
            )}
          </View>
        </View>
      );
    case 'todo':
      return null;
    default:
      return (
        <Text testID="decision-unsupported" style={{ color: colors.ink3, fontSize: 14 }}>
          This card needs a newer app. You can dismiss it.
        </Text>
      );
  }
}
