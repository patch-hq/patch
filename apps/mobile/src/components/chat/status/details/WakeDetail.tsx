// A pending wake's message. A one-shot is read-only (the agent owns its own timer and no surface can
// arm one); a loop (`every` set) is user-armed through `/loop`, so its message is editable and saves
// by re-arming the loop at the same interval.

import React, { useState, type ReactElement } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { PendingWake } from '@patch/wire';
import { writeLoopMessage } from '../../../../lib/chatMeta';
import { fonts, radii, space, useTheme } from '../../../../lib/theme';

export function WakeDetail({ chatId, wake }: { chatId: string; wake: PendingWake }): ReactElement {
  const colors = useTheme();
  const [draft, setDraft] = useState(wake.message);
  const every = wake.every;
  if (every === undefined) {
    return (
      <Text testID="wake-modal-message" selectable style={{ color: colors.ink }}>
        {wake.message}
      </Text>
    );
  }
  const unchanged = draft.trim() === '' || draft.trim() === wake.message;
  return (
    <View style={{ gap: space.sm }}>
      <TextInput
        testID="wake-modal-input"
        accessibilityLabel="Edit wake"
        multiline
        value={draft}
        onChangeText={setDraft}
        style={{
          color: colors.ink,
          borderColor: colors.divider,
          borderWidth: 1,
          borderRadius: radii.sm,
          padding: space.sm,
          minHeight: 96,
          textAlignVertical: 'top',
        }}
      />
      <Pressable
        testID="wake-modal-save"
        accessibilityRole="button"
        accessibilityLabel="Save wake"
        accessibilityState={{ disabled: unchanged }}
        disabled={unchanged}
        onPress={() => void writeLoopMessage(chatId, draft.trim(), every)}
        style={{ alignSelf: 'flex-end', opacity: unchanged ? 0.4 : 1 }}
      >
        <Text style={{ color: colors.ink, fontFamily: fonts.bodyMedium }}>Save</Text>
      </Pressable>
    </View>
  );
}
