import React, { useEffect } from 'react';
import { Text } from 'react-native';
import { compactModelLabel } from '@patch/wire';
import { space, textMin, useTheme } from '../../../lib/theme';
import { useChatStore } from '../../../stores/chatStore';
import { useModelSwitchStore } from '../../../stores/modelSwitchStore';

/** Names the model the chat switches to, until the next message is sent on it. */
export function ModelSwitchRule({ chatId }: { chatId: string }): React.ReactElement | null {
  const colors = useTheme();
  const mark = useModelSwitchStore((s) => s.marks[chatId]);
  const userCount = useChatStore(
    (s) =>
      (s.timelines[chatId] ?? []).filter((e) => e.kind === 'message' && e.role === 'user').length,
  );
  const sent = mark !== undefined && userCount > mark.userCount;
  useEffect(() => {
    if (sent) useModelSwitchStore.getState().clear(chatId);
  }, [sent, chatId]);
  if (mark === undefined || sent) return null;
  return (
    <Text
      testID="model-switch-rule"
      style={{
        fontSize: textMin,
        color: colors.ink3,
        textAlign: 'center',
        marginBottom: space.sm,
      }}
    >
      Switching to {compactModelLabel(mark.to)}
    </Text>
  );
}
