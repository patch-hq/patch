import React from 'react';
import { Text, View } from 'react-native';
import { type ChatEventEntry } from '../../../stores/chatStore';
import { TurnFailure } from './TurnFailure';
import { radii, space, textMin, typography, useTheme } from '../../../lib/theme';
import { isTransientChatError, isTurnFailureCode } from '@patch/wire';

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
    <View
      accessibilityRole="alert"
      testID="turn-error"
      style={{
        backgroundColor: colors.diffDel,
        padding: space.md,
        borderRadius: radii.lg,
        marginBottom: space.sm,
        borderWidth: 1,
        borderColor: colors.red,
      }}
    >
      <Text style={{ color: colors.red }}>{entry.content}</Text>
      {entry.errorCode ? (
        <Text style={{ ...typography.meta, color: colors.red, opacity: 0.75, marginTop: space.xs }}>
          {entry.errorCode}
        </Text>
      ) : null}
    </View>
  );
}
