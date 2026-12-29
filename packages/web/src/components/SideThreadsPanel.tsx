// SideThreadsPanel — the Threads panel (spec/14 § Side threads panel).
//
// Docks on the right of the chat, like the Tools panel / editor rail, and is
// resizable on the same drag-resizable-divider convention as both (spec/14 §
// Layout). One tab per side thread of the chat on screen, each a small chat
// of its own: transcript from the fork point on, its own composer, stop,
// permissions, and a "Send back to chat" button. Side threads can branch
// again from inside here — the new one opens as another tab.
//
// A side branch's content is PULL-based, not push-based (spec/04 §
// Parallel branches — "no surface renders a second track" until this panel):
// nothing broadcasts it live, so each tab polls `GET /api/chats/:id/history`
// for its own branch while that branch is `running`, and reads it on open and
// on every `chat.branches`. The branch's `running`/name/sentBack fields DO arrive live on
// `chat.branches` — that is what drives the tab's status dot without polling.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, GitFork, PanelRight } from 'lucide-react';
import { errorCopy, modelHasCapability, type ChatBranch } from '@patch/wire';
import { useUiStore } from '../stores/uiStore.js';
import {
  answerPermission,
  CardTexts,
  useAllShown,
  useChatStore,
  DRAFT_TAB_ID,
  type PendingPermission,
  type PermissionAnswer,
  type SideThreadDraft,
  sendToBranch,
  stopBranch,
  sendBackToChat,
  ownThreadEvents,
  threadError,
  useBranchSends,
  useDeliveryState,
  useDraftSend,
  useSendBackPending,
  type BranchSend,
} from '@patch/client';
import { DeliveryLine } from '../chat/timeline/DeliveryStatus.js';
import { TurnError } from '../chat/timeline/TurnError.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useSideThreadsStore, orderTabs } from '../stores/sideThreadsStore.js';
import { startSideThread, openSideThreadDraft } from '../lib/sideThreadActions.js';
import { api } from '../api/rest.js';
import { useQueryView } from '../lib/useQueryView.js';
import { LoadState } from './LoadState.js';
import { ColumnDivider } from './ColumnDivider.js';
import { CloseIcon } from './icons.js';
import { Markdown } from './Markdown.js';
import { RequestBody } from './RequestBody.js';
import { SensitiveCard } from './SensitiveCard.js';
import { isSubmitChord } from '../lib/submitChord.js';
import { usePinnedScroll } from '../lib/usePinnedScroll.js';

interface BranchHistoryEvent {
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  localId?: string;
}

const QUOTE_MAX = 90;
/** Not `text/plain`: a dragged tab must not drop as text into a composer. */
const STP_DRAG_TYPE = 'application/x-patch-side-thread-tab';

function tabKey(e: ReactKeyboardEvent, activate: () => void): void {
  if (e.target !== e.currentTarget) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    activate();
  }
}
// A selector returning `x ?? []` hands `useSyncExternalStore` a FRESH array
// identity every render even when nothing changed, which never settles and
// re-renders forever — share one empty array instead (chatStore.ts's
// `sideThreadPermissions` is only ever reassigned wholesale by `set()`, so a
// missing key is stably absent, not stably a new array).
const EMPTY_PERMISSIONS: PendingPermission[] = [];

function truncate(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** running / needs-you / idle — spec/14 § Side threads panel PANEL (tab status dot). */
function tabStatus(branch: ChatBranch, needsYou: boolean): 'running' | 'needs-you' | 'idle' {
  if (needsYou) return 'needs-you';
  if (branch.running) return 'running';
  return 'idle';
}

function ThreadPermission({
  permission,
  onAnswer,
}: {
  permission: PendingPermission;
  onAnswer: (answer: PermissionAnswer) => void;
}): JSX.Element {
  const { allShown, onText } = useAllShown();
  return (
    <div className="stp-permission" data-testid="stp-permission-card">
      {permission.sensitive ? (
        <SensitiveCard
          card={permission.sensitive}
          requestId={permission.requestId}
          onAnswer={onAnswer}
        />
      ) : (
        <>
          <CardTexts value={onText}>
            <RequestBody request={permission} />
          </CardTexts>
          <div className="stp-permission-actions">
            <button
              type="button"
              data-testid="stp-permission-deny"
              onClick={() => onAnswer('deny')}
            >
              Deny
            </button>
            <button
              type="button"
              className="stp-approve"
              data-testid="stp-permission-approve"
              disabled={!allShown}
              onClick={() => onAnswer('approve')}
            >
              Approve
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function StatusDot({ status }: { status: 'running' | 'needs-you' | 'idle' }): JSX.Element {
  return (
    <span className={`stp-dot stp-dot-${status}`} data-testid="stp-status-dot" aria-hidden="true" />
  );
}

/**
 * Opens the panel for a new side thread. Always mounted (AppShell), because the
 * docked panel unmounts with its chat tab and the floating one may not exist
 * yet — the trigger arms `pendingNewTab` and this is what consumes it.
 */
export function SideThreadsReconciler(): null {
  const chatId = useSideThreadsStore((s) => s.panelChatId);
  const pendingNewTab = useSideThreadsStore((s) => s.pendingNewTab);
  const openThread = useSideThreadsStore((s) => s.openThread);
  const branchGraph = useChatStore((s) => (chatId ? s.branchGraphs[chatId] : undefined));
  const poppedOut = useSideThreadsStore((s) => s.poppedOut);
  const closePanel = useSideThreadsStore((s) => s.closePanel);
  // The chat tab in focus, or null when the focused tab is not a chat.
  const focusedChatId = useLayoutStore((s) => {
    const ref = focusedRef(s);
    return ref?.kind === 'chat' ? ref.chatId : null;
  });
  // A docked panel belongs to its chat's tab: moving to another chat or a new
  // one closes it, rather than leaving a stale open flag that makes it pop
  // back when that tab is next focused. A popped-out panel stays on purpose.
  useEffect(() => {
    if (chatId === null || poppedOut) return;
    if (focusedChatId !== chatId) closePanel();
  }, [chatId, poppedOut, focusedChatId, closePanel]);
  // spec/14 § Side threads panel TRIGGER — the host mints the new branch's
  // id, so the trigger can only ARM an expectation (`pendingNewTab`); this
  // reconciler is what actually opens the panel once `chat.branches` reports
  // the real branch. `seenRef` guards against treating a chat's PRE-EXISTING
  // side threads as "new" the first time this mounts for it.
  const seenRef = useRef<Record<string, Set<string>>>({});
  useEffect(() => {
    if (!chatId || !branchGraph) return;
    const sideIds = branchGraph.branches.filter((b) => b.sideThread).map((b) => b.branchId);
    const seen = seenRef.current[chatId];
    const firstObservation = seen === undefined;
    seenRef.current[chatId] = new Set(sideIds);
    if (firstObservation || !pendingNewTab[chatId]) return;
    const newId = sideIds.find((id) => !seen.has(id));
    if (newId) openThread(chatId, newId);
  }, [chatId, branchGraph, pendingNewTab, openThread]);
  // Every `chat.branches` says a thread may have moved on: a turn started or settled, or the link came back.
  // Reading only while one is `running` would miss a turn's last words, and a quick turn altogether.
  const queryClient = useQueryClient();
  useEffect(
    () =>
      useChatStore.subscribe(({ branchGraphs: now }, { branchGraphs: before }) => {
        if (now === before) return;
        for (const id of Object.keys(now)) {
          if (now[id] !== before[id]) {
            void queryClient.invalidateQueries({ queryKey: ['side-thread-history', id] });
          }
        }
      }),
    [queryClient],
  );
  return null;
}

/**
 * The Threads panel. Docked (default) it lives INSIDE its chat's tab, so it
 * goes away with that tab and the chat's width never changes under another
 * chat. Floating (popped out) it is a window over the app that stays put
 * while the user moves between chats.
 */
export function SideThreadsPanel({
  hostChatId,
  floating = false,
}: {
  /** The chat whose tab this docked panel sits in. Unused when floating. */
  hostChatId?: string;
  floating?: boolean;
}): JSX.Element | null {
  const chatId = useSideThreadsStore((s) => s.panelChatId);
  const poppedOut = useSideThreadsStore((s) => s.poppedOut);
  const setPoppedOut = useSideThreadsStore((s) => s.setPoppedOut);
  const closePanel = useSideThreadsStore((s) => s.closePanel);
  const activeTabByChatId = useSideThreadsStore((s) => s.activeTabByChatId);
  const closedTabsByChatId = useSideThreadsStore((s) => s.closedTabsByChatId);
  const tabOrderByChatId = useSideThreadsStore((s) => s.tabOrderByChatId);
  const draftByChatId = useSideThreadsStore((s) => s.draftByChatId);
  const setActiveTab = useSideThreadsStore((s) => s.setActiveTab);
  const closeTab = useSideThreadsStore((s) => s.closeTab);
  const reorderTabs = useSideThreadsStore((s) => s.reorderTabs);
  const closeDraft = useSideThreadsStore((s) => s.closeDraft);

  const width = useUiStore((s) => s.threadsPanelWidth);
  const setWidth = useUiStore((s) => s.setThreadsPanelWidth);

  const branchGraph = useChatStore((s) => (chatId ? s.branchGraphs[chatId] : undefined));
  const sideThreadPermissions = useChatStore((s) => s.sideThreadPermissions);
  if (chatId === null) return null;
  if (floating ? !poppedOut : poppedOut || chatId !== hostChatId) return null;

  const draft = draftByChatId[chatId];
  const sideBranches = (branchGraph?.branches ?? []).filter((b) => b.sideThread);
  const closed = new Set(closedTabsByChatId[chatId] ?? []);
  const visibleIds = orderTabs(
    sideBranches.map((b) => b.branchId),
    tabOrderByChatId[chatId],
  ).filter((id) => !closed.has(id));

  if (visibleIds.length === 0 && !draft) return null;

  const tabIds = draft ? [...visibleIds, DRAFT_TAB_ID] : visibleIds;
  const requestedActive = activeTabByChatId[chatId];
  const activeTabId =
    requestedActive !== undefined && tabIds.includes(requestedActive)
      ? requestedActive
      : (tabIds[tabIds.length - 1] ?? null);
  const activeBranch = sideBranches.find((b) => b.branchId === activeTabId);

  return (
    <>
      {floating ? null : (
        <ColumnDivider
          side="right"
          width={width}
          onResize={setWidth}
          testId="side-threads-divider"
        />
      )}
      <section
        className={`side-threads-panel${floating ? ' side-threads-floating' : ''}`}
        data-testid="side-threads-panel"
        data-mode={floating ? 'floating' : 'docked'}
        style={{ width }}
      >
        <div
          className="pane-tab-bar stp-tabs"
          role="tablist"
          aria-label="Threads"
          data-testid="stp-tabs"
        >
          {tabIds.map((id) => {
            if (id === DRAFT_TAB_ID) {
              return (
                <div
                  key={DRAFT_TAB_ID}
                  role="tab"
                  tabIndex={0}
                  aria-selected={activeTabId === DRAFT_TAB_ID}
                  className={`pane-tab${activeTabId === DRAFT_TAB_ID ? ' active' : ''}`}
                  data-testid="stp-tab-draft"
                  onClick={() => setActiveTab(chatId, DRAFT_TAB_ID)}
                  onKeyDown={(e) => tabKey(e, () => setActiveTab(chatId, DRAFT_TAB_ID))}
                >
                  <span className="pane-tab-title">New thread</span>
                  <button
                    type="button"
                    tabIndex={-1}
                    className="icon-btn pane-tab-close"
                    aria-label="Close New thread tab"
                    title="Close tab"
                    data-testid="stp-tab-close-draft"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeDraft(chatId);
                    }}
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>
              );
            }
            const b = sideBranches.find((x) => x.branchId === id);
            if (!b) return null;
            const needsYou = (sideThreadPermissions[`${chatId}::${id}`]?.length ?? 0) > 0;
            return (
              <div
                key={id}
                role="tab"
                tabIndex={0}
                aria-selected={activeTabId === id}
                className={`pane-tab${activeTabId === id ? ' active' : ''}`}
                data-testid={`stp-tab-${id}`}
                title={b.name ?? b.label}
                draggable
                onClick={() => setActiveTab(chatId, id)}
                onKeyDown={(e) => tabKey(e, () => setActiveTab(chatId, id))}
                onDragStart={(e) => e.dataTransfer.setData(STP_DRAG_TYPE, id)}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes(STP_DRAG_TYPE)) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const draggedId = e.dataTransfer.getData(STP_DRAG_TYPE);
                  if (!draggedId || draggedId === id) return;
                  const order = tabIds.filter((x) => x !== DRAFT_TAB_ID);
                  const from = order.indexOf(draggedId);
                  const to = order.indexOf(id);
                  if (from === -1 || to === -1) return;
                  order.splice(to, 0, ...order.splice(from, 1));
                  reorderTabs(chatId, order);
                }}
              >
                <StatusDot status={tabStatus(b, needsYou)} />
                <span className="pane-tab-title">{b.name ?? b.label}</span>
                <button
                  type="button"
                  tabIndex={-1}
                  className="icon-btn pane-tab-close"
                  aria-label={`Close ${b.name ?? b.label} tab`}
                  title="Close tab"
                  data-testid={`stp-tab-close-${id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(chatId, id);
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            );
          })}
          <div className="pane-tab-bar-fill" />
          <button
            type="button"
            className="icon-btn stp-panel-close"
            aria-label={floating ? 'Dock Threads panel into chat' : 'Pop out Threads panel'}
            title={floating ? 'Dock into chat' : 'Pop out'}
            data-testid="stp-pop-toggle"
            onClick={() => setPoppedOut(!floating)}
          >
            {floating ? <PanelRight size={14} /> : <ExternalLink size={14} />}
          </button>
          <button
            type="button"
            className="icon-btn stp-panel-close"
            aria-label="Close Threads panel"
            title="Close"
            data-testid="stp-panel-close"
            onClick={closePanel}
          >
            <CloseIcon size={14} />
          </button>
        </div>
        {activeTabId === DRAFT_TAB_ID && draft ? (
          <DraftTab chatId={chatId} draft={draft} />
        ) : activeBranch ? (
          <SideThreadTab chatId={chatId} branch={activeBranch} />
        ) : null}
      </section>
    </>
  );
}

function DraftTab({ chatId, draft }: { chatId: string; draft: SideThreadDraft }): JSX.Element {
  const closeDraft = useSideThreadsStore((s) => s.closeDraft);
  const expecting = useSideThreadsStore((s) => s.pendingNewTab[chatId] ?? false);
  const [text, setText] = useState('');
  const asked = useDraftSend(chatId, draft, expecting);
  const send = (): void => {
    const trimmed = text.trim();
    if (trimmed === '' || asked) return;
    startSideThread(chatId, draft.seq, trimmed, draft.fromBranchId);
  };
  return (
    <div className="stp-body" data-testid="stp-draft">
      <div className="stp-from">
        Off <q>{truncate(draft.quotedMessage, QUOTE_MAX)}</q>
      </div>
      <div className="stp-stream stp-stream-empty" />
      <div className="stp-composer">
        <textarea
          data-testid="stp-draft-composer"
          autoFocus
          readOnly={asked !== null}
          value={asked?.message ?? text}
          placeholder="Ask a side question…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
            if (!isSubmitChord(e)) return;
            e.preventDefault();
            send();
          }}
        />
        {asked ? (
          <DeliveryLine chatId={asked.lane} localId={asked.localId} state={asked.state} />
        ) : null}
        <div className="stp-composer-row">
          <button type="button" className="stp-cancel" onClick={() => closeDraft(chatId)}>
            Cancel
          </button>
          <button
            type="button"
            className="stp-send"
            data-testid="stp-draft-send"
            disabled={asked !== null}
            onClick={send}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}

/** A message on its way to the thread, until the thread's own transcript has it. */
function UnsentMessage({ chatId, send }: { chatId: string; send: BranchSend }): JSX.Element {
  const state = useDeliveryState(chatId, send.localId, { lane: send.lane });
  return (
    <div className="msg msg-user" data-testid="stp-unsent">
      <div className="content md">
        <Markdown content={send.message} />
      </div>
      <DeliveryLine chatId={send.lane} localId={send.localId} state={state} />
    </div>
  );
}

function SideThreadTab({ chatId, branch }: { chatId: string; branch: ChatBranch }): JSX.Element {
  const branchId = branch.branchId;
  const queryClient = useQueryClient();
  const mainTimeline = useChatStore((s) => s.timelines[chatId]);
  const branchGraph = useChatStore((s) => s.branchGraphs[chatId]);
  const canInterrupt = useChatStore((s) => modelHasCapability(s.chats[chatId]?.model, 'interrupt'));
  const permissions = useChatStore(
    (s) => s.sideThreadPermissions[`${chatId}::${branchId}`] ?? EMPTY_PERMISSIONS,
  );
  const [text, setText] = useState('');

  const read = useQuery({
    queryKey: ['side-thread-history', chatId, branchId],
    queryFn: () => api.getChatHistory(chatId, { branchId }),
    refetchInterval: branch.running ? 2000 : false,
  });
  const { data } = read;
  const load = useQueryView(read, ['side-thread-history', chatId, branchId]);
  const events = ownThreadEvents(
    (data?.events ?? []) as unknown as BranchHistoryEvent[],
    branch.forkFromSeq,
  );
  const unsent = useBranchSends(chatId, branchId, events);
  const sendBack = useSendBackPending(chatId, branchId);

  const stream = usePinnedScroll([data, unsent.length, permissions.length]);
  // Another thread opens at its newest message, and what was just sent is always brought into view.
  const justSent = unsent.at(-1)?.localId;
  const toEnd = (): void => {
    if (stream.current) stream.current.scrollTop = stream.current.scrollHeight;
  };
  useLayoutEffect(toEnd, [branchId]);
  useLayoutEffect(() => {
    if (justSent !== undefined) toEnd();
  }, [justSent]);

  const quoted = (() => {
    if (branch.forkFromSeq === null) return null;
    if (branch.parentBranchId === branchGraph?.activeBranchId) {
      return (mainTimeline ?? []).find((e) => e.seq === branch.forkFromSeq)?.content ?? null;
    }
    const parentData = queryClient.getQueryData<{ events: BranchHistoryEvent[] }>([
      'side-thread-history',
      chatId,
      branch.parentBranchId,
    ]);
    return parentData?.events.find((e) => e.seq === branch.forkFromSeq)?.content ?? null;
  })();

  const send = (): void => {
    const trimmed = text.trim();
    if (trimmed === '') return;
    setText('');
    void sendToBranch(chatId, branchId, trimmed).then((kept) => {
      if (!kept) setText((now) => (now === '' ? trimmed : `${trimmed}\n${now}`));
    });
  };

  return (
    <div className="stp-body" data-testid={`stp-body-${branchId}`}>
      {quoted !== null ? (
        <div className="stp-from">
          Off <q>{truncate(quoted, QUOTE_MAX)}</q>
        </div>
      ) : null}
      <div className="stp-stream" ref={stream} data-testid={`stp-stream-${branchId}`}>
        <LoadState
          view={load.view}
          failed={errorCopy.title('loadListFailed')}
          onRetry={load.retry}
        />
        {events.map((e) => {
          const failed = threadError(e);
          if (failed) return <TurnError key={e.seq} chatId={chatId} entry={failed} />;
          return (
            <div key={e.seq} className={`msg msg-${e.role}`} data-testid="stp-msg">
              <div className="content md">
                <Markdown content={e.content} />
              </div>
              <button
                type="button"
                className="stp-branch-again"
                title="Open side thread"
                aria-label="Open side thread"
                data-testid={`stp-branch-again-${e.seq}`}
                onClick={() => openSideThreadDraft(chatId, e.seq, e.content, branchId)}
              >
                <GitFork size={13} aria-hidden="true" />
              </button>
            </div>
          );
        })}
        {unsent.map((s) => (
          <UnsentMessage key={s.localId} chatId={chatId} send={s} />
        ))}
        {permissions.map((p) => (
          <ThreadPermission
            key={p.requestId}
            permission={p}
            onAnswer={(answer) =>
              void answerPermission(
                { chatId, branchId, requestId: p.requestId, what: p.sensitive?.title },
                answer,
              )
            }
          />
        ))}
      </div>
      <div className="stp-tfoot">
        {branch.running && canInterrupt ? (
          <button
            type="button"
            className="stp-stop"
            data-testid="stp-stop"
            onClick={() => stopBranch(chatId, branchId)}
          >
            Stop
          </button>
        ) : null}
        <button
          type="button"
          className="stp-send-back"
          data-testid="stp-send-back"
          disabled={branch.sentBack === true || sendBack !== null}
          onClick={() => sendBackToChat(chatId, branchId)}
        >
          {branch.sentBack ? 'Sent back' : 'Send back to chat'}
        </button>
        {sendBack ? (
          <DeliveryLine chatId={sendBack.lane} localId={sendBack.localId} state={sendBack.state} />
        ) : null}
      </div>
      <div className="stp-composer">
        <textarea
          data-testid={`stp-composer-${branchId}`}
          value={text}
          placeholder="Message"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
            if (!isSubmitChord(e)) return;
            e.preventDefault();
            send();
          }}
        />
        <div className="stp-composer-row">
          <button
            type="button"
            className="stp-send"
            data-testid={`stp-send-${branchId}`}
            onClick={send}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
