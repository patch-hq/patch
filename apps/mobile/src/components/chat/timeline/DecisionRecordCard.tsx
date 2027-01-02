// An answer turn (spec/09 § `patch_decide`) drawn as a decision record, not a user bubble:
// kind label and title on one line, the answer (or a form's questions and answers) under it, then any edited draft
// and note.

import React from 'react';
import { Text, View } from 'react-native';
import { QUESTION_UNANSWERED, type DecisionRecord } from '@patch/wire';
import { ContextDisclosure } from '../../ContextDisclosure';
import { fonts, radii, space, textMin, typography, useTheme } from '../../../lib/theme';

export const KIND_LABEL: Record<DecisionRecord['kind'], string> = {
  answer: 'Answer',
  decision: 'Decision',
  ticked: 'Ticked',
};

/** The card every record is drawn on: its kind and title on one line, then what follows. */
export function RecordFrame({
  kind,
  title,
  queued = false,
  children,
}: {
  kind: string;
  title: string;
  queued?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="decision-record"
      style={{
        alignSelf: 'flex-end',
        maxWidth: '85%',
        marginBottom: space.sm,
        gap: space.xs,
        padding: space.md,
        borderRadius: radii.radius + 4,
        borderWidth: 1,
        borderColor: colors.lineSoft,
        backgroundColor: colors.paperRaised,
      }}
    >
      <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 22 }}>
        <Text
          testID="decision-record-kind"
          style={{ color: colors.permission, fontSize: textMin, fontFamily: fonts.bodyBold }}
        >
          {kind}
        </Text>
        {'  '}
        <Text testID="decision-record-title" style={{ fontFamily: fonts.bodyBold }}>
          {title}
        </Text>
        {queued ? (
          <Text testID="decision-record-queued" style={{ color: colors.ink3, fontSize: textMin }}>
            {'  Queued'}
          </Text>
        ) : null}
      </Text>
      {children}
    </View>
  );
}

export function DecisionRecordCard({
  record,
  turnText,
  queued = false,
}: {
  record: DecisionRecord;
  /** The exact turn the agent receives, folded under the record. */
  turnText: string;
  /** Not yet delivered: marked "Queued", with no cancel or edit (the card is already settled). */
  queued?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const body = { color: colors.ink2, fontSize: 15, lineHeight: 22, fontFamily: fonts.body };
  return (
    <RecordFrame
      kind={record.form ? 'Answers' : KIND_LABEL[record.kind]}
      title={record.title}
      queued={queued}
    >
      {record.answer !== null ? (
        <Text testID="decision-record-answer" style={{ ...body, color: colors.ink }}>
          {record.answer}
        </Text>
      ) : null}
      {record.form ? (
        <View testID="decision-record-form">
          {record.form.map(({ question, answer }, i) => (
            <View
              key={i}
              style={{
                paddingVertical: space.xs + 1,
                borderTopWidth: 1,
                borderTopColor: colors.lineSoft,
              }}
            >
              <Text style={{ ...typography.secondary, color: colors.ink2 }}>{question}</Text>
              <Text
                style={{
                  ...body,
                  color: answer === QUESTION_UNANSWERED ? colors.ink3 : colors.ink,
                }}
              >
                {answer}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {record.draft !== null ? (
        <Text testID="decision-record-draft" style={body}>
          {`Edited draft: ${record.draft}`}
        </Text>
      ) : null}
      {record.note !== null ? (
        <Text testID="decision-record-note" style={body}>
          {record.kind === 'answer' ? `Reply: ${record.note}` : `Note: ${record.note}`}
        </Text>
      ) : null}
      <ContextDisclosure
        testID="decision-record-received"
        summary="What the agent received"
        text={turnText}
      />
    </RecordFrame>
  );
}
