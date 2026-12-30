// A form card's questions (spec/15 § Decision cards → Form): each with the control its kind takes. Yes/no and
// multi-select are pills, a single choice opens a sheet of its options. What is picked or typed is kept on the deck by
// card, so it survives stepping away and is what Send answers takes.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import { formOf, useDeckStore } from '@patch/client';
import { QUESTION_YESNO, type DecisionQuestionView, type DecisionView } from '@patch/wire';
import { fonts, radii, space, typography, useTheme } from '../../../lib/theme';
import { PressableRow } from '../../ui/PressableRow';
import { Sheet } from '../../ui/Sheet';
import { SheetHeader } from '../../ui/SheetHeader';

type Change = (answer: string[]) => void;

function Pills({
  options,
  answer,
  multi,
  wide,
  onChange,
}: {
  options: readonly string[];
  answer: readonly string[];
  multi: boolean;
  /** Share the row equally (yes/no) rather than wrap at their own width. */
  wide: boolean;
  onChange: Change;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      {options.map((o) => {
        const on = answer.includes(o);
        return (
          <Pressable
            key={o}
            testID="form-pill"
            accessibilityRole={multi ? 'checkbox' : 'radio'}
            accessibilityState={{ checked: on }}
            accessibilityLabel={o}
            onPress={() =>
              onChange(
                multi ? (on ? answer.filter((a) => a !== o) : [...answer, o]) : on ? [] : [o],
              )
            }
            style={{
              ...(wide ? { flex: 1 } : {}),
              minHeight: 44,
              paddingHorizontal: space.lg,
              borderRadius: radii.pill,
              borderWidth: 1,
              borderColor: on ? colors.leaf : colors.divider,
              backgroundColor: on ? colors.leaf : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ ...typography.label, color: on ? colors.onAccent : colors.ink }}>
              {o}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Dropdown({
  q,
  answer,
  onChange,
}: {
  q: DecisionQuestionView;
  answer: readonly string[];
  onChange: Change;
}): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  const picked = answer[0];
  return (
    <>
      <Pressable
        testID="form-select"
        accessibilityRole="button"
        accessibilityLabel={q.question}
        accessibilityValue={{ text: picked ?? '' }}
        onPress={() => setOpen(true)}
        style={{
          minHeight: 44,
          flexDirection: 'row',
          alignItems: 'center',
          paddingLeft: space.md + 2,
          paddingRight: space.md,
          borderWidth: 1,
          borderColor: colors.divider,
          borderRadius: radii.radius + 2,
          backgroundColor: colors.paper,
        }}
      >
        <Text
          style={{
            flex: 1,
            ...typography.label,
            fontFamily: fonts.body,
            color: picked === undefined ? colors.ink3 : colors.ink,
          }}
        >
          {picked ?? (q.optional ? 'Optional' : 'Choose')}
        </Text>
        <ChevronDown size={18} color={colors.ink2} />
      </Pressable>
      {open ? (
        <Sheet testID="form-select-sheet" onClose={() => setOpen(false)}>
          <SheetHeader title={q.question} />
          <View>
            {(q.options ?? []).map((o) => (
              <PressableRow
                key={o}
                testID="form-select-option"
                label={o}
                current={o === picked}
                onPress={() => {
                  onChange(o === picked ? [] : [o]);
                  setOpen(false);
                }}
              />
            ))}
          </View>
        </Sheet>
      ) : null}
    </>
  );
}

function Control({
  q,
  answer,
  onChange,
}: {
  q: DecisionQuestionView;
  answer: readonly string[];
  onChange: Change;
}): React.ReactElement {
  const colors = useTheme();
  const field = {
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.radius + 2,
    paddingHorizontal: space.md + 2,
    paddingVertical: space.sm + 2,
    ...typography.label,
    fontFamily: fonts.body,
    color: colors.ink,
    backgroundColor: colors.paper,
  };
  switch (q.kind) {
    case 'yesno':
      return (
        <Pills options={QUESTION_YESNO} answer={answer} multi={false} wide onChange={onChange} />
      );
    case 'choice':
      return q.multi ? (
        <Pills options={q.options ?? []} answer={answer} multi wide={false} onChange={onChange} />
      ) : (
        <Dropdown q={q} answer={answer} onChange={onChange} />
      );
    case 'number':
      return (
        <TextInput
          testID="form-number"
          accessibilityLabel={q.question}
          keyboardType="decimal-pad"
          placeholder={q.optional ? 'Optional' : undefined}
          placeholderTextColor={colors.ink3}
          value={answer[0] ?? ''}
          onChangeText={(t) => onChange([t])}
          style={{ ...field, width: 110 }}
        />
      );
    case 'text':
      return (
        <TextInput
          testID="form-text"
          accessibilityLabel={q.question}
          multiline
          placeholder={q.optional ? 'Optional' : undefined}
          placeholderTextColor={colors.ink3}
          value={answer[0] ?? ''}
          onChangeText={(t) => onChange([t])}
          style={{ ...field, textAlignVertical: 'top' }}
        />
      );
    default:
      return (
        <Text testID="form-unsupported" style={{ ...typography.secondary, color: colors.ink3 }}>
          This question needs a newer app.
        </Text>
      );
  }
}

export function FormQuestions({
  chatId,
  card,
}: {
  chatId: string;
  card: DecisionView;
}): React.ReactElement {
  const colors = useTheme();
  const deck = useDeckStore((s) => s.decks[chatId]);
  const form = formOf(deck, card) ?? [];
  return (
    <View testID="form-questions">
      {(card.questions ?? []).map((q, i) => (
        <View
          key={i}
          testID="form-question"
          style={{
            gap: space.sm + 2,
            paddingVertical: space.md,
            borderTopWidth: i === 0 ? 0 : 1,
            borderTopColor: colors.lineSoft,
          }}
        >
          <Text
            style={{
              ...typography.label,
              lineHeight: 21,
              color: colors.ink,
            }}
          >
            {q.question}
          </Text>
          <Control
            q={q}
            answer={form[i] ?? []}
            onChange={(answer) => useDeckStore.getState().setFormAnswer(chatId, card.id, i, answer)}
          />
        </View>
      ))}
    </View>
  );
}
