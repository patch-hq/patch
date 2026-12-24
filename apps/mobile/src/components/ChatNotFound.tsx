// The chat screen when the route names a chat the app has no row for and the
// server has not (yet) produced one: loading, gone, or a lookup that failed.
// No composer and no call button — nothing here can send or call anywhere.

import React, { type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { goHome } from '../lib/goBack';
import { fonts, space, textMin, useTheme } from '../lib/theme';
import { LOAD_WAITING_WORDS, type ChatLookup } from '@patch/client';

export function ChatNotFound({
  chatId,
  lookup,
}: {
  chatId: string;
  lookup: Exclude<ChatLookup, { phase: 'found' }>;
}): ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const title =
    lookup.phase === 'looking'
      ? lookup.view === 'waiting'
        ? LOAD_WAITING_WORDS
        : lookup.view === 'slow'
          ? 'Still loading'
          : 'Loading chat…'
      : lookup.phase === 'absent'
        ? 'Chat not found'
        : 'Could not load this chat';
  const detail =
    lookup.phase === 'failed' ? lookup.message : lookup.phase === 'absent' ? chatId : '';
  return (
    <View
      testID="chat-not-found"
      style={{
        flex: 1,
        backgroundColor: colors.paper,
        alignItems: 'center',
        justifyContent: 'center',
        padding: space.xl,
        gap: space.md,
      }}
    >
      <Text style={{ color: colors.ink, fontSize: 18, fontFamily: fonts.bodyMedium }}>{title}</Text>
      {detail !== '' ? (
        <Text
          testID="chat-not-found-detail"
          style={{ color: colors.ink2, fontSize: textMin, fontFamily: fonts.body }}
        >
          {detail}
        </Text>
      ) : null}
      {
        <View style={{ flexDirection: 'row', gap: space.lg }}>
          <Pressable
            testID="chat-not-found-back"
            accessibilityRole="button"
            onPress={() => goHome(router)}
          >
            <Text style={{ color: colors.leaf, fontSize: textMin, fontFamily: fonts.bodyMedium }}>
              Back to chats
            </Text>
          </Pressable>
          {lookup.phase === 'failed' || (lookup.phase === 'looking' && lookup.view === 'slow') ? (
            <Pressable
              testID="chat-not-found-retry"
              accessibilityRole="button"
              onPress={lookup.retry}
            >
              <Text style={{ color: colors.leaf, fontSize: textMin, fontFamily: fonts.bodyMedium }}>
                Retry
              </Text>
            </Pressable>
          ) : null}
        </View>
      }
    </View>
  );
}
