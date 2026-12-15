// An answer turn (spec/09 § `patch_decide`) drawn as a decision record, not a user bubble:
// kind label and title on one line, the answer under it, then any edited draft and note.

import React from 'react';
import { Text, View } from 'react-native';
import type { DecisionRecord } from '@patch/wire';
import { fonts, radii, space, textMin, useTheme } from '../../../lib/theme';

export function DecisionRecordCard({ record }: { record: DecisionRecord }): React.ReactElement {
  const colors = useTheme();
  const body = { color: colors.ink2, fontSize: 15, lineHeight: 22, fontFamily: fonts.body };
  return (
    <View
      testID="decision-record"
      style={{
        alignSelf: 'flex-end',
        maxWidth: '85%',
        marginBottom: space.sm,
        gap: space.xs,
        padding: space.md,
        borderRadius: radii.md + 4,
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
          {record.kind === 'answer' ? 'Answer' : 'Decision'}
        </Text>
        {'  '}
        <Text testID="decision-record-title" style={{ fontFamily: fonts.bodyBold }}>
          {record.title}
        </Text>
      </Text>
      {record.answer !== null ? (
        <Text testID="decision-record-answer" style={{ ...body, color: colors.ink }}>
          {record.answer}
        </Text>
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
    </View>
  );
}
