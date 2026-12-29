// Side threads screen (spec/15 § Side threads screen) — mobile's equivalent
// of the web/desktop Threads panel. Mobile "stays the single view it has
// always been" (spec/04 § Branching), so a side thread opens as its OWN
// SCREEN rather than a docked panel: a tab strip across the top, Back to the
// main chat, and one tab active at a time — each tab a small chat of its own
// (transcript from the fork point on, its own composer, stop, send back).
//
// A side branch's content is pull-based (spec/04 § Parallel branches — not
// broadcast live), so the active tab polls `GET /api/chats/:id/history`
// while its branch is `running`, and reads it again on every `chat.branches`.

import React from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { ChevronLeft, GitFork } from 'lucide-react-native';
import { modelHasCapability, requestView, type ChatBranch } from '@patch/wire';
import {
  useChatStore,
  DRAFT_TAB_ID,
  type PendingPermission,
  type PermissionAnswer,
  answerPermission,
  CardTexts,
  useAllShown,
  type SideThreadDraft,
  sendToBranch,
  stopBranch,
  sendBackToChat,
  ownThreadEvents,
  threadError,
  useBranchSends,
  useDeliveryState,
  useDraftSend,
  useScreenLoad,
  useSendBackPending,
  type BranchSend,
} from '@patch/client';
import { useSideThreadsStore } from '../stores/sideThreadsStore';
import { startSideThread, openSideThreadDraft, offQuoteLabel } from '../lib/sideThreadActions';
import { api } from '../api/rest';
import { useGoBack } from '../lib/goBack';
import { useFollowEnd } from '../lib/followEnd';
import { CardDetails } from './chat/CardDetails';
import { SensitiveCard } from './chat/SensitiveCard';
import { DeliveryLine } from './chat/timeline/MessageFooter';
import { TurnErrorRow } from './chat/timeline/TurnErrorRow';
import { ChatMarkdown } from './ChatMarkdown';
import { fonts, radii, space, textMin, typography, useTheme } from '../lib/theme';
import { NotLoaded } from './NotLoaded';
import { EmptyState } from './EmptyState';

interface BranchHistoryEvent {
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  localId?: string;
}

function ThreadPermission({
  permission,
  onAnswer,
}: {
  permission: PendingPermission;
  onAnswer: (answer: PermissionAnswer, what?: string) => void;
}): React.ReactElement {
  const colors = useTheme();
  const { allShown, onText } = useAllShown();
  if (permission.sensitive)
    return (
      <SensitiveCard
        card={permission.sensitive}
        requestId={permission.requestId}
        onAnswer={(answer, what) => onAnswer(answer, what)}
      />
    );
  const { tool, about, details } = requestView(permission);
  return (
    <View
      testID="side-threads-permission-card"
      style={{
        backgroundColor: colors.waitingTint,
        borderRadius: radii.radius,
        padding: space.md,
        marginBottom: space.sm,
      }}
    >
      <Text style={{ fontFamily: fonts.bodyBold, color: colors.ink }}>{tool}</Text>
      {about === undefined ? null : (
        <Text style={{ color: colors.ink2, marginTop: 2 }}>{about}</Text>
      )}
      {details.length > 0 ? (
        <View style={{ marginTop: space.sm, marginHorizontal: -space.md }}>
          <CardTexts value={onText}>
            <CardDetails details={details} />
          </CardTexts>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
        <Pressable
          testID="side-threads-permission-deny"
          onPress={() => onAnswer('deny')}
          style={{
            borderWidth: 1,
            borderColor: colors.divider,
            borderRadius: radii.sm,
            paddingHorizontal: space.md,
            paddingVertical: space.xs,
          }}
        >
          <Text style={{ color: colors.ink }}>Deny</Text>
        </Pressable>
        <Pressable
          testID="side-threads-permission-approve"
          disabled={!allShown}
          onPress={() => onAnswer('approve')}
          style={{
            backgroundColor: colors.leaf,
            opacity: allShown ? 1 : 0.5,
            borderRadius: radii.sm,
            paddingHorizontal: space.md,
            paddingVertical: space.xs,
          }}
        >
          <Text style={{ color: colors.onAccent }}>Approve</Text>
        </Pressable>
      </View>
    </View>
  );
}

function useBranchHistory(
  chatId: string,
  branchId: string,
  running: boolean,
  forkFromSeq: number | null,
): { events: BranchHistoryEvent[]; read: ReturnType<typeof useScreenLoad<BranchHistoryEvent[]>> } {
  const read = useScreenLoad(`branch-history:${chatId}:${branchId}`, async () => {
    const r = await api.getChatHistory(chatId, { branchId });
    return r.events as unknown as BranchHistoryEvent[];
  });
  // While the thread is running it is read again every two seconds.
  React.useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void read.refresh(), 2000);
    return () => clearInterval(t);
  }, [running, read.refresh]);
  // Every `chat.branches` says the thread may have moved on: a turn started or settled, or the link came back.
  // Reading only while it is `running` would miss a turn's last words, and a quick turn altogether.
  const graph = useChatStore((s) => s.branchGraphs[chatId]);
  const readFor = React.useRef(graph);
  React.useEffect(() => {
    if (readFor.current === graph) return;
    readFor.current = graph;
    void read.retry();
  }, [graph, read.retry]);
  const events = React.useMemo(
    () => ownThreadEvents(read.value ?? [], forkFromSeq),
    [read.value, forkFromSeq],
  );
  return { events, read };
}

function StatusDot({ color }: { color: string }): React.ReactElement {
  return <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />;
}

export function SideThreadsScreen({ chatId }: { chatId: string }): React.ReactElement {
  const colors = useTheme();
  const goBack = useGoBack(`/chats/${chatId}`);
  const branchGraph = useChatStore((s) => s.branchGraphs[chatId]);
  const draft = useSideThreadsStore((s) => s.draftByChatId[chatId]);
  const activeTabId = useSideThreadsStore((s) => s.activeTabByChatId[chatId]);
  const setActiveTab = useSideThreadsStore((s) => s.setActiveTab);
  const pendingNewTab = useSideThreadsStore((s) => s.pendingNewTab[chatId] ?? false);
  const openThread = useSideThreadsStore((s) => s.openThread);

  const sideBranches = (branchGraph?.branches ?? []).filter((b) => b.sideThread);

  // spec/15 § TRIGGER — the host mints the new branch's id, so the trigger
  // can only ARM an expectation; this reconciler opens the tab once
  // `chat.branches` reports the real branch.
  const seenRef = React.useRef<Set<string> | null>(null);
  React.useEffect(() => {
    const ids = sideBranches.map((b) => b.branchId);
    const seen = seenRef.current;
    seenRef.current = new Set(ids);
    if (seen === null || !pendingNewTab) return;
    const newId = ids.find((id) => !seen.has(id));
    if (newId) openThread(chatId, newId);
  }, [chatId, sideBranches.map((b) => b.branchId).join(','), pendingNewTab, openThread]);

  const tabIds = draft
    ? [...sideBranches.map((b) => b.branchId), DRAFT_TAB_ID]
    : sideBranches.map((b) => b.branchId);
  const resolvedActive =
    activeTabId !== undefined && tabIds.includes(activeTabId)
      ? activeTabId
      : (tabIds[tabIds.length - 1] ?? null);
  const activeBranch = sideBranches.find((b) => b.branchId === resolvedActive);

  return (
    <View testID="side-threads-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingTop: space.sm,
          paddingHorizontal: space.md,
          paddingBottom: space.sm,
          backgroundColor: colors.paperRaised,
          borderBottomWidth: 1,
          borderColor: colors.divider,
        }}
      >
        <Pressable
          onPress={goBack}
          style={{ padding: space.sm }}
          accessibilityRole="button"
          accessibilityLabel="Back to the main chat"
          testID="side-threads-back"
        >
          <ChevronLeft size={22} color={colors.ink} />
        </Pressable>
        <Text style={{ ...typography.title, color: colors.ink, paddingHorizontal: space.sm }}>
          Threads
        </Text>
      </View>
      <ScrollView
        horizontal
        testID="side-threads-tabs"
        showsHorizontalScrollIndicator={false}
        style={{
          flexGrow: 0,
          borderBottomWidth: 1,
          borderColor: colors.divider,
          backgroundColor: colors.paperRaised,
        }}
        contentContainerStyle={{ paddingHorizontal: space.sm, paddingVertical: space.xs }}
      >
        {sideBranches.map((b) => (
          <ThreadTab
            key={b.branchId}
            chatId={chatId}
            branch={b}
            active={resolvedActive === b.branchId}
            onPress={() => setActiveTab(chatId, b.branchId)}
          />
        ))}
        {draft ? (
          <Pressable
            testID="side-threads-tab-draft"
            onPress={() => setActiveTab(chatId, DRAFT_TAB_ID)}
            style={{
              paddingHorizontal: space.md,
              paddingVertical: space.sm,
              borderRadius: radii.radius,
              backgroundColor: resolvedActive === DRAFT_TAB_ID ? colors.accentTint : 'transparent',
            }}
          >
            <Text style={{ color: colors.ink2, fontFamily: fonts.body, fontSize: 14 }}>
              New thread
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>
      {resolvedActive === DRAFT_TAB_ID && draft ? (
        <DraftPane chatId={chatId} draft={draft} />
      ) : activeBranch ? (
        <ThreadPane chatId={chatId} branch={activeBranch} />
      ) : (
        <EmptyState icon={GitFork} title="No side threads yet" />
      )}
    </View>
  );
}

function ThreadTab({
  chatId,
  branch,
  active,
  onPress,
}: {
  chatId: string;
  branch: ChatBranch;
  active: boolean;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const needsYou =
    (useChatStore((s) => s.sideThreadPermissions[`${chatId}::${branch.branchId}`])?.length ?? 0) >
    0;
  const dotColor = needsYou || branch.running ? colors.waiting : colors.ink3;
  return (
    <Pressable
      testID={`side-threads-tab-${branch.branchId}`}
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.xs,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
        borderRadius: radii.radius,
        backgroundColor: active ? colors.accentTint : 'transparent',
      }}
    >
      <StatusDot color={dotColor} />
      <Text style={{ color: colors.ink, fontFamily: fonts.body, fontSize: 14 }} numberOfLines={1}>
        {branch.name ?? branch.label}
      </Text>
    </Pressable>
  );
}

function DraftPane({
  chatId,
  draft,
}: {
  chatId: string;
  draft: SideThreadDraft;
}): React.ReactElement {
  const colors = useTheme();
  const expecting = useSideThreadsStore((s) => s.pendingNewTab[chatId] ?? false);
  const [text, setText] = React.useState('');
  const asked = useDraftSend(chatId, draft, expecting);
  const send = (): void => {
    const trimmed = text.trim();
    if (trimmed === '' || asked) return;
    startSideThread(chatId, draft.seq, trimmed, draft.fromBranchId);
  };
  return (
    <View style={{ flex: 1 }}>
      <Text
        testID="side-threads-draft-quote"
        style={{ margin: space.md, color: colors.ink3, fontSize: textMin }}
      >
        {offQuoteLabel(draft.quotedMessage)}
      </Text>
      <View style={{ flex: 1 }} />
      {asked ? (
        <View style={{ paddingHorizontal: space.md }}>
          <DeliveryLine chatId={asked.lane} localId={asked.localId} state={asked.state} />
        </View>
      ) : null}
      <View
        testID="side-threads-draft-footer"
        style={{
          flexDirection: 'row',
          padding: space.md,
          gap: space.sm,
        }}
      >
        <TextInput
          testID="side-threads-draft-composer"
          autoFocus
          editable={asked === null}
          value={asked?.message ?? text}
          onChangeText={setText}
          placeholder="Ask a side question…"
          placeholderTextColor={colors.inkFaint}
          style={{
            flex: 1,
            borderWidth: 1,
            borderColor: colors.divider,
            borderRadius: radii.radius,
            paddingHorizontal: space.md,
            paddingVertical: space.sm,
            color: colors.ink,
            backgroundColor: colors.paperRaised,
          }}
        />
        <Pressable
          testID="side-threads-draft-send"
          disabled={asked !== null}
          onPress={send}
          style={{
            opacity: asked ? 0.5 : 1,
            backgroundColor: colors.leaf,
            borderRadius: radii.radius,
            paddingHorizontal: space.lg,
            justifyContent: 'center',
          }}
        >
          <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyBold }}>Send</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** A message on its way to the thread, until the thread's own transcript has it. */
function UnsentMessage({ chatId, send }: { chatId: string; send: BranchSend }): React.ReactElement {
  const colors = useTheme();
  const state = useDeliveryState(chatId, send.localId, { lane: send.lane });
  return (
    <View testID="side-threads-unsent" style={{ marginBottom: space.sm }}>
      <View
        style={{
          alignSelf: 'flex-end',
          maxWidth: '85%',
          backgroundColor: colors.accentTint,
          borderRadius: radii.lg,
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
        }}
      >
        <ChatMarkdown content={send.message} color={colors.ink} selectable={false} />
      </View>
      <DeliveryLine chatId={send.lane} localId={send.localId} state={state} />
    </View>
  );
}

function ThreadPane({
  chatId,
  branch,
}: {
  chatId: string;
  branch: ChatBranch;
}): React.ReactElement {
  const colors = useTheme();
  const branchId = branch.branchId;
  const { events, read } = useBranchHistory(
    chatId,
    branchId,
    branch.running === true,
    branch.forkFromSeq,
  );
  const unsent = useBranchSends(chatId, branchId, events);
  const sendBack = useSendBackPending(chatId, branchId);
  const mainTimeline = useChatStore((s) => s.timelines[chatId]);
  const branchGraph = useChatStore((s) => s.branchGraphs[chatId]);
  const canInterrupt = useChatStore((s) => modelHasCapability(s.chats[chatId]?.model, 'interrupt'));
  const permissions = useChatStore(
    (s) => s.sideThreadPermissions[`${chatId}::${branchId}`] ?? EMPTY_PERMISSIONS,
  );
  const [text, setText] = React.useState('');

  // The transcript stays at its newest message unless the reader has dragged away from it. Another thread
  // opens there, and what was just sent is always brought into view.
  const scroller = React.useRef<ScrollViewInstance>(null);
  const atEnd = React.useRef(true);
  const follow = useFollowEnd(scroller);
  const followIfAtEnd = (): void => {
    if (atEnd.current) follow();
  };
  const settle = (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    atEnd.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 24;
  };
  const justSent = unsent.at(-1)?.localId;
  const toEnd = React.useCallback(() => {
    atEnd.current = true;
    follow();
  }, [follow]);
  React.useEffect(toEnd, [toEnd, branchId]);
  React.useEffect(() => {
    if (justSent !== undefined) toEnd();
  }, [toEnd, justSent]);

  const quoted =
    branch.forkFromSeq === null
      ? null
      : branch.parentBranchId === branchGraph?.activeBranchId
        ? ((mainTimeline ?? []).find((e) => e.seq === branch.forkFromSeq)?.content ?? null)
        : null;

  const send = (): void => {
    const trimmed = text.trim();
    if (trimmed === '') return;
    setText('');
    void sendToBranch(chatId, branchId, trimmed).then((kept) => {
      if (!kept) setText((now) => (now === '' ? trimmed : `${trimmed}\n${now}`));
    });
  };

  return (
    <View style={{ flex: 1 }} testID={`side-threads-pane-${branchId}`}>
      {quoted !== null ? (
        <Text style={{ margin: space.md, marginBottom: 0, color: colors.ink3, fontSize: textMin }}>
          {offQuoteLabel(quoted)}
        </Text>
      ) : null}
      <ScrollView
        testID="side-threads-transcript"
        ref={scroller}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: space.md }}
        onContentSizeChange={followIfAtEnd}
        onLayout={followIfAtEnd}
        onScrollBeginDrag={() => {
          atEnd.current = false;
        }}
        onScrollEndDrag={settle}
        onMomentumScrollEnd={settle}
      >
        {read.value === undefined ? (
          <NotLoaded
            view={read.view}
            error={read.view === 'failed' ? read.error : null}
            onRetry={() => void read.retry()}
          />
        ) : null}
        {events.map((e) => {
          const failed = threadError(e);
          if (failed) return <TurnErrorRow key={e.seq} chatId={chatId} entry={failed} />;
          return (
            <Pressable
              key={e.seq}
              testID={`side-threads-msg-${e.seq}`}
              onLongPress={() => openSideThreadDraft(chatId, e.seq, e.content, branchId)}
              delayLongPress={350}
              style={{
                alignSelf: e.role === 'user' ? 'flex-end' : 'stretch',
                maxWidth: e.role === 'user' ? '85%' : '100%',
                marginBottom: space.sm,
                backgroundColor: e.role === 'user' ? colors.accentTint : undefined,
                borderRadius: e.role === 'user' ? radii.lg : 0,
                paddingHorizontal: e.role === 'user' ? space.md : 0,
                paddingVertical: e.role === 'user' ? space.sm : 0,
              }}
            >
              <ChatMarkdown content={e.content} color={colors.ink} selectable={false} />
            </Pressable>
          );
        })}
        {unsent.map((s) => (
          <UnsentMessage key={s.localId} chatId={chatId} send={s} />
        ))}
        {permissions.map((p) => (
          <ThreadPermission
            key={p.requestId}
            permission={p}
            onAnswer={(answer, what) =>
              void answerPermission({ chatId, branchId, requestId: p.requestId, what }, answer)
            }
          />
        ))}
      </ScrollView>
      <View
        testID={`side-threads-footer-${branchId}`}
        style={{ borderTopWidth: 1, borderColor: colors.divider }}
      >
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', padding: space.sm, gap: space.sm }}>
          {branch.running && canInterrupt ? (
            <Pressable
              testID="side-threads-stop"
              onPress={() => stopBranch(chatId, branchId)}
              style={{
                borderWidth: 1,
                borderColor: colors.divider,
                borderRadius: radii.radius,
                paddingHorizontal: space.md,
                justifyContent: 'center',
              }}
            >
              <Text style={{ color: colors.red }}>Stop</Text>
            </Pressable>
          ) : null}
          <Pressable
            testID="side-threads-send-back"
            disabled={branch.sentBack === true || sendBack !== null}
            onPress={() => sendBackToChat(chatId, branchId)}
            style={{
              borderWidth: 1,
              borderColor: colors.divider,
              borderRadius: radii.radius,
              paddingHorizontal: space.md,
              justifyContent: 'center',
              opacity: branch.sentBack || sendBack ? 0.5 : 1,
            }}
          >
            <Text style={{ color: colors.leafSoft }}>
              {branch.sentBack ? 'Sent back' : 'Send back to chat'}
            </Text>
          </Pressable>
          {sendBack ? (
            <DeliveryLine
              chatId={sendBack.lane}
              localId={sendBack.localId}
              state={sendBack.state}
            />
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', padding: space.md, paddingTop: 0, gap: space.sm }}>
          <TextInput
            testID={`side-threads-composer-${branchId}`}
            value={text}
            onChangeText={setText}
            placeholder="Message"
            placeholderTextColor={colors.inkFaint}
            style={{
              flex: 1,
              borderWidth: 1,
              borderColor: colors.divider,
              borderRadius: radii.radius,
              paddingHorizontal: space.md,
              paddingVertical: space.sm,
              color: colors.ink,
              backgroundColor: colors.paperRaised,
            }}
          />
          <Pressable
            testID={`side-threads-send-${branchId}`}
            onPress={send}
            style={{
              backgroundColor: colors.leaf,
              borderRadius: radii.radius,
              paddingHorizontal: space.lg,
              justifyContent: 'center',
            }}
          >
            <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyBold }}>Send</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

// A selector returning `x ?? []` hands zustand's `useSyncExternalStore` a
// FRESH array identity every render even when nothing changed, which never
// settles and re-renders forever — share one empty array instead.
const EMPTY_PERMISSIONS: PendingPermission[] = [];
