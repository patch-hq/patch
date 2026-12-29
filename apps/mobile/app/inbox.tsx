// Inbox (spec/15 § Inbox and reports, experimental): everything waiting on the
// user in one list, oldest first — each open decision card, and each chat to
// reply to with its open reports or else its last message. One at a time, or
// all of them; dealing with a card takes it away and the next takes its place.

import React from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { ArrowLeft, CheckCheck, ChevronLeft, ChevronRight } from 'lucide-react-native';
import { useShallow } from 'zustand/react/shallow';
import { errorCopy } from '@patch/wire';
import {
  type ChatRow,
  type InboxItem,
  holdChat,
  inboxIndex,
  inboxQueue,
  lastAssistantMessage,
  openChat,
  useChatHistoryView,
  useChatRows,
  useChatStore,
  useExperimental,
  useHoldLine,
  useReportsStore,
  visibleReports,
} from '@patch/client';
import { getWs } from '../src/api/ws';
import { NotLoaded } from '../src/components/NotLoaded';
import { useUiStore } from '../src/stores/uiStore';
import { useGoBack } from '../src/lib/goBack';
import { deriveChatTitle } from '../src/lib/labels';
import { markChatRead } from '../src/lib/readMark';
import { type InboxMode, inboxSession, loadInboxMode, saveInboxMode } from '../src/lib/inboxState';
import { ChatMarkdown } from '../src/components/ChatMarkdown';
import { Composer } from '../src/components/Composer';
import { CardIcon, InboxCardHead } from '../src/components/InboxCardHead';
import { InboxDecisionCard } from '../src/components/chat/decisions/InboxDecisionCard';
import { chatRoute } from '../src/lib/linkRouter';
import { InboxEmpty } from '../src/components/InboxEmpty';
import { Seg } from '../src/components/webhooks/Seg';
import { fonts, radii, space, textMin, typography, useTheme } from '../src/lib/theme';

const MODES: readonly { id: InboxMode; label: string }[] = [
  { id: 'one', label: 'One at a time' },
  { id: 'all', label: 'All' },
];

const nameOf = (row: ChatRow | undefined): string => (row ? deriveChatTitle(row) : 'Unknown chat');

/** The chat's composer cut down to its input, under what a reply sent now would wait for. */
function Reply({ row, onSent }: { row: ChatRow; onSent(): void }): React.ReactElement {
  const colors = useTheme();
  const holds = useHoldLine(row);
  return (
    <>
      {holds !== null ? (
        <Text
          testID="inbox-holds"
          style={{ color: colors.ink3, fontSize: textMin, paddingHorizontal: space.lg }}
        >
          {holds}
        </Text>
      ) : null}
      <Composer chatId={row.chatId} folder={row.folder} minimal onSent={onSent} />
    </>
  );
}

function ChatCard({
  item,
  row,
  onHandled,
  onOpenChat,
}: {
  item: Extract<InboxItem, { kind: 'chat' }>;
  /** Absent for a report whose chat this phone does not hold: it can be read and cleared, not answered. */
  row: ChatRow | undefined;
  onHandled(chatId: string): void;
  onOpenChat(): void;
}): React.ReactElement {
  const colors = useTheme();
  const { chatId, reports } = item;
  const known = row !== undefined;
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const message = lastAssistantMessage(timeline);
  const history = useChatHistoryView(chatId);
  // Open the chat as the chat screen does (paint what the device holds, then ask the server for
  // what is newer), holding its transcript for as long as the card is up: only the last few
  // chats opened stay in memory otherwise, and a longer list would never get its messages.
  React.useEffect(() => {
    if (!known) return;
    const release = holdChat(chatId);
    void openChat(getWs(), chatId);
    return release;
  }, [chatId, known]);

  return (
    <View
      testID="inbox-card"
      style={{
        backgroundColor: colors.paperRaised,
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: radii.lg + 2,
      }}
    >
      <InboxCardHead title={nameOf(row)} at={item.at} onOpenChat={onOpenChat}>
        <CardIcon
          testID="inbox-mark-read"
          label="Mark read"
          icon={CheckCheck}
          onPress={() => onHandled(chatId)}
        />
      </InboxCardHead>
      <View testID="inbox-message" style={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>
        {reports.length > 0 ? (
          reports.map((r) => (
            <View key={r.id} testID={`inbox-report-${r.id}`}>
              <Text
                style={{
                  color: colors.ink,
                  fontFamily: fonts.bodyBold,
                  fontSize: 17,
                  lineHeight: 23,
                }}
              >
                {r.title}
              </Text>
              <ChatMarkdown content={r.body} color={colors.ink} />
            </View>
          ))
        ) : message === null ? (
          history.view === 'shown' ? (
            <Text testID="inbox-loading" style={{ color: colors.ink3 }}>
              No message from the agent yet.
            </Text>
          ) : (
            <NotLoaded
              view={history.view}
              error={history.view === 'failed' ? history.error : null}
              onRetry={() => getWs().requestHistory(chatId, { force: true })}
            />
          )
        ) : (
          <ChatMarkdown content={message} color={colors.ink} />
        )}
      </View>
      {row ? <Reply row={row} onSent={() => onHandled(chatId)} /> : null}
    </View>
  );
}

function Inbox({
  header,
}: {
  header: (count: string | null) => React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const chats = useChatRows();
  const reports = useReportsStore(useShallow(visibleReports));
  const loadError = useReportsStore((s) => s.loadError);
  const [mode, setMode] = React.useState<InboxMode>(loadInboxMode);
  const [handled, setHandled] = React.useState(inboxSession.handled);

  const items = React.useMemo(
    () => inboxQueue(chats, reports, handled, inboxSession.shown),
    [chats, reports, handled],
  );
  // A report's card goes with the report, wherever it was dealt with, so only a message's is kept.
  for (const i of items)
    if (i.kind === 'chat' && i.reports.length === 0) inboxSession.shown.add(i.chatId);

  // One at a time: the item on screen, and where it stood, for when it goes.
  const [current, setCurrent] = React.useState<string | null>(null);
  const lastIndex = React.useRef(0);
  const index = inboxIndex(items, current, lastIndex.current);
  lastIndex.current = index;
  const currentKey = items[index]?.key ?? null;
  React.useEffect(() => setCurrent(currentKey), [currentKey]);
  const step = (by: number): void => setCurrent(items[index + by]?.key ?? currentKey);

  const handle = (chatId: string): void => {
    if (chats[chatId]) markChatRead(chatId);
    // Handling the card is being done with the chat's reports (spec/09 § `patch_report`, Done).
    useReportsStore
      .getState()
      .markChatDone(chatId)
      .catch((e: unknown) =>
        useUiStore.getState().pushError(errorCopy.failed('mark done'), {
          detail: e instanceof Error ? e : String(e),
        }),
      );
    inboxSession.shown.delete(chatId);
    const seq = useChatStore.getState().chats[chatId]?.lastSeq ?? 0;
    inboxSession.handled = { ...inboxSession.handled, [chatId]: seq };
    setHandled(inboxSession.handled);
  };

  const one = mode === 'one';
  return (
    <>
      {header(
        items.length === 0 ? null : one ? `${index + 1} of ${items.length}` : String(items.length),
      )}
      {items.length > 0 ? (
        <View style={{ paddingHorizontal: space.md, paddingBottom: space.sm }}>
          <Seg
            testID="inbox-mode"
            options={MODES}
            value={mode}
            onChange={(m) => {
              setMode(m);
              saveInboxMode(m);
            }}
          />
        </View>
      ) : null}
      {loadError ? (
        <Text
          testID="inbox-load-error"
          style={{ color: colors.red, fontSize: textMin, paddingHorizontal: space.lg }}
        >
          {loadError}
        </Text>
      ) : null}
      <FlatList
        testID="inbox-list"
        style={{ flex: 1 }}
        data={one ? items.slice(index, index + 1) : items}
        keyExtractor={(i) => i.key}
        initialNumToRender={4}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: space.md,
          paddingBottom: space.xl,
          gap: space.md,
        }}
        ListEmptyComponent={InboxEmpty}
        renderItem={({ item }) => {
          const row = chats[item.chatId];
          const cardId = item.kind === 'decision' ? item.card.id : undefined;
          const onOpenChat = (): void => router.push(chatRoute(item.chatId, cardId) as Href);
          return item.kind === 'chat' ? (
            <ChatCard item={item} row={row} onHandled={handle} onOpenChat={onOpenChat} />
          ) : (
            <InboxDecisionCard
              chatId={item.chatId}
              card={item.card}
              chatName={nameOf(row)}
              at={item.at}
              onOpenChat={onOpenChat}
            />
          );
        }}
      />
      {one && items.length > 1 ? (
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            paddingHorizontal: space.md,
            paddingBottom: space.xs,
          }}
        >
          <Step label="Previous" disabled={index === 0} onPress={() => step(-1)} />
          <Step label="Next" disabled={index === items.length - 1} onPress={() => step(1)} />
        </View>
      ) : null}
    </>
  );
}

function Step({
  label,
  disabled,
  onPress,
}: {
  label: 'Previous' | 'Next';
  disabled: boolean;
  onPress(): void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={`inbox-${label.toLowerCase()}`}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        flexDirection: label === 'Next' ? 'row-reverse' : 'row',
        alignItems: 'center',
        gap: space.xs,
        minHeight: 44,
        paddingHorizontal: space.xs,
        opacity: disabled ? 0.35 : 1,
      }}
    >
      {label === 'Next' ? (
        <ChevronRight size={20} color={colors.ink2} />
      ) : (
        <ChevronLeft size={20} color={colors.ink2} />
      )}
      <Text style={{ color: colors.ink2, fontFamily: fonts.bodyMedium, fontSize: 15 }}>
        {label}
      </Text>
    </Pressable>
  );
}

export default function InboxScreen(): React.ReactElement {
  const colors = useTheme();
  const goBack = useGoBack('/(tabs)/jobs');
  const on = useExperimental('experimentalInbox');
  const header = (count: string | null): React.ReactNode => (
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
      <Text accessibilityRole="header" style={{ ...typography.title, color: colors.ink, flex: 1 }}>
        Inbox
      </Text>
      {count !== null ? (
        <Text testID="inbox-count" style={{ color: colors.ink3, fontSize: textMin }}>
          {count}
        </Text>
      ) : null}
    </View>
  );
  return (
    <KeyboardAvoidingView
      testID="inbox-screen"
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: colors.paper }}
    >
      {on ? (
        <Inbox header={header} />
      ) : (
        <>
          {header(null)}
          <Text
            testID="inbox-off"
            style={{ color: colors.ink3, padding: space.xl, textAlign: 'center' }}
          >
            Inbox is off. Turn it on in Settings → Experimental features.
          </Text>
        </>
      )}
    </KeyboardAvoidingView>
  );
}
