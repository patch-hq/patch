// What a person approves when an agent asks for a sensitive action (spec/10 § Callers): the title Patch wrote, the
// request's own values, and the answers. The values scroll on their own, so none of them can move the answers.

import React from 'react';
import { Text, View } from 'react-native';
import type { SensitiveCard as Card } from '@patch/wire';
import {
  CardTexts,
  deviceChecker,
  sensitiveCardView,
  stopWords,
  useAllShown,
  useCheckStore,
  type PermissionAnswer,
} from '@patch/client';
import { fonts, space, useTheme } from '../../lib/theme';
import { Group } from '../ui/Group';
import { Row } from '../ui/Row';
import { CardDetails } from './CardDetails';

export function SensitiveCard({
  card,
  requestId,
  outcome,
  onAnswer,
}: {
  card: Card;
  /** The request this card answers; its check is shown here. */
  requestId?: string | undefined;
  /** How it was answered; once there is one, there are no answers to give. */
  outcome?: React.ReactNode;
  /** `what` is what the device's check shows. */
  onAnswer?: ((answer: PermissionAnswer, what: string) => void) | undefined;
}): React.ReactElement {
  const colors = useTheme();
  const { title, details, answers } = sensitiveCardView(card);
  const { allShown, onText } = useAllShown();
  const line = useCheckLine(requestId, !outcome);
  const busy = line.busy;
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
        {line.text ? (
          <Text
            testID="sensitive-check"
            style={{
              fontFamily: fonts.body,
              fontSize: 14,
              color: line.stopped ? colors.red : colors.ink3,
              paddingHorizontal: space.md + 2,
            }}
          >
            {line.text}
          </Text>
        ) : null}
      </View>
      {onAnswer
        ? answers.map(({ answer, label }, i) => {
            const held = (!allShown || busy) && answer !== 'deny';
            return (
              <Row
                key={answer}
                testID={`sensitive-${answer}`}
                title={`${i + 1}. ${label}`}
                titleColor={
                  held ? colors.ink3 : answer === 'approve' ? colors.leafSoft : colors.ink
                }
                onPress={held ? undefined : () => onAnswer(answer, title)}
              />
            );
          })
        : null}
    </Group>
  );
}

/** Where a card still waiting for its answer stands: busy while it is being made or sent, else why it stopped, or what became of this device's own ask. */
function useCheckLine(
  requestId: string | undefined,
  pending: boolean,
): {
  busy: boolean;
  stopped: boolean;
  text: string | null;
} {
  const answering = useCheckStore((s) => (requestId ? s.answering[requestId] : undefined));
  const join = useCheckStore((s) => s.join);
  const notice = useCheckStore((s) => s.notice);
  if (!pending) return { busy: false, stopped: false, text: null };
  if (answering === 'checking' || answering === 'sent') {
    return { busy: true, stopped: false, text: null };
  }
  // Not being allowed yet is what this ask is for: it is said once, as the wait.
  if (join?.phase === 'waiting' && (!answering || answering === 'unknown-device')) {
    return { busy: false, stopped: false, text: 'Waiting for another device to allow this one' };
  }
  if (answering) {
    return { busy: false, stopped: true, text: stopWords(answering, deviceChecker()?.kind) };
  }
  return { busy: false, stopped: false, text: notice };
}
