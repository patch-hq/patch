// ChatRoute — main panel for /chats/:chatId.
//
// Renders header + event stream + composer. Real diff viewer + file browser
// land in group 19 (the Monaco editor right-rail).
import type { JSX } from 'react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useMarkChatNotificationsRead } from '../stores/notificationsStore.js';
import { useParams } from 'react-router-dom';
import { RemoteCallBanner } from '../components/RemoteCallBanner.js';
import { SPECIAL_THREAD_IDS, modelHasCapability, errorCopy } from '@patch/wire';
import { ContinuationDivider } from '../components/ContinuationDivider.js';
import { ModelSwitchRule } from '../components/ModelSwitchRule.js';
import { isHostAway } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { ChatHeader } from '../components/ChatHeader.js';
import { useGroupDrawsHeaderFor } from '../lib/groupHeaderContext.js';
import { RateLimitCard } from '../components/RateLimitCard.js';
import { ChatFind } from '../components/ChatFind.js';
import { ArchivedBanner } from '../components/ArchivedBanner.js';
import { SnoozedBanner } from '../components/SnoozedBanner.js';
import { HiddenBanner } from '../components/HiddenBanner.js';
import { ParentChatBar } from '../components/ParentChatBar.js';
import { FinishedGoalBanner, GoalBanner } from '../components/GoalBanner.js';
import { TaskBar } from '../components/TaskBar.js';
import { ReminderBanner } from '../components/ReminderBanner.js';
import { ManagerBar } from '../components/ManagerBar.js';
import { WakeBar } from '../components/WakeBar.js';
import { JobTickBar } from '../components/JobTickBar.js';
import { api } from '../api/rest.js';
import { Composer, type ComposerHandle } from '../components/Composer.js';
import { HookBlockCard } from '../components/HookBlockCard.js';
import { useWholeChatDrop } from '../lib/wholeChatDrop.js';
import { ClaudeDisconnectedBanner } from '../components/ClaudeDisconnectedBanner.js';
import { ChatSignInBanner } from '../components/ChatSignInBanner.js';
import { OutOfUsageBanner } from '../components/OutOfUsageBanner.js';
import { RetiredModelBanner } from '../components/RetiredModelBanner.js';
import { JobBar } from '../components/JobBar.js';
import { ChatHostBanner } from '../components/ChatHostBanner.js';
import { EmptyChat } from '../components/EmptyChat.js';
import { ChatNotFound } from '../components/ChatNotFound.js';
import { useUiStore } from '../stores/uiStore.js';
import { addToTodoList } from '../lib/addToTodo.js';
import type { OutgoingFile } from '../lib/sendQueue.js';
import type { PatchWs } from '../api/ws.js';
import { MeetingLayout } from '../components/MeetingPanel.js';
import { isMeetingShown, useMeetingStore } from '../stores/meetingStore.js';
import { BackgroundTaskBar } from '../components/BackgroundTaskBar.js';
import { StrayProcessBar } from '../components/StrayProcessBar.js';
import { BrowserHandoffPanel } from '../components/BrowserHandoffPanel.js';
import { SignInCard } from '../components/SignInCard.js';
import { ArtifactBar } from '../components/ArtifactBar.js';
import { type AttemptSelection } from '../lib/turnAttempts.js';
import { NeedsYouBar } from '../components/NeedsYouBar.js';
import { useReadAloudOfFresh } from '../chat/useReadAloudOfFresh.js';
import { useChatOpen } from '../chat/useChatOpen.js';
import { useChatActions } from '../chat/useChatActions.js';
import { useTurnActions } from '../chat/useTurnActions.js';
import { useSend } from '../chat/useSend.js';
import { useTranscriptScroll } from '../chat/useTranscriptScroll.js';
import { ScrollControls } from '../chat/ScrollControls.js';
import { renderPlan, type TranscriptView } from '../chat/TranscriptRows.js';
import { deriveTranscript, newPlanState, planRows } from '../chat/derive/transcriptPlan.js';
import { answerSeqsOf } from '../chat/timeline/TimelineEntry.js';
import { LoadEarlier, WakeHoldBubble } from '../chat/timeline/TurnStatus.js';
import { ProviderContextPanel } from '../chat/timeline/messageParts.js';
import {
  EMPTY_HANDOFFS,
  EMPTY_TIMELINE,
  PendingApprovalCountContext,
} from '../chat/timeline/timelineShared.js';
import { BlobChatIdContext } from '../chat/timeline/tools/blobs.js';
import { AgentRunningBar } from '../components/AgentRunningBar.js';
import { DelegateStrip } from '../components/DelegateStrip.js';

/** What the Manager is, said where a newcomer first meets it: its empty chat. */
const MANAGER_EMPTY_LINE = 'Ask about any of your chats, or have it message them for you.';

export function ChatRoute(props: {
  ws: PatchWs | null;
  /**
   * Panes and tabs (spec/14 § Panes and tabs): an explicit chatId, bypassing
   * the `:chatId` route param. Only the `/chats/:chatId` route omits it.
   */
  chatId?: string;
  /** Only the focused pane's active tab may claim `chatStore.activeChatId`. */
  focused?: boolean;
  /** Panes and tabs: a `?seq=` jump carried on the tab instead of the URL. */
  initialSeq?: number | null;
  onSeqConsumed?: () => void;
}): JSX.Element {
  const { chatId: paramChatId = '' } = useParams<{ chatId: string }>();
  const chatId = props.chatId ?? paramChatId;
  // Keyed by chat: everything below is local state owned by exactly one chat.
  return (
    <ChatScreen
      key={chatId}
      chatId={chatId}
      inPane={props.chatId !== undefined}
      ws={props.ws}
      focused={props.focused ?? true}
      initialSeq={props.initialSeq ?? null}
      onSeqConsumed={props.onSeqConsumed}
    />
  );
}

function ChatScreen({
  ws,
  chatId,
  inPane,
  focused,
  initialSeq,
  onSeqConsumed,
}: {
  ws: PatchWs | null;
  chatId: string;
  inPane: boolean;
  focused: boolean;
  initialSeq: number | null;
  onSeqConsumed?: () => void;
}): JSX.Element {
  useMarkChatNotificationsRead(chatId);
  const row = useChatStore((s) => s.chats[chatId]);
  // spec/04 § Branching — the chat's track graph (undefined until the host
  // publishes one; a single-root graph shows no switcher).
  const timeline = useChatStore((s) => s.timelines[chatId] ?? EMPTY_TIMELINE);
  const turnEnds = useChatStore((s) => s.turnEnds[chatId]);
  // spec/14 § Main chat panel — Hand-off rows: each hand-off's state, by its own message's seq.
  const voiceHandoffs = useChatStore((s) => s.voiceHandoffs[chatId] ?? EMPTY_HANDOFFS);
  // The chat's agent's answers, drawn inside their hand-off's row rather than again below.
  const handoffAnswerSeqs = useMemo(() => answerSeqsOf(voiceHandoffs), [voiceHandoffs]);
  const pushError = useUiStore((s) => s.pushError);
  useReadAloudOfFresh(chatId, timeline);
  const replaying = useChatStore((s) => s.replaying[chatId] === true);
  // A message waiting on an away host reads "Waiting"; otherwise "Sending…". The
  // server's status for this chat says which (spec/05 § Chat status), never presence.
  const hostOnline = !useChatStore((st) => isHostAway(st.chats[chatId]?.chatStatus));

  // A turned-off Speakers thread loses its composer (spec/06); the Manager's flag leaves its chat usable.
  const disabledThread: boolean = (row?.disabled ?? false) && chatId !== SPECIAL_THREAD_IDS.manager;
  const composerBlocked: boolean = disabledThread;

  const { editedToBranchRef } = useChatOpen(chatId, ws, focused, row?.snoozeRecords);
  const scroll = useTranscriptScroll({ chatId, timeline, inPane, initialSeq, onSeqConsumed });
  const { streamRef, contentRef, windowStart, expandTo } = scroll;

  // Dropping a file anywhere over the chat panel attaches it; `composerRef` reaches the composer's attachments.
  const composerRef = useRef<ComposerHandle>(null);
  const meeting = useMeetingStore((s) => s.byChat[chatId]);
  const meetingFolded = useMeetingStore((s) => s.folded[chatId] === true);
  const meetingShown = isMeetingShown(meeting, meetingFolded);
  const chatDrop = useWholeChatDrop(composerRef);
  const groupDrawsHeader = useGroupDrawsHeaderFor(chatId);
  const actions = useChatActions(chatId, ws, timeline);
  const turns = useTurnActions(chatId, ws, timeline, row?.model, editedToBranchRef);
  const { handlePromote, promoteHover, pendingApprovalCount } = actions;
  const { turnEdit, handleFork, endTurnEdit } = turns;

  // spec/14 § Attempt pager — which attempt each re-sent turn's pager is parked
  // on, by the turn's own seq. Absent means the one that settled (the last).
  const [attemptSelRaw, setAttemptSel] = useState<ReadonlyMap<number, AttemptSelection>>(new Map());
  const handleAttemptAt = useCallback((seq: number, idx: number, lastSeq: number) => {
    setAttemptSel((m) => new Map(m).set(seq, { idx, lastSeq }));
  }, []);
  const {
    handleSend,
    hookChecking,
    hookBlock,
    handleHookSendAnyway,
    handleHookEdit,
    handleHookUseSuggestion,
  } = useSend({ chatId, ws, row, turnEdit, handleFork, endTurnEdit, handlePromote });

  if (!row) {
    return <ChatNotFound chatId={chatId} />;
  }

  async function handleAddToTodo(message: string, files: OutgoingFile[]): Promise<boolean> {
    try {
      await addToTodoList(chatId, message, files);
      return true;
    } catch (err) {
      pushError(errorCopy.failed('add task'), { detail: (err as Error).message });
      return false;
    }
  }

  function handleStop(): void {
    // Interrupt the in-flight turn; queued turns then drain as normal.
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return;
    }
    try {
      ws.send({ type: 'chat.stop_request', chatId });
    } catch (err) {
      pushError(errorCopy.failed('stop'), { detail: (err as Error).message });
    }
  }

  const model = deriveTranscript(timeline, row, turnEnds, attemptSelRaw, promoteHover);
  const { queuedFrom, showThinking } = model;
  const planState = newPlanState();
  const view: TranscriptView = {
    chatId,
    row,
    model,
    voiceHandoffs,
    hostOnline,
    actions,
    turns,
    handleAttemptAt,
  };
  // The live transcript and the queued block sit either side of the thinking indicator.
  const renderEntries = (from: number, to: number): JSX.Element[] =>
    renderPlan(planRows(model, planState, from, to, handoffAnswerSeqs), view);

  return (
    <main
      className={`chat-main${chatDrop.dragActive ? ' chat-drag-active' : ''}`}
      data-testid="chat-main"
      onDragEnter={chatDrop.handlers.onDragEnter}
      onDragOver={chatDrop.handlers.onDragOver}
      onDragLeave={chatDrop.handlers.onDragLeave}
      onDrop={chatDrop.handlers.onDrop}
    >
      {chatDrop.dragActive ? (
        <div className="chat-drop-hint" data-testid="chat-drop-hint" aria-hidden>
          {chatDrop.dropBlocked ? 'Can’t attach right now' : 'Drop to attach'}
        </div>
      ) : null}
      {groupDrawsHeader ? null : <ChatHeader row={row} />}
      {/* Under the header, not across the top of the window: up there it sat
          on the desktop's traffic lights and the header's buttons. Only the
          focused pane draws it, so a split view shows it once. */}
      {focused ? <RemoteCallBanner /> : null}
      <ChatFind
        key={chatId}
        streamRef={streamRef}
        contentVersion={timeline.length}
        onOpen={() => expandTo(0, false)}
      />
      <JobTickBar chatId={row.chatId} />
      {row.jobId ? (
        <JobBar chatId={row.chatId} jobId={row.jobId} at={row.lastUserActivity} />
      ) : null}
      {row.parentChatId ? (
        <ParentChatBar
          chatId={row.chatId}
          parentChatId={row.parentChatId}
          spawnedName={row.parentChatName}
        />
      ) : null}
      <div className="status-list" data-testid="status-list">
        <GoalBanner
          row={row}
          onDone={() =>
            void handleSend('I have done what the goal was waiting on. Carry on with the goal.')
          }
        />
        <FinishedGoalBanner
          row={row}
          onReset={(condition) => void handleSend(`/goal ${condition}`)}
        />
        <BackgroundTaskBar chatId={chatId} />
        <StrayProcessBar chatId={chatId} />
        <DelegateStrip chatId={chatId} />
        <ArtifactBar chatId={chatId} />
      </div>
      {chatId === SPECIAL_THREAD_IDS.manager ? <ManagerBar row={row} /> : null}
      <ReminderBanner row={row} />
      <ProviderContextPanel row={row} />
      <WakeBar row={row} />
      <BrowserHandoffPanel chatId={chatId} />
      <RetiredModelBanner row={row} />
      <ArchivedBanner row={row} />
      <HiddenBanner row={row} />
      <SnoozedBanner row={row} />
      {/* Provider accounts are shared by every host (spec/10): no host is named. */}
      <ClaudeDisconnectedBanner model={row.model ?? undefined} />
      <ChatSignInBanner status={row.chatStatus} model={row.model ?? undefined} />
      {/* And so is credit. Every chat on a spent host says so, because the
          per-chat bubble only reaches whichever chat you happen to have open —
          it cannot tell you that the other twenty are stuck too. */}
      <OutOfUsageBanner hostId={row.hostId} model={row.model ?? undefined} chatId={chatId} />
      <MeetingLayout chatId={chatId}>
        <ChatHostBanner row={row} />
        <BlobChatIdContext.Provider value={chatId}>
          <PendingApprovalCountContext.Provider value={pendingApprovalCount}>
            <section
              className="chat-stream"
              data-testid="chat-stream"
              ref={streamRef}
              {...scroll.streamProps}
            >
              <div className="chat-stream-content" ref={contentRef}>
                {timeline.length === 0 && !showThinking ? (
                  <EmptyChat
                    title={replaying ? 'Loading…' : undefined}
                    line={
                      !replaying && chatId === SPECIAL_THREAD_IDS.manager
                        ? MANAGER_EMPTY_LINE
                        : undefined
                    }
                  />
                ) : (
                  <>
                    <ContinuationDivider row={row} edge="start" />
                    <LoadEarlier chatId={chatId} />
                    {renderEntries(Math.min(windowStart, queuedFrom), queuedFrom)}
                  </>
                )}
                <SignInCard chatId={chatId} />
                {showThinking ? (
                  <div
                    className="msg msg-assistant thinking"
                    data-testid="thinking-indicator"
                    aria-live="polite"
                  >
                    <div className="content thinking-dots" aria-label="assistant is thinking">
                      <span />
                      <span />
                      <span />
                    </div>
                  </div>
                ) : null}
                {renderEntries(queuedFrom, timeline.length)}
                <ModelSwitchRule chatId={chatId} />
                <ContinuationDivider row={row} edge="end" />
                {/* The limit notice belongs HERE, under the last message, not
                    in the banner stack above the transcript. It is about the
                    turn you just sent — the reply that is not coming yet — so
                    it reads as the next thing in the conversation. Up in the
                    chrome it was one more permanent-looking strip among six. */}
                <RateLimitCard row={row} />
                <WakeHoldBubble row={row} />
                {/* spec/14 § Transcript: shown from what the device holds while
                    newer entries are on their way; gone once current. */}
                {replaying && timeline.length > 0 ? (
                  <div className="catching-up" data-testid="catching-up" aria-live="polite">
                    Catching up…
                  </div>
                ) : null}
              </div>
              <ScrollControls scroll={scroll} />
            </section>
          </PendingApprovalCountContext.Provider>
        </BlobChatIdContext.Provider>
        <TaskBar key={`tasks-${row.chatId}`} row={row} />
        {composerBlocked ? (
          <div className="composer-readonly" data-testid="composer-readonly">
            Disabled. Re-enable from the header to use it again.
          </div>
        ) : (
          // Keyed so one chat's typed-but-unsent text never leaks into another on a chat switch.
          <>
            {hookBlock ? (
              <HookBlockCard
                results={hookBlock.results.filter(
                  (r) => r.status !== 'ok' || r.decision === 'block',
                )}
                onUseSuggestion={handleHookUseSuggestion}
                onEdit={handleHookEdit}
                onSendAnyway={handleHookSendAnyway}
              />
            ) : null}
            <NeedsYouBar chatId={chatId} />
            <AgentRunningBar chatId={chatId} />
            <Composer
              key={chatId}
              ref={composerRef}
              chatId={chatId}
              onScheduleSend={async (message, at) => {
                await api.setLoop(chatId, { message, at });
              }}
              onAddToTodo={handleAddToTodo}
              {...(turnEdit
                ? { editingTurn: { text: turnEdit.text, n: turnEdit.n, onCancel: endTurnEdit } }
                : {})}
              // Opening a chat puts the cursor in the composer; the key above re-runs the mount effect on every navigation.
              autoFocus
              onSend={handleSend}
              checking={hookChecking}
              {...(meetingShown ? { placeholder: 'Ask about the meeting…' } : {})}
              {...(modelHasCapability(row.model, 'interrupt') ? { onStop: handleStop } : {})}
            />
          </>
        )}
      </MeetingLayout>
    </main>
  );
}
