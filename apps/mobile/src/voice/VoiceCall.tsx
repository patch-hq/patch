// In a call (spec/07 § Voice-only app → What it shows; design/voice-only-app/call.html):
// the chat's folder · host and title, and the words of THIS call — what was heard and
// the replies, the line being heard shown live. No history and no composer. The call
// panel is drawn at the foot of this screen; Back returns to Chats, where the call strip
// shows the call carrying on.

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useGoBack } from '../lib/goBack';
import { deriveChatTitle } from '../lib/labels';
import { space, TAP_TARGET, typography, useTheme } from '../lib/theme';
import { useChatStore } from '@patch/client';
import { useHostNames } from '../stores/presenceStore';
import { useVoiceStore } from '../stores/voiceStore';
import { baselineOf, callWords } from './callWords';
import { chatSubtitle } from './chatList';
import { CallPanel } from './CallPanel';

export function VoiceCall(): React.ReactElement {
  const colors = useTheme();
  const goBack = useGoBack('/voice');
  const { chatId } = useLocalSearchParams<{ chatId: string }>();
  React.useEffect(() => useChatStore.getState().show(chatId), [chatId]);
  const row = useChatStore((s) => s.chats[chatId]);
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const hostNames = useHostNames();
  const session = useVoiceStore((s) => s.activeSession);
  const live = useVoiceStore((s) => s.callLive);
  const unaddressed = useVoiceStore((s) => s.callUnaddressed);
  const scroller = React.useRef<{ scrollToEnd(o?: { animated?: boolean }): void } | null>(null);

  // Only this call's words: from where it began, and none when this call is not the one on the line.
  const baseline =
    session !== null && session.chatId === chatId ? baselineOf(session.callId) : null;
  const words = React.useMemo(
    () => (baseline === null ? [] : callWords(timeline ?? [], baseline)),
    [timeline, baseline],
  );
  const heard = session !== null && session.chatId === chatId ? live || unaddressed || '' : '';

  return (
    <View testID="voice-call" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: space.lg }}>
        <Pressable
          testID="voice-call-back"
          onPress={goBack}
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={{
            width: TAP_TARGET,
            height: TAP_TARGET,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ArrowLeft size={24} color={colors.ink} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            testID="voice-call-folder"
            numberOfLines={1}
            style={{ ...typography.meta, color: colors.ink3 }}
          >
            {row ? chatSubtitle(row, hostNames) : ''}
          </Text>
          <Text
            testID="voice-call-title"
            numberOfLines={1}
            style={{ ...typography.title, color: colors.ink }}
          >
            {row ? deriveChatTitle(row) : 'Chat not found'}
          </Text>
        </View>
      </View>
      <ScrollView
        ref={scroller as never}
        testID="voice-call-words"
        onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'flex-end',
          gap: space.lg + 2,
          paddingHorizontal: space.lg + 2,
          paddingVertical: space.xl - 4,
        }}
      >
        {words.map((w) =>
          w.who === 'you' ? (
            <Text
              key={w.key}
              testID="voice-call-you"
              style={{
                ...typography.body,
                alignSelf: 'flex-end',
                maxWidth: '84%',
                fontSize: 17,
                color: colors.ink2,
              }}
            >
              {w.text}
            </Text>
          ) : (
            <Text
              key={w.key}
              testID="voice-call-them"
              style={{ ...typography.body, fontSize: 19, lineHeight: 28, color: colors.ink }}
            >
              {w.text}
            </Text>
          ),
        )}
        {heard !== '' ? (
          <Text
            testID="voice-call-live"
            style={{
              ...typography.body,
              alignSelf: 'flex-end',
              maxWidth: '84%',
              fontSize: 17,
              fontStyle: 'italic',
              color: colors.ink3,
            }}
          >
            {heard}
          </Text>
        ) : null}
      </ScrollView>
      <CallPanel chatId={chatId} />
    </View>
  );
}
