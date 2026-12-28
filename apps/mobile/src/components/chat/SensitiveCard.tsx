// What a person approves when an agent asks for a sensitive action (spec/10 § Callers): the title Patch wrote, the
// request's own values, and the answers. The values scroll on their own, so none of them can move the answers.

import React from 'react';
import { Text, useWindowDimensions, View } from 'react-native';
import type { SensitiveCard as Card } from '@patch/wire';
import { sensitiveCardView, type PermissionAnswer } from '@patch/client';
import { fonts, radii, space, typography, useTheme } from '../../lib/theme';
import { Group } from '../ui/Group';
import { Row } from '../ui/Row';
import { ScrollBox } from '../ui/ScrollBox';

/** Everything on screen with the values: the chat's header and message box, the system bars, the title and the answers. */
const REST_OF_SCREEN = 460;

type Detail = ReturnType<typeof sensitiveCardView>['details'][number];

function DetailRow({ detail }: { detail: Detail }): React.ReactElement {
  const colors = useTheme();
  const { height } = useWindowDimensions();
  const value = <Text style={{ ...typography.meta, color: colors.ink }}>{detail.value}</Text>;
  const label = { ...typography.meta, color: colors.ink3 };
  if (detail.kind === 'quote') {
    return (
      <View style={{ gap: space.xs }}>
        <Text style={label}>{detail.label}</Text>
        <View
          style={{
            overflow: 'hidden',
            borderRadius: radii.radius,
            borderWidth: 1,
            borderColor: colors.divider,
            backgroundColor: colors.bgSoft,
          }}
        >
          <ScrollBox maxHeight={height * 0.25} label={detail.label} testID="sensitive-quote">
            <View style={{ padding: space.md }}>{value}</View>
          </ScrollBox>
        </View>
      </View>
    );
  }
  return (
    <View style={{ flexDirection: 'row', gap: space.md, overflow: 'hidden' }}>
      <Text style={{ ...label, minWidth: 64, maxWidth: '40%' }}>{detail.label}</Text>
      <View style={{ flex: 1 }}>{value}</View>
    </View>
  );
}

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
  const { height } = useWindowDimensions();
  const { title, details, answers } = sensitiveCardView(card);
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
          <ScrollBox
            maxHeight={Math.max(96, Math.min(height * 0.42, height - REST_OF_SCREEN))}
            label="Details"
            testID="sensitive-details"
          >
            <View style={{ paddingHorizontal: space.md + 2, gap: space.xs }}>
              {details.map((d, i) => (
                <DetailRow key={i} detail={d} />
              ))}
            </View>
          </ScrollBox>
        ) : null}
        {outcome ? <View style={{ paddingHorizontal: space.md + 2 }}>{outcome}</View> : null}
      </View>
      {onAnswer
        ? answers.map(({ answer, label }, i) => (
            <Row
              key={answer}
              testID={`sensitive-${answer}`}
              title={`${i + 1}. ${label}`}
              titleColor={answer === 'approve' ? colors.leafSoft : colors.ink}
              onPress={() => onAnswer(answer)}
            />
          ))
        : null}
    </Group>
  );
}
