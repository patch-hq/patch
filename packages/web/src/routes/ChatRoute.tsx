// ChatRoute — main panel for /chats/:chatId.
//
// Renders header + event stream + composer. Real diff viewer + file browser
// land in group 19 (the Monaco editor right-rail).
import { useChatRow } from '../lib/chatRows.js';
import type { JSX } from 'react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { RemoteCallBanner } from '../components/RemoteCallBanner.js';
import {
  SPECIAL_THREAD_IDS,
  answerPlaceholder,
  modelHasCapability,
  needsYouWords,
  errorCopy,
  stopWarning,
} from '@patch/wire';
import { ContinuationDivider } from '../components/ContinuationDivider.js';
import { ModelSwitchRule } from '../components/ModelSwitchRule.js';
import {
  type ChatRow,
  type Connection,
  submitChange,
  useChatHistoryView,
  useChatStore,
  useReadEverything,
  waitingCards,
  DENY_PLACEHOLDER,
} from '@patch/client';
import { LoadState } from '../components/LoadState.js';
import { useChatStatus } from '../chat/useChatStatus.js';
import { AgentRow } from '../components/AgentRow.js';
import { NotSentChanges } from '../chat/timeline/DeliveryStatus.js';
import { ChatBar } from '../components/ChatBar.js';
import { SubscribedRows } from '../chat/SubscribedRows.js';
import { RateLimitCard } from '../components/RateLimitCard.js';
import { PageFind } from '../components/PageFind.js';
import { ArchivedBanner } from '../components/ArchivedBanner.js';
import { SnoozedBanner } from '../components/SnoozedBanner.js';
import { HiddenBanner } from '../components/HiddenBanner.js';
import { ParentChatBar } from '../components/ParentChatBar.js';
import { RunningProblemsBanner } from '../components/RunningProblemsBanner.js';
import { TaskBar } from '../components/TaskBar.js';
import { ReminderBanner } from '../components/ReminderBanner.js';
import { WakeBar } from '../components/WakeBar.js';
import { JobTickBar } from '../components/JobTickBar.js';
import { api } from '../api/rest.js';
import { Composer } from '../components/Composer.js';
import { HookBlockCard } from '../components/HookBlockCard.js';
import { useWholeChatDrop } from '../lib/wholeChatDrop.js';
import { ClaudeDisconnectedBanner } from '../components/ClaudeDisconnectedBanner.js';
import { ChatSignInBanner } from '../components/ChatSignInBanner.js';
import { OutOfUsageBanner } from '../components/OutOfUsageBanner.js';
import { JobBar } from '../components/JobBar.js';
import { EmptyChat } from '../components/EmptyChat.js';
import { ChatNotFound } from '../components/ChatNotFound.js';
import { useUiStore } from '../stores/uiStore.js';
import { addToTodoList } from '../lib/addToTodo.js';
import type { OutgoingFile } from '../lib/outgoingAttachments.js';
import { MeetingLayout } from '../components/MeetingPanel.js';
import { isMeetingShown, useMeetingStore } from '../stores/meetingStore.js';
import { BrowserHandoffPanel } from '../components/BrowserHandoffPanel.js';
import { ScreenControlBar } from '../components/ScreenControlBar.js';
import { SignInCard } from '../components/SignInCard.js';
import { DecisionDock } from '../components/decisions/DecisionDock.js';
import { useAnswering, useDenying, type Answerer } from '../components/decisions/deckView.js';
import { useReadAloud } from '../lib/readAloud.js';
import { callUpOnChat, useVoiceStore } from '../stores/voiceStore.js';
import { useChatOpen } from '../chat/useChatOpen.js';
import { useChatActions } from '../chat/useChatActions.js';
import { useTurnActions } from '../chat/useTurnActions.js';
import { useSend } from '../chat/useSend.js';
import { useTranscriptScroll } from '../chat/useTranscriptScroll.js';
import { ScrollControls } from '../chat/ScrollControls.js';
import { renderRows, type TranscriptView } from '../chat/TranscriptRows.js';
import { deriveTranscript, rowsFrom } from '../chat/derive/transcriptModel.js';
import { rowsOf, rowsStateOf, type AttemptSelection } from '@patch/wire/rows';
import { LoadEarlier, WakeHoldBubble } from '../chat/timeline/TurnStatus.js';
import { ProviderContextPanel } from '../chat/timeline/messageParts.js';
import { EMPTY_TIMELINE, ApprovalSweepContext } from '../chat/timeline/timelineShared.js';
import { ChatPreviews } from '../chat/ChatPreviews.js';
import { BlobChatIdContext } from '../chat/timeline/tools/blobs.js';

/** What the Manager is, said where a newcomer first meets it: its empty chat. */
const MANAGER_EMPTY_LINE = 'Ask about any of your chats, or have it message them for you.';

export function ChatRoute({
  ws,
  chatId,
  focused,
  initialSeq,
  onSeqConsumed,
}: {
  ws: Connection | null;
  chatId: string;
  /** The focused group's tab: it alone clears snooze Back, counts towards a batch and draws the remote-call banner. */
  focused: boolean;
  /** A search result's jump target, carried on the tab. */
  initialSeq: number | null;
  onSeqConsumed?: () => void;
}): JSX.Element {
  const row = useChatRow(chatId);
  return row ? (
    <ChatPane
      ws={ws}
      row={row}
      focused={focused}
      initialSeq={initialSeq}
      {...(onSeqConsumed ? { onSeqConsumed } : {})}
    />
  ) : (
    <ChatNotFound chatId={chatId} />
  );
}

function ChatPane({
  ws,
  row,
  focused,
  initialSeq,
  onSeqConsumed,
}: {
  ws: Connection | null;
  row: ChatRow;
  focused: boolean;
  initialSeq: number | null;
  onSeqConsumed?: () => void;
}): JSX.Element {
  const { chatId } = row;
  const { status, archiveArtifact } = useChatStatus(row);
  // spec/04 § Branching — the chat's track graph (undefined until the host
  // publishes one; a single-root graph shows no switcher).
  const timeline = useChatStore((s) => s.timelines[chatId] ?? EMPTY_TIMELINE);
  const pushError = useUiStore((s) => s.pushError);
  const callLive = useVoiceStore((s) => callUpOnChat(s.calls, chatId));
  useReadEverything(useReadAloud, chatId, timeline, callLive);
  const history = useChatHistoryView(chatId);

  // A turned-off Speakers thread loses its composer (spec/06); the Manager's flag leaves its chat usable.
  const disabledThread: boolean = (row.disabled ?? false) && chatId !== SPECIAL_THREAD_IDS.manager;
  const composerBlocked: boolean = disabledThread;

  const { editedToBranchRef } = useChatOpen(chatId, ws, focused, row.snoozeRecords);
  const waiting = useMemo(() => waitingCards(row, timeline), [row, timeline]);
  const scroll = useTranscriptScroll({ chatId, timeline, initialSeq, waiting, onSeqConsumed });
  const { streamRef, contentRef, windowStart, expandTo } = scroll;

  const meeting = useMeetingStore((s) => s.byChat[chatId]);
  const meetingFolded = useMeetingStore((s) => s.folded[chatId] === true);
  const meetingShown = isMeetingShown(meeting, meetingFolded);
  const chatDrop = useWholeChatDrop({ chatId, noComposer: composerBlocked });
  const actions = useChatActions(chatId, ws, timeline);
  const turns = useTurnActions(chatId, ws, timeline, row.model, editedToBranchRef);
  const { promoteHover, approvalSweep } = actions;
  const { turnEdit, handleFork, endTurnEdit } = turns;

  // spec/14 § Attempt pager — which attempt each re-sent turn's pager is parked
  // on, by the turn's own seq. Absent means the one that settled (the last).
  const [attemptSelRaw, setAttemptSel] = useState<ReadonlyMap<number, AttemptSelection>>(new Map());
  const handleAttemptAt = useCallback((seq: number, idx: number, lastSeq: number) => {
    setAttemptSel((m) => new Map(m).set(seq, { idx, lastSeq }));
  }, []);
  const { handleSend, hookBlock, handleHookSendAnyway, handleHookEdit, handleHookUseSuggestion } =
    useSend({ chatId, ws, row, turnEdit, handleFork, endTurnEdit });
  const answering = useAnswering(chatId);
  const denying = useDenying(chatId);
  const answerRef = useRef<Answerer | null>(null);

  async function handleAddToTodo(message: string, files: OutgoingFile[]): Promise<boolean> {
    try {
      await addToTodoList(chatId, message, files);
      return true;
    } catch (err) {
      pushError(errorCopy.failed('add task'), { detail: err as Error });
      return false;
    }
  }

  async function handleStop(): Promise<void> {
    // Interrupt the in-flight turn; queued turns then drain as normal.
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return;
    }
    const warning = stopWarning(row.runningAgents);
    if (
      warning &&
      !(await useUiStore.getState().confirm({ ...warning, confirmLabel: 'Stop', danger: true }))
    ) {
      return;
    }
    submitChange('chat.stop', {
      chatId,
      ...(row.chatStatus?.turnId !== undefined ? { turnId: row.chatStatus.turnId } : {}),
    }).catch((err: unknown) => pushError(errorCopy.failed('stop'), { detail: err as Error }));
  }

  const rowsState = rowsStateOf(timeline);
  const built = rowsOf(rowsState, row.chatStatus?.lastEnd);
  const model = deriveTranscript(timeline, row, built, attemptSelRaw, promoteHover);
  const { showThinking } = model;
  const shown = rowsFrom(model.live, rowsState, windowStart);
  const view: TranscriptView = {
    chatId,
    row,
    model,
    actions,
    turns,
    handleAttemptAt,
  };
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
      <ChatBar row={row} status={status} onArchiveItem={archiveArtifact} />
      {/* Under the header, not across the top of the window: up there it sat
          on the desktop's traffic lights and the header's buttons. Only the
          focused pane draws it, so a split view shows it once. */}
      {focused ? <RemoteCallBanner /> : null}
      <PageFind key={chatId} streamRef={streamRef} label="chat" onOpen={() => expandTo(0, false)} />
      <SubscribedRows chatId={row.chatId} />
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
      <RunningProblemsBanner chatId={chatId} />
      <ReminderBanner row={row} />
      <ProviderContextPanel chatId={chatId} />
      <WakeBar row={row} />
      <BrowserHandoffPanel chatId={chatId} />
      <ScreenControlBar chatId={chatId} />
      <ArchivedBanner row={row} />
      <HiddenBanner row={row} />
      <SnoozedBanner row={row} />
      {/* Provider accounts are shared by every host (spec/10): no host is named.
          Only when there is no composer: the composer says it itself, beside
          the field it disables, so the banner would say it twice. */}
      {composerBlocked ? <ClaudeDisconnectedBanner model={row.model ?? undefined} /> : null}
      <ChatSignInBanner status={row.chatStatus} model={row.model ?? undefined} />
      {/* And so is credit. Every chat on a spent host says so, because the
          per-chat bubble only reaches whichever chat you happen to have open —
          it cannot tell you that the other twenty are stuck too. */}
      <OutOfUsageBanner hostId={row.hostId} model={row.model ?? undefined} chatId={chatId} />
      <MeetingLayout chatId={chatId}>
        <ChatPreviews chatId={chatId}>
          <BlobChatIdContext.Provider value={chatId}>
            <ApprovalSweepContext.Provider value={approvalSweep}>
              <section
                className="chat-stream"
                data-testid="chat-stream"
                ref={streamRef}
                {...scroll.streamProps}
              >
                <div className="chat-stream-content" ref={contentRef}>
                  {timeline.length === 0 && !showThinking ? (
                    history.view === 'shown' ? (
                      <EmptyChat
                        line={
                          chatId === SPECIAL_THREAD_IDS.manager ? MANAGER_EMPTY_LINE : undefined
                        }
                      />
                    ) : (
                      <LoadState
                        view={history.view}
                        failed={{ text: history.error ?? '' }}
                        onRetry={() => ws?.requestHistory(chatId, { force: true })}
                      />
                    )
                  ) : (
                    <>
                      <ContinuationDivider row={row} edge="start" />
                      <LoadEarlier chatId={chatId} />
                      {renderRows(shown, view)}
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
                  {renderRows(model.queued, view)}
                  <ModelSwitchRule chatId={chatId} />
                  <ContinuationDivider row={row} edge="end" />
                  {/* The limit notice belongs HERE, under the last message, not
                    in the banner stack above the transcript. It is about the
                    turn you just sent — the reply that is not coming yet — so
                    it reads as the next thing in the conversation. Up in the
                    chrome it was one more permanent-looking strip among six. */}
                  <RateLimitCard row={row} />
                  <WakeHoldBubble row={row} />
                  <DecisionDock chatId={chatId} answerer={answerRef} />
                </div>
                <ScrollControls scroll={scroll} request={needsYouWords(row)} />
              </section>
            </ApprovalSweepContext.Provider>
          </BlobChatIdContext.Provider>
        </ChatPreviews>
        <div className="chat-foot">
          <TaskBar key={`tasks-${row.chatId}`} row={row} />
          {composerBlocked ? (
            <>
              <div className="composer-readonly" data-testid="composer-readonly">
                Disabled. Re-enable from the header to use it again.
              </div>
            </>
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
              <AgentRow agents={status.agents} />
              <NotSentChanges lane={chatId} />
              <Composer
                key={chatId}
                chatId={chatId}
                showCall={false}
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
                answering={answering}
                denying={denying}
                answerRef={answerRef}
                {...(denying
                  ? { placeholder: DENY_PLACEHOLDER }
                  : answering
                    ? { placeholder: answerPlaceholder(answering.card.kind) }
                    : meetingShown
                      ? { placeholder: 'Ask about the meeting…' }
                      : {})}
                {...(modelHasCapability(row.model, 'interrupt')
                  ? { onStop: () => void handleStop() }
                  : {})}
              />
            </>
          )}
        </div>
      </MeetingLayout>
    </main>
  );
}
