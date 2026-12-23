import React from 'react';
import { View } from 'react-native';
import { type ChatEventEntry } from '@patch/client';
import { TurnFailure } from './TurnFailure';
import { space, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { StateChip } from '../../ui/StateChip';
import { isTurnFailureCode } from '@patch/wire';

/** A turn's error: a failure its own card, anything else a row naming the error. */
export function TurnErrorRow({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement {
  const colors = useTheme();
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
