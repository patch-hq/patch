// A report (spec/15 § Inbox, Reports and Triage): the screen a report's push
// opens, whatever the experimental switches. An open report comes from
// `reports.state`; any other is asked of the server. An unknown id is gone.

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { ApiError, useReportsStore } from '@patch/client';
import type { ReportView } from '@patch/wire';
import { api } from '../../src/api/rest';
import { useRosterRows } from '../../src/stores/rosterIndex';
import { useGoBack } from '../../src/lib/goBack';
import { deriveChatTitle } from '../../src/lib/labels';
import { markChatRead } from '../../src/lib/readMark';
import { ReportCard } from '../../src/components/ReportCard';
import { space, typography, useTheme } from '../../src/lib/theme';

type Fetched =
  | { state: 'loading' }
  | { state: 'gone' }
  | { state: 'error'; message: string }
  | { state: 'ok'; report: ReportView };

export default function ReportScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const goBack = useGoBack('/(tabs)/chats');
  const { id } = useLocalSearchParams<{ id: string }>();
  const chats = useRosterRows();
  const open = useReportsStore((s) => s.open.find((r) => r.id === id) ?? null);
  const [fetched, setFetched] = React.useState<Fetched>({ state: 'loading' });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Not open (or the open list not here yet): ask the server for it. Once it is
  // marked done here, the server's copy is the one to show.
  React.useEffect(() => {
    if (open !== null || !id) return;
    let live = true;
    setFetched({ state: 'loading' });
    api
      .getReport(id)
      .then((r) => live && setFetched({ state: 'ok', report: r }))
      .catch((e: unknown) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setFetched({ state: 'gone' });
        else setFetched({ state: 'error', message: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      live = false;
    };
  }, [id, open]);

  const report = open ?? (fetched.state === 'ok' ? fetched.report : null);
  const isOpen = open !== null;

  const done = (): void => {
    if (!report) return;
    setBusy(true);
    setError(null);
    useReportsStore
      .getState()
      .markDone(report.id)
      .then(() => markChatRead(report.chatId))
      .catch((e: unknown) =>
        setError(`Mark done failed: ${e instanceof Error ? e.message : String(e)}`),
      )
      .finally(() => setBusy(false));
  };

  return (
    <View testID="report-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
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
          testID="report-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={goBack}
          hitSlop={space.sm}
        >
          <ArrowLeft size={22} color={colors.ink} />
        </Pressable>
        <Text accessibilityRole="header" style={{ ...typography.title, color: colors.ink }}>
          Report
        </Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: space.md, paddingBottom: space.xl }}>
        {report !== null ? (
          <ReportCard
            report={report}
            chatName={
              chats[report.chatId] ? deriveChatTitle(chats[report.chatId]!) : 'Unknown chat'
            }
            {...(isOpen ? { onDone: done } : {})}
            onOpenChat={() => router.push(`/chats/${report.chatId}`)}
            busy={busy}
            error={error}
          />
        ) : fetched.state === 'gone' ? (
          <Text
            testID="report-gone"
            style={{ color: colors.ink3, textAlign: 'center', padding: space.xl }}
          >
            This report is gone.
          </Text>
        ) : fetched.state === 'error' ? (
          <Text testID="report-load-error" style={{ color: colors.red, padding: space.md }}>
            Could not load the report: {fetched.message}
          </Text>
        ) : (
          <Text testID="report-loading" style={{ color: colors.ink3, padding: space.md }}>
            Loading…
          </Text>
        )}
      </ScrollView>
    </View>
  );
}
