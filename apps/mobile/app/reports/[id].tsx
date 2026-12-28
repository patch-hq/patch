// A report (spec/15 § Inbox and reports): the screen a report's push
// opens, whatever the experimental switches. An open report comes from
// `reports.state`; any other is asked of the server. An unknown id is gone.

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { ApiError, useReportsStore, useScreenLoad } from '@patch/client';
import { api } from '../../src/api/rest';
import { useRosterRows } from '../../src/stores/rosterIndex';
import { useGoBack } from '../../src/lib/goBack';
import { deriveChatTitle } from '../../src/lib/labels';
import { markChatRead } from '../../src/lib/readMark';
import { NotLoaded } from '../../src/components/NotLoaded';
import { ReportCard } from '../../src/components/ReportCard';
import { space, typography, useTheme } from '../../src/lib/theme';

export default function ReportScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const goBack = useGoBack('/(tabs)/chats');
  const { id } = useLocalSearchParams<{ id: string }>();
  const chats = useRosterRows();
  const open = useReportsStore((s) => s.open.find((r) => r.id === id) ?? null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Not open (or the open list not here yet): ask the server for it. Once it is
  // marked done here, the server's copy is the one to show.
  const fetched = useScreenLoad(open !== null || !id ? null : id, async () => {
    try {
      return await api.getReport(id!);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return 'gone' as const;
      throw e;
    }
  });
  const report =
    open ?? (fetched.value === undefined || fetched.value === 'gone' ? null : fetched.value);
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
        ) : fetched.value === 'gone' ? (
          <Text
            testID="report-gone"
            style={{ color: colors.ink3, textAlign: 'center', padding: space.xl }}
          >
            This report is gone.
          </Text>
        ) : (
          <NotLoaded
            view={fetched.view}
            error={fetched.view === 'failed' ? `Could not load the report: ${fetched.error}` : null}
            onRetry={() => void fetched.retry()}
          />
        )}
      </ScrollView>
    </View>
  );
}
