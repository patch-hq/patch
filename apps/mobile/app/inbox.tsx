// Inbox (spec/15 § Inbox, Reports and Triage, experimental): everything agents
// have put to the user. Each chat's open decision cards, oldest first, then the
// open reports newest first. No group headings; the done reports are the web's.

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useShallow } from 'zustand/react/shallow';
import { useExperimental, useReportsStore, visibleReports } from '@patch/client';
import type { ReportView } from '@patch/wire';
import { useRosterRows } from '../src/stores/rosterIndex';
import { useGoBack } from '../src/lib/goBack';
import { deriveChatTitle } from '../src/lib/labels';
import { markChatRead } from '../src/lib/readMark';
import { DecisionCards } from '../src/components/chat/DecisionCards';
import { ReportCard } from '../src/components/ReportCard';
import { space, textMin, typography, useTheme } from '../src/lib/theme';

export default function InboxScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const goBack = useGoBack('/(tabs)/jobs');
  const on = useExperimental('experimentalInbox');
  const chats = useRosterRows();
  const reports = useReportsStore(useShallow(visibleReports));
  const loadError = useReportsStore((s) => s.loadError);
  const [failed, setFailed] = React.useState<Readonly<Record<string, string>>>({});

  const deciding = React.useMemo(
    () =>
      Object.values(chats)
        .filter((c) => c.status === 'active' && (c.decisions?.length ?? 0) > 0)
        .sort(
          (a, b) =>
            Math.min(...a.decisions!.map((d) => d.createdAt)) -
            Math.min(...b.decisions!.map((d) => d.createdAt)),
        ),
    [chats],
  );
  const decisions = deciding.reduce((n, c) => n + (c.decisions?.length ?? 0), 0);
  const waiting = decisions + reports.length;
  const nameOf = (chatId: string): string => {
    const row = chats[chatId];
    return row ? deriveChatTitle(row) : 'Unknown chat';
  };

  const done = (r: ReportView): void => {
    setFailed(({ [r.id]: _gone, ...rest }) => rest);
    useReportsStore
      .getState()
      .markDone(r.id)
      .then(() => markChatRead(r.chatId))
      .catch((e: unknown) =>
        setFailed((prev) => ({
          ...prev,
          [r.id]: `Mark done failed: ${e instanceof Error ? e.message : String(e)}`,
        })),
      );
  };

  return (
    <View testID="inbox-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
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
          testID="inbox-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={goBack}
          hitSlop={space.sm}
        >
          <ArrowLeft size={22} color={colors.ink} />
        </Pressable>
        <Text
          accessibilityRole="header"
          style={{ ...typography.title, color: colors.ink, flex: 1 }}
        >
          Inbox
        </Text>
        {on && waiting > 0 ? (
          <Text testID="inbox-count" style={{ color: colors.ink3, fontSize: textMin }}>
            {waiting} waiting
          </Text>
        ) : null}
      </View>
      {!on ? (
        <Text
          testID="inbox-off"
          style={{ color: colors.ink3, padding: space.xl, textAlign: 'center' }}
        >
          Inbox is off. Turn it on in Settings → Experimental features.
        </Text>
      ) : (
        <ScrollView
          testID="inbox-list"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: space.xl, gap: space.md }}
        >
          {loadError ? (
            <Text
              testID="inbox-load-error"
              style={{ color: colors.red, fontSize: textMin, paddingHorizontal: space.lg }}
            >
              {loadError}
            </Text>
          ) : null}
          {deciding.map((c) => (
            <DecisionCards key={c.chatId} chatId={c.chatId} chatName={deriveChatTitle(c)} />
          ))}
          {reports.map((r) => (
            <View key={r.id} style={{ marginHorizontal: space.md }}>
              <ReportCard
                report={r}
                chatName={nameOf(r.chatId)}
                onDone={() => done(r)}
                onOpenChat={() => router.push(`/chats/${r.chatId}`)}
                error={failed[r.id] ?? null}
              />
            </View>
          ))}
          {waiting === 0 ? (
            <Text
              testID="inbox-empty"
              style={{ color: colors.ink3, textAlign: 'center', padding: space.xl }}
            >
              Nothing waiting.
            </Text>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}
