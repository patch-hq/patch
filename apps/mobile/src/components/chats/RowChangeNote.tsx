import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { discardChange, sendAgain, useLinkDown } from '@patch/client';
import type { ChangeNote } from '../../stores/pendingRows';
import { space, typography, useTheme } from '../../lib/theme';

/** Under a row that holds something unsent: when a new chat starts, or why a change was not sent and what to do. */
export function RowChangeNote({
  chatId,
  note,
}: {
  chatId: string;
  note: ChangeNote;
}): React.ReactElement {
  const colors = useTheme();
  const [showDetails, setShowDetails] = React.useState(false);
  const linkDown = useLinkDown();
  const written =
    note.text === null ? null : (
      <Text
        testID={`row-text-${chatId}`}
        numberOfLines={2}
        style={{ ...typography.meta, color: colors.ink2 }}
      >
        {note.text}
      </Text>
    );
  if (note.kind === 'starts') {
    return (
      <View style={{ marginTop: 2 }}>
        {written}
        <Text
          testID={`row-note-${chatId}`}
          numberOfLines={1}
          style={{ ...typography.meta, color: colors.ink3 }}
        >
          {linkDown ? "Starts when you're back online" : 'Starting…'}
        </Text>
      </View>
    );
  }
  const action = { ...typography.meta, color: colors.red, fontWeight: '600' } as const;
  return (
    <View style={{ marginTop: 2, gap: space.xs }}>
      {written}
      <Text
        testID={`row-note-${chatId}`}
        numberOfLines={2}
        style={{ ...typography.meta, color: colors.red }}
      >
        {note.reason === null ? 'Not sent' : `Not sent: ${note.reason}`}
      </Text>
      {note.detail !== null && showDetails ? (
        <Text testID={`row-details-${chatId}`} style={{ ...typography.meta, color: colors.ink3 }}>
          {note.detail}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', gap: space.md }}>
        {note.detail !== null ? (
          <Pressable
            testID={`row-details-toggle-${chatId}`}
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => setShowDetails((v) => !v)}
          >
            <Text style={{ ...action, fontWeight: '400' }}>Details</Text>
          </Pressable>
        ) : null}
        <Pressable
          testID={`row-send-again-${chatId}`}
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => sendAgain(chatId, note.localId)}
        >
          <Text style={action}>Send again</Text>
        </Pressable>
        <Pressable
          testID={`row-discard-${chatId}`}
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => discardChange(chatId, note.localId)}
        >
          <Text style={{ ...action, fontWeight: '400' }}>Discard</Text>
        </Pressable>
      </View>
    </View>
  );
}
