// Triage (spec/15 § Inbox, Reports and Triage, experimental): one waiting chat at
// a time. Its open report, or else the agent's last message, in full; a box to
// answer it, Send. Sending marks the chat read and its reports done and moves on
// to the next; one that finishes meanwhile joins the end.

import React from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { ArrowLeft, ArrowRight } from 'lucide-react-native';
import {
  lastAssistantMessage,
  openChat,
  openReportFor,
  triageQueue,
  useChatStore,
  useReportsStore,
} from '@patch/client';
import { api } from '../src/api/rest';
import { sendMessage } from '../src/lib/outbox';
import { useRosterRows } from '../src/stores/rosterIndex';
import { getWs } from '../src/api/ws';
import { markChatRead } from '../src/lib/readMark';
import { useGoBack } from '../src/lib/goBack';
import { deriveChatTitle } from '../src/lib/labels';
import { ChatMarkdown } from '../src/components/ChatMarkdown';
import { fonts, radii, space, textMin, typography, useTheme } from '../src/lib/theme';

export default function TriageScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const goBack = useGoBack('/(tabs)/jobs');
  const chats = useRosterRows();
  const timelines = useChatStore((s) => s.timelines);
  const [answered, setAnswered] = React.useState<Readonly<Record<string, number>>>({});
  const [draft, setDraft] = React.useState('');
  const queue = React.useMemo(() => triageQueue(chats, answered), [chats, answered]);
  const current = queue[0];
  const currentId = current?.chatId;

  // Open the chat as the chat screen does: hold its transcript in memory (a chat not on screen
  // would otherwise only be cached, and its card would never get its message), paint what the
  // device holds, then ask the server for what is newer.
  React.useEffect(() => {
    if (currentId) void openChat(getWs(), currentId);
  }, [currentId]);
  React.useEffect(() => {
    setDraft('');
  }, [currentId]);

  const message = currentId ? lastAssistantMessage(timelines[currentId]) : null;
  const report = useReportsStore((st) => (currentId ? openReportFor(st, currentId) : null));
  const [failed, setFailed] = React.useState<string | null>(null);

  const send = (): void => {
    const text = draft.trim();
    if (!current || text === '') return;
    void sendMessage(current.chatId, text, []);
    markChatRead(current.chatId);
    if (report !== null) {
      // The card moves on at once, so a failure names the chat it was for.
      const name = deriveChatTitle(current);
      setFailed(null);
      api
        .markChatReportsDone(current.chatId)
        .catch((e: unknown) =>
          setFailed(`Mark done failed for ${name}: ${e instanceof Error ? e.message : String(e)}`),
        );
    }
    const seq = useChatStore.getState().chats[current.chatId]?.lastSeq ?? current.lastSeq;
    setAnswered((prev) => ({ ...prev, [current.chatId]: seq }));
  };

  return (
    <KeyboardAvoidingView
      testID="triage-screen"
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: colors.paper }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingTop: space.md,
          paddingHorizontal: space.md,
          paddingBottom: space.sm,
        }}
      >
        <Pressable
          testID="triage-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={goBack}
          hitSlop={8}
        >
          <ArrowLeft size={22} color={colors.ink} />
        </Pressable>
        <Text style={{ ...typography.title, color: colors.ink, flex: 1 }}>Triage</Text>
        {current ? (
          <Pressable
            testID="triage-open-chat"
            accessibilityRole="button"
            accessibilityLabel="Open chat"
            onPress={() => router.push(`/chats/${current.chatId}`)}
            hitSlop={8}
            style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 44 }}
          >
            <Text style={{ color: colors.leaf, fontFamily: fonts.bodyBold, fontSize: 15 }}>
              Open chat
            </Text>
            <ArrowRight size={16} color={colors.leaf} />
          </Pressable>
        ) : null}
      </View>
      {current ? (
        <>
          <ScrollView
            testID="triage-card"
            contentContainerStyle={{ paddingHorizontal: space.md, paddingBottom: space.md }}
          >
            <Text
              testID="triage-title"
              style={{ ...typography.label, color: colors.ink2, marginBottom: space.sm }}
            >
              {deriveChatTitle(current)}
            </Text>
            {failed !== null ? (
              <Text testID="triage-error" style={{ color: colors.red, fontSize: textMin }}>
                {failed}
              </Text>
            ) : null}
            {report !== null ? (
              <View testID="triage-report">
                <Text
                  testID="triage-report-title"
                  style={{
                    color: colors.ink,
                    fontFamily: fonts.bodyBold,
                    fontSize: 17,
                    lineHeight: 23,
                  }}
                >
                  {report.title}
                </Text>
                <ChatMarkdown content={report.body} color={colors.ink} />
              </View>
            ) : message === null ? (
              <Text testID="triage-loading" style={{ color: colors.ink3 }}>
                {currentId && timelines[currentId] ? 'No message from the agent yet.' : 'Loading…'}
              </Text>
            ) : (
              <ChatMarkdown content={message} color={colors.ink} />
            )}
          </ScrollView>
          <View
            style={{
              gap: space.sm,
              padding: space.md,
              paddingBottom: space.md,
              borderTopWidth: 1,
              borderColor: colors.lineSoft,
            }}
          >
            <TextInput
              testID="triage-input"
              accessibilityLabel="Reply"
              value={draft}
              onChangeText={setDraft}
              multiline
              placeholderTextColor={colors.ink3}
              style={{
                minHeight: 72,
                maxHeight: 160,
                borderWidth: 1,
                borderColor: colors.divider,
                borderRadius: radii.radius,
                padding: space.sm,
                color: colors.ink,
                fontFamily: fonts.body,
                textAlignVertical: 'top',
              }}
            />
            <Pressable
              testID="triage-send"
              accessibilityRole="button"
              accessibilityLabel="Send"
              accessibilityState={{ disabled: draft.trim() === '' }}
              disabled={draft.trim() === ''}
              onPress={send}
              style={{
                alignItems: 'center',
                paddingVertical: space.sm,
                borderRadius: radii.radius,
                backgroundColor: colors.leaf,
                opacity: draft.trim() === '' ? 0.4 : 1,
              }}
            >
              <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyBold }}>Send</Text>
            </Pressable>
          </View>
        </>
      ) : (
        <Text
          testID="triage-empty"
          style={{ color: colors.ink3, textAlign: 'center', padding: space.xl }}
        >
          Nothing waiting.
        </Text>
      )}
    </KeyboardAvoidingView>
  );
}
