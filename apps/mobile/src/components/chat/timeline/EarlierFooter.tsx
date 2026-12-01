import React from 'react';
import { Pressable, Text } from 'react-native';
import { getWs } from '../../../api/ws';
import { useChatStore } from '../../../stores/chatStore';
import { useTheme } from '../../../lib/theme';

/** The top of a transcript with older pages still on the server (spec/05 § Loading). */
export function EarlierFooter({ chatId }: { chatId: string }): React.ReactElement | null {
  const colors = useTheme();
  const more = useChatStore((s) => s.historyMore[chatId] === true);
  const loading = useChatStore((s) => s.historyLoadingEarlier[chatId] === true);
  if (!more) return null;
  return (
    <Pressable
      testID="load-earlier"
      onPress={() => getWs().loadEarlier(chatId)}
      style={{ paddingVertical: 12, alignItems: 'center' }}
    >
      <Text style={{ color: colors.ink3, fontSize: 14 }}>
        {loading ? 'Loading earlier messages…' : 'Load earlier messages'}
      </Text>
    </Pressable>
  );
}
