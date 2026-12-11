import React from 'react';
import { Text, View } from 'react-native';
import { type ChatEventEntry } from '../../../stores/chatStore';
import { TurnFailure } from './TurnFailure';
import { space, textMin, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { StateChip } from '../../ui/StateChip';
import { isTransientChatError, isTurnFailureCode } from '@patch/wire';

/** A turn's error: a lost connection is one quiet line, a failure its own card, anything else a row naming the error. */
export function TurnErrorRow({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement {
  const colors = useTheme();
  if (isTransientChatError(entry.errorCode)) {
    return (
      <Text
        testID="host-connection-lost"
        style={{ fontSize: textMin, color: colors.ink3, marginBottom: space.sm }}
      >
        Host connection lost
      </Text>
    );
  }
  if (entry.errorCode !== undefined && isTurnFailureCode(entry.errorCode)) {
    return (
      <TurnFailure
        chatId={chatId}
        failure={entry.turnFailure ?? { code: entry.errorCode, message: entry.content ?? '' }}
        {...(entry.turnSeq !== undefined ? { turnSeq: entry.turnSeq } : {})}
      />
    );
  }
  return (
    <View accessibilityRole="alert" testID="turn-error">
      <Group style={{ marginBottom: space.sm }}>
        <Row
          title={entry.content}
          titleColor={colors.red}
          subtitle={
            entry.errorCode ? <StateChip tone="bad">{entry.errorCode}</StateChip> : undefined
          }
        />
      </Group>
    </View>
  );
}
