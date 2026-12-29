// What a person approves when an agent asks for a sensitive action (spec/10 § Callers): the title Patch wrote, the
// request's own values, and the answers. The values scroll on their own, so none of them can move the answers.

import React from 'react';
import { Text, View } from 'react-native';
import type { SensitiveCard as Card } from '@patch/wire';
import { CardTexts, sensitiveCardView, useAllShown, type PermissionAnswer } from '@patch/client';
import { fonts, space, useTheme } from '../../lib/theme';
import { Group } from '../ui/Group';
import { Row } from '../ui/Row';
import { CardDetails } from './CardDetails';

export function SensitiveCard({
  card,
  outcome,
  onAnswer,
}: {
  card: Card;
  /** How it was answered; once there is one, there are no answers to give. */
  outcome?: React.ReactNode;
  onAnswer?: ((answer: PermissionAnswer) => void) | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const { title, details, answers } = sensitiveCardView(card);
  const { allShown, onText } = useAllShown();
  return (
    <Group
      testID={outcome ? 'permission-resolved' : 'permission'}
      style={{ marginBottom: space.sm }}
    >
      <View style={{ paddingVertical: space.md, gap: space.sm }}>
        <Text
          testID="sensitive-title"
          style={{
            fontFamily: fonts.bodyBold,
            fontSize: 16,
            lineHeight: 22,
            color: colors.ink,
            paddingHorizontal: space.md + 2,
          }}
        >
          {title}
        </Text>
        {details.length > 0 ? (
          <CardTexts value={onText}>
            <CardDetails details={details} />
          </CardTexts>
        ) : null}
        {outcome ? <View style={{ paddingHorizontal: space.md + 2 }}>{outcome}</View> : null}
      </View>
      {onAnswer
        ? answers.map(({ answer, label }, i) => {
            const held = !allShown && answer !== 'deny';
            return (
              <Row
                key={answer}
                testID={`sensitive-${answer}`}
                title={`${i + 1}. ${label}`}
                titleColor={
                  held ? colors.ink3 : answer === 'approve' ? colors.leafSoft : colors.ink
                }
                onPress={held ? undefined : () => onAnswer(answer)}
              />
            );
          })
        : null}
    </Group>
  );
}
