// ChatRoute — main panel for /chats/:chatId.
//
// Renders header + event stream + composer. Real diff viewer + file browser
// land in group 19 (the Monaco editor right-rail).
import { isDictatedSend, markDictatedSend } from '../lib/dictatedSends.js';
import { useViewPositionStore } from '../stores/viewPositionStore.js';
import type { JSX } from 'react';
import { useCallback, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import { useMarkChatNotificationsRead } from '../stores/notificationsStore.js';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { RemoteCallBanner } from '../components/RemoteCallBanner.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { railMarkers, nextFarState, isFar, type FarState } from '../lib/scrollRail.js';
import { branchPointsOf } from '../lib/branchPoints.js';
import {
  SPECIAL_THREAD_IDS,
  modelHasCapability,
  modelSupportsEffort,
  type AttachmentRef,
  errorCopy,
} from '@patch/wire';
import { harnessForModel, isReservedSpecialThread, CONTINUE_TEXT } from '@patch/wire';
import { draftLinkedChat, linkedChatError } from '../lib/linkedChat.js';
import { backRecord, sendToCall } from '@patch/wire';
import { SnoozeDivider } from '../components/SnoozeDivider.js';
import { ContinuationDivider } from '../components/ContinuationDivider.js';
import { ModelSwitchRule } from '../components/ModelSwitchRule.js';
import { isHostAway, type WireEvent } from '@patch/wire';
import { isLocalIdSettled, useChatStore, type TurnEndMark } from '../stores/chatStore.js';
import { loadTranscript, dropTranscript, setBranch, trimCache } from '../lib/transcriptCache.js';
import { ChatHeader } from '../components/ChatHeader.js';
import { useGroupDrawsHeaderFor } from '../lib/groupHeaderContext.js';
import { RateLimitCard } from '../components/RateLimitCard.js';
import { ChatFind } from '../components/ChatFind.js';
import { ArchivedBanner } from '../components/ArchivedBanner.js';
import { SnoozedBanner } from '../components/SnoozedBanner.js';
import { resnoozeTarget } from '../lib/resnoozeAfterAnswer.js';
import { applySnooze } from '../lib/snoozeApply.js';
import { HiddenBanner } from '../components/HiddenBanner.js';
import { ParentChatBar } from '../components/ParentChatBar.js';
import { FinishedGoalBanner, GoalBanner } from '../components/GoalBanner.js';
import { TaskBar } from '../components/TaskBar.js';
import { ReminderBanner } from '../components/ReminderBanner.js';
import { ManagerBar } from '../components/ManagerBar.js';
import { WakeBar } from '../components/WakeBar.js';
import { JobTickBar } from '../components/JobTickBar.js';
import { api } from '../api/rest.js';
import { parseGoalCommand } from '../lib/goalCommand.js';
import { parseJobCommand, matchJob } from '../lib/jobCommand.js';
import { parseReminderCommand } from '../lib/reminderCommand.js';
import { parseLoopCommand, resolveStartAt } from '../lib/loopCommand.js';
import { parseClearCommand } from '../lib/clearCommand.js';
import { parseModelCommand, matchModel } from '../lib/modelCommand.js';
import { parseEffortCommand } from '../lib/effortCommand.js';
import { getModelCatalog } from '../lib/models.js';
import { Composer, type ComposerHandle } from '../components/Composer.js';
import { HookBlockCard } from '../components/HookBlockCard.js';
import type { HookRunResult } from '@patch/wire/hooks';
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
import { useToolsStore } from '../stores/toolsStore.js';
import { deliveryTracker } from '../lib/deliveryTracker.js';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker.js';
import { addToTodoList } from '../lib/addToTodo.js';
import { cancelHeld, releaseHeld, sendMessage, type OutgoingFile } from '../lib/sendQueue.js';
import type { PatchWs } from '../api/ws.js';
import { MeetingLayout } from '../components/MeetingPanel.js';
import { isMeetingShown, useMeetingStore } from '../stores/meetingStore.js';
import { BackgroundTaskBar } from '../components/BackgroundTaskBar.js';
import { StrayProcessBar } from '../components/StrayProcessBar.js';
import { BrowserHandoffPanel } from '../components/BrowserHandoffPanel.js';
import { SignInCard } from '../components/SignInCard.js';
import { ArtifactBar } from '../components/ArtifactBar.js';
import type { ChatEventEntry } from '../stores/chatStore.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { queueRefusedCopy, stopOffered, turnEndLine, turnEndOffersContinue } from '@patch/wire';
import { attemptPaging, liveAttemptSelection, type AttemptSelection } from '../lib/turnAttempts.js';
import { isQuestionRowCoveredByCard } from '../lib/askUserQuestion.js';
import { NeedsYouBar } from '../components/NeedsYouBar.js';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useReadAloud } from '../lib/readAloud.js';
import { isRunning } from '../stores/types.js';
import { mcpAppCards } from '../chat/timeline/MessageAttachments.js';
import { SentToCard } from '../chat/timeline/NoticeLines.js';
import { TimelineEntry, answerSeqsOf, hostOfflineRun } from '../chat/timeline/TimelineEntry.js';
import { LoadEarlier, WakeHoldBubble } from '../chat/timeline/TurnStatus.js';
import {
  INTERRUPTION_LINE,
  ProviderContextPanel,
  TurnStopMarker,
} from '../chat/timeline/messageParts.js';
import {
  EMPTY_HANDOFFS,
  EMPTY_TIMELINE,
  PendingApprovalCountContext,
  isSweepablePermission,
} from '../chat/timeline/timelineShared.js';
import { ToolCall } from '../chat/timeline/tools/ToolCall.js';
import { ToolGroup } from '../chat/timeline/tools/ToolGroup.js';
import { BlobChatIdContext } from '../chat/timeline/tools/blobs.js';
import { isGroupableToolEntry } from '../chat/timeline/tools/toolKinds.js';
import { toolOwnsRow } from '../chat/timeline/tools/toolRenderers.js';
import { pairedResult, resultIndexFor } from '../chat/timeline/tools/toolResult.js';
import { TrackNav, buildTrackNav, placeTrackNav } from '../chat/timeline/trackNav.js';
import { AgentRunningBar } from '../components/AgentRunningBar.js';
import { DelegateStrip } from '../components/DelegateStrip.js';

/** What the Manager is, said where a newcomer first meets it: its empty chat. */
const MANAGER_EMPTY_LINE = 'Ask about any of your chats, or have it message them for you.';

// Per-chat scroll memory (spec/14 § Main chat panel — open on the latest
// message, or restore the user's last position if they had scrolled up in that
// chat). Module-level so a chat's position survives navigating away and back
// within a session. We store the last offset AND whether it was pinned to the
// bottom, so reopening either re-pins (the common case) or restores the read
// position.
//
// `offset` is a raw pixel fallback for when no message straddles the saved
// position (an empty/near-empty transcript); whenever one does, `anchor`
// pins to THAT message instead of a bare pixel count. A raw offset is only
// ever right if the content above it lays out identically both times, which
// async markdown/code-block measurement, image loads and late-arriving
// messages routinely break — restoring 3000px into a transcript whose above-
// the-fold content just got taller lands short of where the user actually
// was (Todoist: "switching chat puts you in a different position when you
// come back"). Anchoring to a message and re-applying it through the
// content's own settle window (below) keeps that message in place instead.
const chatScrollMemory = new Map<
  string,
  { offset: number; atBottom: boolean; anchor: ScrollAnchor | null }
>();

// Jump-to (`?seq=N`, opened from a sidebar search result): how long an open
// waits for the named message to appear before giving up and leaving the chat
// at its normal position; how long after landing the jump keeps re-centring
// through the transcript's own late layout; and how long the ring stays.
const JUMP_WAIT_MS = 5000;
const JUMP_SETTLE_MS = 1000;
// The scroll rail stays this long after the reader stops scrolling.
const RAIL_IDLE_MS = 4000;
const JUMP_HIGHLIGHT_MS = 2000;

// How long a restored (non-bottom) open keeps re-pinning to its anchor
// message as the transcript's own late layout (async markdown measurement,
// image loads, a permission card resolving) shifts height above it. Same
// order of magnitude as JUMP_SETTLE_MS — the cause is identical, just for an
// implicit restore rather than an explicit `?seq=` jump.
const RESTORE_SETTLE_MS = 1500;

// How long a restore waits for its anchor message to render at all — returning
// to a chat whose transcript is still being fetched has nothing to anchor to on
// the first layout pass, and must not spend the memory on that pass.
const RESTORE_WAIT_MS = 5000;

/** A message seq plus the pixel offset already scrolled past its top. */
interface ScrollAnchor {
  seq: number;
  delta: number;
}

/** A pending or just-applied jump to one message of one chat. */
interface JumpTarget {
  chatId: string;
  seq: number;
  found: boolean;
  /** Until when layout changes re-centre the target (set once found). */
  settleUntil: number;
  /** When a target that never appeared is dropped. */
  expireAt: number;
}

// How far a finger must travel DOWN the screen before the drag counts as
// scrolling the transcript up. Small enough to feel instant, large enough that
// the jitter of a finger landing on a tap target isn't a scroll.
const TOUCH_SCROLL_UP_SLOP = 2;

// spec/14 § Main chat panel — opening a chat paints only its newest entries; the
// rest are mounted as the reader scrolls toward them. Mounting a whole long
// transcript at once is what made a chat open slow and fill in from the top.
const TAIL_ENTRIES = 60;
/** Waits before re-asking for the transcript of an opened chat that is still empty. */
const EMPTY_RETRY_DELAYS_MS = [3000, 9000, 27000];
const TAIL_CHUNK = 60;
// Scrolled within this many px of the top of what is mounted → mount an older chunk.
const TAIL_NEAR_TOP_PX = 800;

export function ChatRoute({
  ws,
  chatId: chatIdProp,
  focused = true,
  initialSeq = null,
  onSeqConsumed,
}: {
  ws: PatchWs | null;
  /**
   * Panes and tabs (spec/14 § Panes and tabs): an explicit chatId, bypassing
   * the `:chatId` route param. More than one `ChatRoute` can be mounted at
   * once (one per open tab across panes), so only ONE render site — the
   * `/chats/:chatId` route itself — omits this and reads the URL.
   */
  chatId?: string;
  /**
   * Whether this is the focused pane's active tab. With several `ChatRoute`s
   * mounted at once, only the focused one may claim `chatStore.activeChatId`
   * — a singular, app-wide "the chat you're looking at right now" concept (spec/14 § Panes and tabs).
   * Defaults to true so every pre-existing render site (still one `ChatRoute`
   * at a time) is unaffected.
   */
  focused?: boolean;
  /** Panes and tabs: a `?seq=` jump carried on the tab instead of the URL. */
  initialSeq?: number | null;
  onSeqConsumed?: () => void;
}): JSX.Element {
  const { chatId: paramChatId = '' } = useParams<{ chatId: string }>();
  const navigate = useNavigate();
  const chatId = chatIdProp ?? paramChatId;
  // `?seq=N` — a sidebar search result asking for this chat opened AT that
  // message rather than at its latest (see the jump-to effects below). In
  // pane/tab mode (`chatIdProp` set) the jump rides on the tab instead — the
  // URL belongs to the focused pane alone, not every open tab.
  const [searchParams, setSearchParams] = useSearchParams();
  const seqParam =
    chatIdProp === undefined
      ? searchParams.get('seq')
      : initialSeq === null
        ? null
        : String(initialSeq);
  useMarkChatNotificationsRead(chatId);
  const row = useChatStore((s) => s.chats[chatId]);
  const setActiveChat = useChatStore((s) => s.setActiveChat);
  const setGoal = useChatStore((s) => s.setGoal);
  const setReminder = useChatStore((s) => s.setReminder);
  const clearTimeline = useChatStore((s) => s.clearTimeline);
  // spec/04 § Branching — the chat's track graph (undefined until the host
  // publishes one; a single-root graph shows no switcher).
  const branchGraph = useChatStore((s) => s.branchGraphs[chatId]);
  const resolvePermission = useChatStore((s) => s.resolvePermission);
  const timeline = useChatStore((s) => s.timelines[chatId] ?? EMPTY_TIMELINE);
  const turnEnds = useChatStore((s) => s.turnEnds[chatId]);
  // spec/14 § Main chat panel — Hand-off rows: each hand-off's state, by its own message's seq.
  const voiceHandoffs = useChatStore((s) => s.voiceHandoffs[chatId] ?? EMPTY_HANDOFFS);
  // The chat's agent's answers, drawn inside their hand-off's row rather than again below.
  const handoffAnswerSeqs = useMemo(() => answerSeqsOf(voiceHandoffs), [voiceHandoffs]);
  const pushError = useUiStore((s) => s.pushError);
  // Read everything: speak each assistant reply that settles while this chat is
  // open. A reply counts as new only if it is past the seq we saw on arrival AND
  // the host stamped it within the last minute, so a replay never reads history.
  const readAll = useReadAloud((s) => s.readAll);
  // While a call is live on this chat, everything spoken comes through the
  // call's own voice; the browser's voice stays quiet (spec/07).
  const callLive = useVoiceStore(
    (s) =>
      s.call?.chatId === chatId || Object.values(s.remoteCalls).some((c) => c.chatId === chatId),
  );
  const readBaseline = useRef<number | null>(null);
  useEffect(() => {
    readBaseline.current = null;
  }, [chatId]);
  useEffect(() => {
    let latest = -1;
    let fresh: ChatEventEntry | undefined;
    for (const e of timeline) {
      if (e.kind !== 'message' || e.role !== 'assistant' || e.streaming) continue;
      if (e.seq > latest) latest = e.seq;
      if (
        readBaseline.current !== null &&
        e.seq > readBaseline.current &&
        e.messageAt !== undefined &&
        Date.now() - e.messageAt < 60_000
      ) {
        fresh = e;
      }
    }
    const prev = readBaseline.current;
    if (timeline.length > 0) readBaseline.current = Math.max(prev ?? -1, latest);
    if (!readAll || !fresh || callLive) return;
    try {
      useReadAloud.getState().speak(`${chatId}:${fresh.seq}`, fresh.content ?? '');
    } catch (err) {
      console.error('Read aloud failed', err);
      pushError(errorCopy.failed('read aloud'), {
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }, [timeline, readAll, callLive, chatId, pushError]);
  // A message waiting on an away host reads "Waiting"; otherwise "Sending…". The
  // server's status for this chat says which (spec/05 § Chat status), never presence.
  const hostOnline = !useChatStore((st) => isHostAway(st.chats[chatId]?.chatStatus));

  // spec/06 § Disabled — a turned-off Speakers thread loses its composer: there
  // is nothing to type into a thread whose ingress has been told to stop.
  // The Manager's flag is "Auto manager off" (ManagerBar): its chat stays usable.
  const disabledThread: boolean = (row?.disabled ?? false) && chatId !== SPECIAL_THREAD_IDS.manager;
  const composerBlocked: boolean = disabledThread;

  // Only the FOCUSED pane's tab may claim `activeChatId` — with panes and
  // tabs (spec/14 § Panes and tabs) several `ChatRoute`s can be mounted at
  // once, but it is a singular "the chat you're looking at right now" concept
  // (sidebar highlight, notification suppression, voice focus-follow, …).
  useEffect(() => {
    if (!focused) return;
    setActiveChat(chatId);
    // The chat stays mounted (and "active") across a mere backgrounding —
    // phone locked, switched app, occluded desktop window — so `chatStore`
    // stops pinning its read watermark while hidden (see the `activeTabVisible`
    // guard there), which means a turn that finished off-screen correctly
    // shows the green `done` dot rather than skipping straight to `read`. That
    // dot has to clear once the user is actually back looking at this already-
    // open chat, which nothing else re-triggers: re-run the same mark-read
    // `setActiveChat` does at mount whenever the tab becomes visible again.
    const onVisibility = (): void => {
      if (!document.hidden) setActiveChat(chatId);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      setActiveChat(null);
    };
  }, [chatId, focused, setActiveChat]);

  // spec/04 § Snooze → Back: opening a chat that came back from a snooze is the
  // first interaction with its set, and clears the Back state for all of it. The
  // host does the clearing and broadcasts it; this only says the chat was opened.
  const backSetId = row ? (backRecord(row.snoozeRecords)?.setId ?? null) : null;
  useEffect(() => {
    if (!focused || backSetId === null) return;
    api.clearSnoozeBack(chatId).catch((err: unknown) => {
      pushError(errorCopy.failed('clear snooze'), { detail: (err as Error).message });
    });
  }, [chatId, focused, backSetId, pushError]);

  // spec/14 § Batch mode — ending: opening a chat anywhere counts, so this
  // reports it unconditionally; the server no-ops unless `chatId` is a member
  // of the running batch. Best-effort: a dropped call just leaves the chat
  // waiting to be opened again, which is not worth an error toast.
  useEffect(() => {
    if (!focused) return;
    void api.markBatchOpened(chatId).catch(() => undefined);
  }, [chatId, focused]);

  // Load this chat's transcript on open. The connect-time replay loop only
  // covers chats known when the socket opened; a chat that first appears
  // afterward — spawned on another surface (e.g. the phone) and learned about
  // via the always-on state-level fanout — has an empty transcript until it is
  // replayed on open, which also subscribes this surface to its live detail
  // events (spec/12 § Replay vs history cursors, spec/14 § Main chat panel).
  //
  // The device's own copy is painted FIRST (spec/12 § Cold start): a chat you
  // have opened before is on screen immediately, even offline, and the ask
  // that follows is only for what is newer than the last seq it holds —
  // `requestHistory` derives its cursor from the timeline, so feeding the
  // cache in is all it takes. Nothing is re-downloaded just because the app
  // restarted.
  useEffect(() => {
    if (!ws) return;
    let cancelled = false;
    void (async () => {
      // A chat holding only error rows has no transcript: a failed turn's
      // error reaches every surface, so it can land before the chat is opened.
      if (!(useChatStore.getState().timelines[chatId] ?? []).some((e) => e.kind !== 'error')) {
        const cached = await loadTranscript(chatId);
        if (cancelled) return;
        if (cached && cached.events.length > 0) {
          cachedBranch.current = cached.branchId;
          useChatStore.getState().applyEvents(cached.events as WireEvent[]);
          // Answers to cached questions carry no seq, so they are not among
          // the events: re-apply them or the cards come back open and blank.
          for (const r of cached.resolutions) {
            for (const step of r.steps) {
              useChatStore
                .getState()
                .resolvePermission(chatId, r.requestId, step.decision, step.answers, {
                  fromCache: true,
                });
            }
          }
        }
      }
      if (!cancelled) ws.requestHistory(chatId);
    })();
    void trimCache();
    return () => {
      cancelled = true;
    };
  }, [chatId, ws]);

  // A replay can be lost without anyone being told — the host was restarting
  // when it went out — and the same-cursor guard in `requestHistory` would then
  // swallow every later ask, leaving "No messages yet" on a chat that has
  // history. While an opened chat is still empty, ask again with backoff.
  // Forced, because the cursor is exactly what the lost request carried.
  const timelineEmpty = useChatStore((s) => (s.timelines[chatId]?.length ?? 0) === 0);
  const replaying = useChatStore((s) => s.replaying[chatId] === true);
  useEffect(() => {
    if (!ws || !timelineEmpty) return;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (): void => {
      if (attempt >= EMPTY_RETRY_DELAYS_MS.length) return;
      timer = setTimeout(() => {
        console.warn(
          `[patch] chat ${chatId} still empty after open — asking for its transcript again`,
        );
        ws.requestHistory(chatId, { force: true });
        attempt += 1;
        schedule();
      }, EMPTY_RETRY_DELAYS_MS[attempt]);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [chatId, ws, timelineEmpty]);

  // The server's record says which track the chat is actually on, and this is
  // the moment it says so. A fork, an edit or a branch switch makes everything
  // painted from the cache the WRONG track — so it is thrown away whole and
  // refetched, never merged into something that looks plausible. Loud,
  // because a cache disagreeing with its host is worth knowing about.
  const cachedBranch = useRef<string | null>(null);
  // The branch an edit made on this screen moved the chat onto — its timeline is
  // already right, so the stale-cache refetch below must not run for it.
  const editedToBranchRef = useRef<string | null>(null);
  const activeBranchId = useChatStore((s) => s.branchGraphs[chatId]?.activeBranchId ?? null);
  useEffect(() => {
    if (!ws || activeBranchId === null) return;
    const stale = cachedBranch.current;
    if (stale !== null && stale !== activeBranchId) {
      console.warn(
        `[patch] cached transcript for ${chatId} is branch ${stale}, host says ${activeBranchId} — refetching`,
      );
      cachedBranch.current = null;
      void dropTranscript(chatId);
      // An edit made on THIS screen has already trimmed the old track off the
      // timeline and is streaming the new one in beneath the shared prefix.
      // Wiping and replaying it here let the live echo and reply land first and
      // the prefix replay after them — the edited message drawn above the turns
      // that precede it. The cache is still dropped (it holds the old track).
      if (editedToBranchRef.current === activeBranchId) {
        editedToBranchRef.current = null;
        cachedBranch.current = activeBranchId;
        void setBranch(chatId, activeBranchId);
        return;
      }
      useChatStore.getState().clearTimeline(chatId);
      ws.requestHistory(chatId, { force: true });
      return;
    }
    cachedBranch.current = activeBranchId;
    void setBranch(chatId, activeBranchId);
  }, [chatId, ws, activeBranchId]);

  // spec/14 ## Main chat panel — the stream is a transcript: opening a chat
  // lands you on the LATEST message (bottom), and a new message/reply scrolls
  // into view. Without this the .chat-stream stays pinned at scrollTop 0 (the
  // oldest message) on load, and freshly-sent turns land off-screen below.
  const streamRef = useRef<HTMLElement>(null);
  // Mirrors `followRef` for the floating down arrow (spec/14 § Main chat panel).
  const [showScrollDown, setShowScrollDown] = useState(false);
  // A call is on in this chat, from this surface or another (spec/14 § Main
  // chat panel — Scroll position): its live turns are the point of the view.
  const callOn = useVoiceStore(
    (s) =>
      s.call?.chatId === chatId || Object.values(s.remoteCalls).some((c) => c.chatId === chatId),
  );
  // The up arrow above it: jump straight to the first message of a long chat.
  const [showScrollUp, setShowScrollUp] = useState(false);
  const railPoints = useMemo(() => railMarkers(timeline), [timeline]);
  const showScrollUpRef = useRef(false);
  showScrollUpRef.current = showScrollUp;
  // The scroll rail (up arrow + dated dots) is for someone heading a long way
  // up: it opens after a sustained upward burst, not whenever the chat is long,
  // and goes away again once the reader stops scrolling.
  const farRef = useRef<FarState>({ up: 0, lastAt: 0 });
  const railHideRef = useRef<number | null>(null);
  const railHoverRef = useRef(false);
  const armRailHide = (): void => {
    if (railHideRef.current !== null) window.clearTimeout(railHideRef.current);
    railHideRef.current = window.setTimeout(() => {
      railHideRef.current = null;
      if (railHoverRef.current) armRailHide();
      else setShowScrollUp(false);
    }, RAIL_IDLE_MS);
  };
  function noteFarScroll(el: HTMLElement, delta: number): void {
    farRef.current = nextFarState(farRef.current, delta, Date.now());
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 50;
    if (atBottom) {
      setShowScrollUp(false);
      return;
    }
    if (timelineRef.current.length > TAIL_ENTRIES && isFar(farRef.current, el.clientHeight)) {
      setShowScrollUp(true);
    }
    if (showScrollUpRef.current || isFar(farRef.current, el.clientHeight)) armRailHide();
  }
  function railJump(seq: number | undefined, first: boolean): void {
    if (seq === undefined) return;
    followRef.current = false;
    setShowScrollDown(true);
    restoreAnchorRef.current = null;
    jumpRef.current = {
      chatId,
      seq: first ? (timelineRef.current[0]?.seq ?? seq) : seq,
      found: false,
      settleUntil: 0,
      expireAt: Date.now() + JUMP_WAIT_MS,
    };
    tryJump();
    armRailHide();
  }
  useEffect(
    () => () => {
      if (railHideRef.current !== null) window.clearTimeout(railHideRef.current);
    },
    [],
  );
  const contentRef = useRef<HTMLDivElement>(null);
  // Index of the oldest mounted entry. `null` = the newest TAIL_ENTRIES, tracking
  // the tail as it grows. Keyed to the chat so a chat switch starts at the tail.
  const [windowState, setWindowState] = useState<{ chatId: string; from: number } | null>(null);
  const windowFrom =
    windowState !== null && windowState.chatId === chatId ? windowState.from : null;
  const windowStart = Math.min(
    windowFrom ?? Math.max(0, timeline.length - TAIL_ENTRIES),
    timeline.length,
  );
  const windowStartRef = useRef(windowStart);
  windowStartRef.current = windowStart;
  // Scroll position taken just before older entries mount, so the reader stays on
  // the same message once they are above it.
  const expandHoldRef = useRef<{ height: number; top: number } | null>(null);
  // Where the window began at the last layout, to tell the tail sliding forward from an open.
  const slidFromRef = useRef(windowStart);
  function expandTo(index: number, holdPosition: boolean): void {
    const el = streamRef.current;
    if (holdPosition && el) expandHoldRef.current = { height: el.scrollHeight, top: el.scrollTop };
    setWindowState({ chatId, from: Math.max(0, index) });
  }
  // A message that is not mounted (a jump target, a remembered anchor) is mounted on demand.
  function ensureSeqMounted(seq: number): void {
    const idx = timelineRef.current.findIndex((e) => e.seq === seq);
    if (idx >= 0 && idx < windowStartRef.current) expandTo(idx - 5, false);
  }
  useLayoutEffect(() => {
    const el = streamRef.current;
    if (!el) return;
    const hold = expandHoldRef.current;
    if (hold !== null) {
      expandHoldRef.current = null;
      setSelfScrollTop(el, hold.top + (el.scrollHeight - hold.height));
      return;
    }
    // The window slides with the tail: a new entry mounts below as the oldest
    // unmounts above, and the browser keeps the view still by moving scrollTop
    // up by the height removed. The scroll handler would read that as the user
    // scrolling up (it only discounts the NET shrink), so while following, land
    // on the bottom now — before the scroll event — and it arrives as our own.
    const slid = windowStart > slidFromRef.current;
    slidFromRef.current = windowStart;
    if (slid && followRef.current) scrollToBottom();
    // Still shorter than two screens with older entries unmounted: no scroll to trigger more.
    if (windowStart > 0 && el.scrollHeight > 0 && el.scrollHeight < el.clientHeight * 2) {
      expandTo(windowStart - TAIL_CHUNK, true);
    }
  }, [windowStart, timeline.length]);
  // spec/14 § Composer — dropping a file anywhere over the chat panel (header,
  // banners, transcript) attaches it, same as dropping onto the composer
  // strip itself. `composerRef` is how the whole-panel zone below reaches the
  // composer's own attachment state, which it doesn't otherwise have access to.
  const composerRef = useRef<ComposerHandle>(null);
  const meeting = useMeetingStore((s) => s.byChat[chatId]);
  const meetingFolded = useMeetingStore((s) => s.folded[chatId] === true);
  const meetingShown = isMeetingShown(meeting, meetingFolded);
  const chatDrop = useWholeChatDrop(composerRef);
  const groupDrawsHeader = useGroupDrawsHeaderFor(chatId);
  // Follow mode: while true we keep the latest message pinned in view. A fresh
  // open starts in follow mode; the user scrolling UP to read history turns it
  // off; scrolling back to the bottom turns it on again. Programmatic scrolls
  // we issue must NOT be mistaken for the user scrolling away.
  const followRef = useRef(true);
  // Remembers the exact scrollTop value WE last set programmatically, so the
  // scroll handler can recognise the browser's own echo of it and ignore that
  // event (Todoist: "when sending a message, does not reliably scroll all the
  // way to the bottom, still have to scroll down a bit further"). This used
  // to be a boolean cleared on a fixed one-frame timer, on the assumption
  // that the echo always arrives before that timer fires — which isn't
  // guaranteed (main thread busy right after a send), so a late echo got
  // misread as the user scrolling away and permanently disengaged follow.
  // Comparing against the value we actually set instead of racing a timer
  // holds regardless of how late the echo is dispatched: we never animate
  // scrollTop, so any value that doesn't match it is a genuine user scroll.
  const selfScrollTopRef = useRef<number | null>(null);
  // The last scroll geometry we know about, from ANY source — our own
  // programmatic pins as well as the browser's scroll events. A position test
  // ("are we within 50px of the bottom?") cannot answer "is the user scrolling
  // up" while the transcript is streaming, because the content grows under
  // them: a small wheel up still measures as at-bottom, follow stays on, and
  // the next pin yanks them back down. A MOVEMENT test can — we only ever
  // scroll DOWN (to the bottom), so any drop in scrollTop beyond what a
  // shrinking scroll range accounts for is the user going up.
  const lastScrollRef = useRef({ top: 0, maxTop: 0 });
  // Where the current touch drag started, so a finger dragged DOWN the screen
  // (which scrolls the transcript UP) reads as scroll-up intent.
  const touchStartYRef = useRef<number | null>(null);
  // The initial restore/scroll-to-end runs once per open, on the first content
  // measurement — the timeline hydrates a frame or two after mount.
  const restoredRef = useRef(false);
  // Every optimistic-echo localId this open has ever seen. A send is an echo
  // APPEARING, so the effect below re-pins on a localId that is not in here,
  // which is once per send (spec/14 § Main chat panel).
  //
  // The whole set, not just the newest: echoes lose their localId one at a
  // time as the host's persisted copies reconcile (chatStore § chat.message),
  // so with two sends in flight the newer one reconciling first makes the OLDER
  // one the newest still-pending echo again. Against a single remembered
  // localId that reads as a fresh send and yanks the stream for a turn sent
  // minutes ago; against a set of everything seen, it is correctly nothing.
  //
  // `null` means "not seeded for this open yet": an echo already in the
  // transcript when the chat opens was sent before this open, so the first run
  // records it WITHOUT scrolling — the open's own restore-or-pin owns where
  // that lands.
  const seenLocalIdsRef = useRef<Set<string> | null>(null);
  // Whether a send has re-pinned since this chat was opened.
  const repinnedForSendRef = useRef(false);
  // Reply pin (see the effect below): how many user / assistant messages the
  // transcript held last time (null until seeded for this open), and whether
  // the user has scrolled UP since their latest message.
  const turnCountsRef = useRef<{ user: number; assistant: number } | null>(null);
  const scrolledUpSinceUserMsgRef = useRef(false);
  // The message a `?seq=` open is heading for. Held in a ref, not read from the
  // URL, because the param is cleared as soon as it is taken — so a later
  // re-render (or reopening the chat) never jumps again.
  const jumpRef = useRef<JumpTarget | null>(null);
  // A restore-to-remembered-position that landed on an anchor message: kept
  // here so the ResizeObserver can keep re-pinning to that message (not a bare
  // pixel offset) for RESTORE_SETTLE_MS after open, the same way `jumpRef`
  // keeps a `?seq=` jump re-centred through the transcript's late layout.
  // `null` once settled, cleared, or overtaken by a genuine user scroll.
  const restoreAnchorRef = useRef<{
    chatId: string;
    anchor: ScrollAnchor;
    /** The anchor message has rendered and been put back in place. */
    found: boolean;
    settleUntil: number;
    /** When an anchor message that never rendered is given up on. */
    expireAt: number;
  } | null>(null);

  function setSelfScrollTop(el: HTMLElement, value: number): void {
    el.scrollTop = value;
    // Read back the (possibly clamped) applied value, not `value` itself.
    selfScrollTopRef.current = el.scrollTop;
    // Our own pin is the new "last known position": without this, a user wheel
    // that lands before the browser has dispatched the pin's own scroll event
    // would be measured against a position two pins old and read as downward.
    lastScrollRef.current = { top: el.scrollTop, maxTop: el.scrollHeight - el.clientHeight };
  }

  // The user has asked to go UP. Stop following immediately and unconditionally
  // (spec/14 § Main chat panel): a re-pin scheduled for this same frame must not
  // land, and no position test gets a say, because during streaming the content
  // grows under the user and a small scroll up still measures as "at bottom".
  // Only when there is somewhere above to go — a wheel against a stream already
  // at its top scrolls nothing, so it is not a scroll at all.
  function cancelFollow(): void {
    const el = streamRef.current;
    if (!el || el.scrollTop <= 0) return;
    followRef.current = false;
    scrolledUpSinceUserMsgRef.current = true;
  }

  // Wheel/trackpad up.
  function onStreamWheel(e: React.WheelEvent<HTMLElement>): void {
    if (e.deltaY < 0) cancelFollow();
  }

  // A touch drag: the finger moving DOWN the screen scrolls the transcript UP.
  function onStreamTouchStart(e: React.TouchEvent<HTMLElement>): void {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  }

  function onStreamTouchMove(e: React.TouchEvent<HTMLElement>): void {
    const startY = touchStartYRef.current;
    const y = e.touches[0]?.clientY;
    if (startY === null || y === undefined) return;
    if (y > startY + TOUCH_SCROLL_UP_SLOP) cancelFollow();
  }

  function onStreamTouchEnd(): void {
    touchStartYRef.current = null;
  }

  // The keys that scroll a scrollport up. Shift+Space is Space's reverse.
  function onStreamKeyDown(e: React.KeyboardEvent<HTMLElement>): void {
    const k = e.key;
    if (k === 'ArrowUp' || k === 'PageUp' || k === 'Home' || (k === ' ' && e.shiftKey)) {
      cancelFollow();
    }
  }

  function scrollToBottom(): void {
    const el = streamRef.current;
    if (!el) return;
    setSelfScrollTop(el, el.scrollHeight);
  }

  // The message currently straddling the stream's top edge, and how far
  // scrolled past its top — the anchor a remembered position is really
  // about, rather than the pixel count that happened to land there. `null`
  // when nothing renders yet (an empty transcript, or the stream itself not
  // mounted), in which case the caller falls back to the raw offset.
  function captureScrollAnchor(el: HTMLElement): ScrollAnchor | null {
    const box = el.getBoundingClientRect();
    const msgs = el.querySelectorAll<HTMLElement>('[data-testid="msg"][data-seq]');
    for (const m of msgs) {
      const r = m.getBoundingClientRect();
      if (r.bottom <= box.top) continue;
      const seq = Number(m.dataset.seq);
      if (!Number.isFinite(seq)) return null;
      return { seq, delta: box.top - r.top };
    }
    return null;
  }

  // Put `anchor`'s message back at the same offset past its top that it was
  // at when the anchor was captured. Returns false if the message hasn't
  // rendered (yet) — the caller keeps the raw-offset restore, or (during the
  // settle window) simply tries again on the next layout pass.
  function applyScrollAnchor(el: HTMLElement, anchor: ScrollAnchor): boolean {
    const target = el.querySelector<HTMLElement>(
      `[data-testid="msg"][data-seq="${String(anchor.seq)}"]`,
    );
    if (target === null) {
      ensureSeqMounted(anchor.seq);
      return false;
    }
    const box = el.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    const top = el.scrollTop + (t.top - box.top) + anchor.delta;
    setSelfScrollTop(el, Math.max(0, top));
    return true;
  }

  // Centre the jump target in the stream if it is on screen yet. Returns true
  // when it positioned something. The first landing turns follow mode off (the
  // user asked to read HERE, not at the latest message) and rings the message
  // briefly. Positioned through `setSelfScrollTop`, so the scroll handler reads
  // it as ours rather than as the user scrolling away.
  function tryJump(): boolean {
    const jump = jumpRef.current;
    const el = streamRef.current;
    if (jump === null || jump.chatId !== chatId || el === null) return false;
    if (!jump.found && Date.now() > jump.expireAt) {
      jumpRef.current = null;
      return false;
    }
    const target = el.querySelector<HTMLElement>(
      `[data-testid="msg"][data-seq="${String(jump.seq)}"]`,
    );
    if (target === null) {
      ensureSeqMounted(jump.seq);
      return false;
    }
    const box = el.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    const offset = el.scrollTop + (t.top - box.top);
    // A message taller than the stream can't be centred; show its start.
    const top =
      t.height > el.clientHeight ? offset - 16 : offset - (el.clientHeight - t.height) / 2;
    followRef.current = false;
    scrolledUpSinceUserMsgRef.current = true;
    setSelfScrollTop(el, Math.max(0, top));
    if (!jump.found) {
      jump.found = true;
      jump.settleUntil = Date.now() + JUMP_SETTLE_MS;
      target.classList.add('msg-jump-target');
      window.setTimeout(() => target.classList.remove('msg-jump-target'), JUMP_HIGHLIGHT_MS);
    }
    return true;
  }

  // Initial position for an open: restore the remembered position if the user
  // had scrolled up in this chat, otherwise pin to the latest message. The
  // remembered position restores by ANCHOR (the message that was at the top
  // edge, held in place) when one was captured; that also arms the settle
  // window the ResizeObserver re-applies it through, below. Only a chat with
  // no anchor (nothing had rendered under the saved position yet) falls back
  // to the bare pixel offset, which has no settle correction.
  function applyInitialScroll(): void {
    const el = streamRef.current;
    if (!el) return;
    const saved = chatScrollMemory.get(chatId);
    if (saved && !saved.atBottom) {
      if (saved.anchor) {
        const found = applyScrollAnchor(el, saved.anchor);
        // Not rendered yet: hold the raw offset for now and keep the restore
        // pending so the ResizeObserver lands it once the message appears.
        if (!found) setSelfScrollTop(el, saved.offset);
        restoreAnchorRef.current = {
          chatId,
          anchor: saved.anchor,
          found,
          settleUntil: Date.now() + RESTORE_SETTLE_MS,
          expireAt: Date.now() + RESTORE_WAIT_MS,
        };
      } else {
        setSelfScrollTop(el, saved.offset);
      }
    } else {
      scrollToBottom();
    }
  }

  // A chatId change is a fresh open: seed follow mode from the remembered
  // position (re-pin unless the user had scrolled up) and re-arm the restore.
  // The authoritative positioning happens on the first ResizeObserver fire once
  // the content has laid out; this best-effort pass covers an already-cached
  // timeline and avoids a flash at the top.
  useEffect(() => {
    const saved = chatScrollMemory.get(chatId);
    followRef.current = saved ? saved.atBottom : true;
    restoredRef.current = false;
    restoreAnchorRef.current = null;
    // Declared BEFORE the send-re-pin effect on purpose: within the commit that
    // changes chatId this runs first, so that effect re-seeds against the chat
    // now on screen rather than carrying the last one's echoes over.
    seenLocalIdsRef.current = null;
    repinnedForSendRef.current = false;
    turnCountsRef.current = null;
    // Reopened away from the bottom: the user's earlier scroll-up still stands.
    scrolledUpSinceUserMsgRef.current = saved ? !saved.atBottom : false;
    lastScrollRef.current = { top: 0, maxTop: 0 };
    touchStartYRef.current = null;
    applyInitialScroll();
  }, [chatId]);

  // Take a `?seq=` jump. Declared AFTER the open effect above so, in the commit
  // that opens a chat at a message, the open's own restore-or-pin runs first
  // and this then overrides it. The param is removed straight away (a replace,
  // so Back doesn't return to it); the target lives on in `jumpRef`. A target
  // that is not on screen yet is retried as the timeline hydrates (below) and on
  // every layout change (the ResizeObserver); until it appears the chat sits at
  // its normal position, and if it never does it simply stays there.
  useEffect(() => {
    if (seqParam === null) {
      if (jumpRef.current !== null && jumpRef.current.chatId !== chatId) jumpRef.current = null;
      return;
    }
    if (chatIdProp === undefined) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('seq');
          return next;
        },
        { replace: true },
      );
    } else {
      onSeqConsumed?.();
    }
    const seq = Number(seqParam);
    if (!Number.isInteger(seq) || seq < 0) {
      jumpRef.current = null;
      return;
    }
    jumpRef.current = {
      chatId,
      seq,
      found: false,
      settleUntil: 0,
      expireAt: Date.now() + JUMP_WAIT_MS,
    };
    tryJump();
  }, [chatId, seqParam, chatIdProp, setSearchParams, onSeqConsumed]);

  // The timeline hydrates over several frames after an open; retry a jump
  // whose message has not rendered yet each time it grows.
  useEffect(() => {
    const jump = jumpRef.current;
    if (jump === null || jump.found) return;
    tryJump();
  }, [timeline]);

  // While in follow mode, keep the latest message in view after every timeline
  // change (new turn, streaming token, tool block). rAF so the DOM has settled
  // its height for this paint before we measure scrollHeight.
  useEffect(() => {
    if (!followRef.current) return;
    requestAnimationFrame(() => {
      if (followRef.current) scrollToBottom();
    });
  }, [timeline]);

  // A call starting in this chat re-pins to the bottom, like a send: the spoken
  // turns arrive below the fold otherwise. From then on follow mode carries them
  // (the ResizeObserver, so a turn growing in place counts as well as a new one)
  // until the user scrolls up.
  useEffect(() => {
    if (!callOn) return;
    followRef.current = true;
    jumpRef.current = null;
    restoreAnchorRef.current = null;
    setShowScrollDown(false);
    requestAnimationFrame(() => scrollToBottom());
  }, [callOn]);

  // Sending a message re-pins to the bottom (spec/14 § Main chat panel): even if
  // the user had scrolled up to read history, their new turn — and the reply
  // that follows — must be in view. The freshly-sent turn is the optimistic user
  // message (it carries a `localId`), so a NEW localId anywhere in the timeline
  // is a send: re-engage follow and scroll.
  //
  // "Anywhere", not "at the end". The echo is the last entry at the instant it
  // is appended, but only then: anything the turn emits next — a
  // permission-mode marker, a permission card, the first tool call, an error —
  // lands after it, and a test that only ever reads `timeline[length - 1]`
  // silently stops re-pinning the moment a send and one of those share a
  // commit. Identity is the localId, not the position. Matches mobile's
  // `app/chats/[chatId].tsx`.
  useEffect(() => {
    const seen = seenLocalIdsRef.current;
    const pending = new Set<string>();
    let newest: string | undefined;
    for (const e of timeline) {
      if (e.kind === 'message' && e.role === 'user' && e.localId !== undefined) {
        pending.add(e.localId);
        newest = e.localId;
      }
    }
    // Union, never a replacement: a localId that has reconciled away must not
    // be able to look new if an older pending echo puts it back in play.
    seenLocalIdsRef.current = seen === null ? pending : new Set([...seen, ...pending]);
    if (seen === null) return;
    if (newest === undefined || seen.has(newest)) return;
    // Dictation mode sends by itself while the user may be reading: leave the
    // scroll where it is (follow mode, if on, still carries the new turn).
    if (isDictatedSend(newest)) return;
    repinnedForSendRef.current = true;
    followRef.current = true;
    // A send outranks a still-landing `?seq=` jump and a still-settling
    // restore, and both of those RETURN EARLY from the ResizeObserver before
    // it reaches the follow-mode pin. Leaving them armed meant the one pin
    // below was the only one a send ever got: fine for a text message, which
    // changes no heights afterwards, but a message carrying a SCREENSHOT grows
    // the transcript again when the image decodes, and the next observer fire
    // re-applied the anchor (or did nothing) instead of re-pinning — the chat
    // came to rest short of the bottom. Clearing them here is the same thing
    // `onStreamScroll` does when the USER takes over: a send is the user
    // saying where they want to be, more recently than either of these.
    jumpRef.current = null;
    restoreAnchorRef.current = null;
    requestAnimationFrame(() => scrollToBottom());
  }, [timeline]);

  // A reply landing after the user's own latest message pins to the bottom
  // unless the user has scrolled up since sending. The send re-pin above only
  // sees optimistic echoes, so a message sent from the phone or by voice (which
  // arrives as a persisted user message, no localId) never re-armed follow, and
  // a follow flag dropped by any stray scroll left the reply below the fold
  // with only the scroll-to-bottom arrow. Counts, not seqs: an echo
  // reconciling into its persisted copy changes the seq but not the count.
  useEffect(() => {
    let user = 0;
    let assistant = 0;
    for (const e of timeline) {
      if (e.kind !== 'message') continue;
      if (e.role === 'user') user++;
      else if (e.role === 'assistant') assistant++;
    }
    const prev = turnCountsRef.current;
    turnCountsRef.current = { user, assistant };
    if (prev === null) return;
    if (user > prev.user) scrolledUpSinceUserMsgRef.current = false;
    if (assistant <= prev.assistant || user === 0) return;
    if (scrolledUpSinceUserMsgRef.current) return;
    followRef.current = true;
    setShowScrollDown(false);
    requestAnimationFrame(() => scrollToBottom());
  }, [timeline]);

  // The timeline hydrates and streams in over several frames AFTER the first
  // render — markdown/diff/tool blocks measure and grow the scrollHeight long
  // after the effects above ran, which would otherwise strand us mid-history.
  // A ResizeObserver on the content re-pins through every post-mount height
  // change for as long as we're in follow mode; it self-disengages the moment
  // the user scrolls up (followRef flips false).
  //
  // Also observes the STREAM (the scrollport itself, not just its content):
  // opening the mobile keyboard shrinks `.chat-stream`'s own height (the
  // viewport meta's `interactive-widget=resizes-content` — index.html — makes
  // the browser resize the layout instead of panning the page over it), which
  // is a resize of the container, not the content, so it would otherwise never
  // reach this callback. Reusing the exact same callback means the outcome
  // matches what follow mode already dictates: still following → the newest
  // message re-pins into the now-shorter view (same as mobile's
  // `keyboardDidShow` re-pin in `app/chats/[chatId].tsx`); reading history →
  // `followRef.current` is false, scrollTop is untouched, and whatever was on
  // screen stays exactly where it was.
  useEffect(() => {
    const content = contentRef.current;
    const stream = streamRef.current;
    if (!content || !stream) return;
    const ro = new ResizeObserver(() => {
      // A jump target outranks both the restore-or-pin and follow: while it is
      // still landing (or settling through late layout), re-centre on it. Not
      // found yet → fall through to the normal position until it appears.
      const jump = jumpRef.current;
      if (
        jump !== null &&
        jump.chatId === chatId &&
        (!jump.found || Date.now() < jump.settleUntil) &&
        tryJump()
      ) {
        restoredRef.current = true;
        return;
      }
      /* v8 ignore next 7 -- unreachable under jsdom: the test-suite's ResizeObserver shim (src/__tests__/setup.ts) has no-op observe()/disconnect() and never actually invokes this callback (jsdom has no layout engine to trigger a real resize). The equivalent restore-or-pin behavior IS exercised directly via `applyInitialScroll`/`scrollToBottom` in the mount-time and follow-mode effects above; only the ResizeObserver wiring itself is unverifiable here. */
      // First measurement after an open: do the authoritative restore-or-pin.
      // A send that has already happened this open outranks the remembered
      // position — the user has said where they want to be more recently than
      // the memory has — so pin to the bottom instead of undoing it.
      if (!restoredRef.current) {
        restoredRef.current = true;
        if (repinnedForSendRef.current) scrollToBottom();
        else applyInitialScroll();
        return;
      }
      // A restore that landed on an anchor message keeps re-pinning to it
      // for RESTORE_SETTLE_MS: the same late layout that needs `follow` mode
      // re-pinned to the bottom on every fire (above) also moves an anchored
      // message that isn't at the bottom, and nothing else corrects it — see
      // the block comment above `chatScrollMemory`.
      /* v8 ignore start -- unreachable under jsdom, same as the ignore above: this only runs on a LATER ResizeObserver fire, which the test-suite's no-op shim never produces. The anchor math itself IS exercised directly via `applyInitialScroll` → `applyScrollAnchor` in ChatRoute.test.tsx's "restores by anchoring…" case; only this re-firing wiring is unverifiable here. */
      const restore = restoreAnchorRef.current;
      if (restore !== null && restore.chatId === chatId) {
        const el = streamRef.current;
        if (!restore.found && Date.now() < restore.expireAt) {
          if (el && applyScrollAnchor(el, restore.anchor)) {
            restore.found = true;
            restore.settleUntil = Date.now() + RESTORE_SETTLE_MS;
          }
          return;
        }
        if (restore.found && Date.now() < restore.settleUntil) {
          if (el) applyScrollAnchor(el, restore.anchor);
          return;
        }
        restoreAnchorRef.current = null;
      }
      /* v8 ignore stop */
      if (followRef.current) scrollToBottom();
    });
    ro.observe(content);
    ro.observe(stream);
    return () => ro.disconnect();
  }, [chatId]);

  function onStreamScroll(e: React.UIEvent<HTMLElement>): void {
    const el = e.currentTarget;
    const maxTop = el.scrollHeight - el.clientHeight;
    const prev = lastScrollRef.current;
    lastScrollRef.current = { top: el.scrollTop, maxTop };
    if (el.scrollTop < TAIL_NEAR_TOP_PX && windowStartRef.current > 0) {
      expandTo(windowStartRef.current - TAIL_CHUNK, true);
    }
    // Ignore the scroll event our own scrollToBottom()/restore just produced
    // — only a genuine USER scroll should toggle follow mode. Otherwise the
    // progressive height growth during load would flip follow off mid-pin.
    // Value-based, not timing-based: see `selfScrollTopRef`'s comment.
    if (
      selfScrollTopRef.current !== null &&
      Math.abs(el.scrollTop - selfScrollTopRef.current) < 2
    ) {
      selfScrollTopRef.current = null;
      return;
    }
    selfScrollTopRef.current = null;
    // The user has taken over: a jump still landing or settling must not pull
    // them back, and neither must a still-settling restore (above).
    jumpRef.current = null;
    restoreAnchorRef.current = null;
    noteFarScroll(el, el.scrollTop - prev.top);
    // A shrinking scroll range (a tool block collapsing, a placeholder being
    // replaced) drops scrollTop by exactly the amount the range lost, with no
    // input from anyone — subtract it before reading the rest as intent.
    const shrank = Math.max(0, prev.maxTop - maxTop);
    const movedUp = el.scrollTop < prev.top - shrank - 1;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 50;
    // Moving up wins over the position test: mid-stream the bottom is moving
    // away from the user faster than they are scrolling, so "still within 50px
    // of the bottom" is true for the first few wheel notches of a deliberate
    // scroll up — and re-engaging follow there is exactly the yank.
    // Already following and not moving up: stay following, whatever the
    // position says. A pin of ours can be overtaken by late layout (an
    // attachment image decoding) before its scroll event is dispatched, so
    // the event reports a position short of the grown bottom. Reading that
    // as "scrolled away" dropped follow and stranded the chat short of it.
    if (movedUp) scrolledUpSinceUserMsgRef.current = true;
    followRef.current = movedUp ? false : followRef.current || atBottom;
    setShowScrollDown(!followRef.current);
    // Remember this chat's position so reopening restores it (spec/14 § Main
    // chat panel) — anchored to whichever message is at the top edge rather
    // than the bare pixel offset, so it survives that message's own content
    // laying out differently between now and the reopen.
    const anchor = followRef.current ? null : captureScrollAnchor(el);
    chatScrollMemory.set(chatId, { offset: el.scrollTop, atBottom: followRef.current, anchor });
    // Handover (spec/05): the same position, for the other surfaces to open at.
    useViewPositionStore.getState().setScroll(chatId, anchor?.seq ?? null);
  }

  // spec/14 ## Main chat panel — "Transcript render cost is O(changed), not
  // O(transcript)". <TimelineEntry> is memoised on its entry object, which the
  // store replaces only for the entry an event actually touches. That
  // memoisation is only worth anything if the callbacks we hand each entry keep
  // their identity across renders — a fresh closure per render would make every
  // memo comparison fail and put us straight back to re-rendering the whole
  // transcript on every streaming token. Hence useCallback on all four, and a
  // ref (not the `timeline` value) for the approve-all sweep, whose whole point
  // is to read the LATEST timeline at click time.
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  // `answers` is only ever supplied for an `AskUserQuestion` card: the user's
  // selections have to reach the tool's `answers` argument, and the wire
  // protocol carries them on the existing `approve_with_edits` channel rather
  // than a new field, so a host running behind the web surface still
  // decodes the frame (spec/03 § Answering with content).
  const handlePermission = useCallback(
    (
      requestId: string,
      approve: boolean,
      answers?: Record<string, string>,
      sessionAllow?: boolean,
      reason?: string,
    ): void => {
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      try {
        // Routed through `permissionDeliveryTracker`, not a bare `ws.send`: a
        // response sent down a socket that LOOKS open but is actually dead
        // (the zombie-link window ws.ts's heartbeat exists to close) used to
        // be silently lost — the card still resolved optimistically below,
        // but the host never heard about it and its own expiry timer denied
        // the request anyway (Todoist: "questions are timing out after I
        // answer them"). The tracker redelivers until it observes the
        // host's echo.
        permissionDeliveryTracker.send(
          answers
            ? {
                type: 'chat.permission_response',
                chatId,
                requestId,
                approve: true,
                decision: 'approve_with_edits',
                editedNewString: JSON.stringify(answers),
              }
            : sessionAllow
              ? {
                  type: 'chat.permission_response',
                  chatId,
                  requestId,
                  approve: true,
                  // Host turns this into a session-scoped SDK allow rule for the
                  // tool (sdkBackend `buildCanUseTool`), same as mobile's option 2.
                  decision: 'approve_with_session_allow',
                }
              : {
                  type: 'chat.permission_response',
                  chatId,
                  requestId,
                  approve,
                  // A deny may carry the user's own words; the host tells the agent.
                  ...(!approve && reason ? { decision: 'deny' as const, reason } : {}),
                },
          (event) => ws.send(event),
        );
        // Optimistically clear the pause locally so the badge + waiting-pill
        // drop immediately; the host's follow-up `chat.state` settles activity.
        // `answers` (only ever set for an `AskUserQuestion`) rides along so the
        // resolved card can still show what was picked after a remount — see
        // `permissionAnswers` on `ChatEventEntry`.
        resolvePermission(chatId, requestId, approve ? 'approve' : 'deny', answers);
        // G2-d3/d4: a single permission_request is presented by BOTH the inline
        // card here AND the right-rail DiffPanel (Deny/Approve). Resolving from
        // either must tear down the other so there is never a stale, still-
        // actionable Approve/Deny for an already-decided request — clicking such
        // a stale control would also throw the Monaco "TextModel got disposed"
        // error (d4). Clear the right-rail pending diff for this chat.
        useUiStore.getState().clearPendingDiffForChat(chatId, requestId);
      } catch (err) {
        pushError(errorCopy.failed('permission'), { detail: (err as Error).message });
      }
    },
    [ws, chatId, pushError, resolvePermission],
  );

  // `2` / "Approve all outstanding": approve EVERY currently-unresolved
  // permission request
  // in this chat, and nothing beyond them — it is a one-off sweep of what is
  // outstanding right now, not a mode that keeps approving what arrives next.
  // The wire protocol has no server-side "approve all" decision (only approve /
  // deny / approve_with_edits), so this is faithfully a client-side sweep of
  // the cards on screen. A question card is skipped: an `AskUserQuestion` has no answer a
  // blanket approval could honestly give, and approving it is precisely the
  // empty-answer bug (spec/14 § Main chat panel — Question prompts).
  const handleApproveAllPending = useCallback((): void => {
    timelineRef.current
      .filter(isSweepablePermission)
      .forEach((e) => handlePermission(e.requestId as string, true));
  }, [handlePermission]);

  // Todoist: "what does approve all actually do in patch, need to be
  // clearer" → the control only earns its place when there is genuinely more
  // than one request to sweep; on the ordinary single-approval card it just
  // duplicates Approve, and reading it as a mode ("approve everything from now
  // on") is the confusion. One pending request shows Approve / Deny only.
  const pendingApprovalCount = useMemo(
    () => timeline.reduce((n, e) => (isSweepablePermission(e) ? n + 1 : n), 0),
    [timeline],
  );

  const handleQuestionAnswer = useCallback(
    (requestId: string, answers: Record<string, string>): void => {
      handlePermission(requestId, true, answers);
    },
    [handlePermission],
  );

  // Answer, then snooze the chat again for as long as the snooze that woke it
  // (lib/resnoozeAfterAnswer). The target is read now, at send time.
  const handleQuestionAnswerAndSnooze = useCallback(
    (requestId: string, answers: Record<string, string>): void => {
      const current = useChatStore.getState().chats[chatId];
      const until = resnoozeTarget(current, Date.now());
      if (!current || until === null) {
        useUiStore
          .getState()
          .pushError(errorCopy.failed('snooze'), { detail: 'no snooze to repeat' });
        return;
      }
      handlePermission(requestId, true, answers);
      applySnooze({
        targets: [current],
        until,
        name: current.name ?? 'Chat',
        isProject: false,
        navigate,
      });
    },
    [chatId, handlePermission, navigate],
  );

  const handleQuestionCancel = useCallback(
    (requestId: string): void => {
      handlePermission(requestId, false);
    },
    [handlePermission],
  );

  const handleQuestionActivity = useCallback((): void => {
    ws?.send({ type: 'chat.question_activity', chatId });
  }, [ws, chatId]);

  const handleUnqueue = useCallback(
    (localId: string): void => {
      // spec/04 ## Message queueing: cancel a still-pending queued turn. The
      // message leaves the list when the server's `chat.dequeued` says it has,
      // or stays with an error if it refuses (`chat.queue_refused`).
      if (ws) {
        try {
          ws.send({ type: 'chat.unqueue_request', chatId, localId });
        } catch (err) {
          pushError(errorCopy.failed('unqueue'), { detail: (err as Error).message });
        }
      }
    },
    [ws, chatId, pushError],
  );

  // The queued message whose ↑ is hovered or focused: it and every one above it
  // are what Send now would send, the rest would stay (spec/14 § Running-turn controls).
  const [promoteHover, setPromoteHover] = useState<string | null>(null);

  const handlePromote = useCallback(
    (localId: string): void => {
      // spec/04 ## Message queueing § Promote: interrupt the running turn so
      // this message and every queued message above it go in now. Messages
      // below it stay queued, in order; nothing is reordered.
      if (ws) {
        try {
          ws.send({ type: 'chat.promote_request', chatId, localId });
        } catch (err) {
          pushError(errorCopy.failed('promote'), { detail: (err as Error).message });
        }
      }
    },
    [ws, chatId, pushError],
  );

  // spec/04 ## Message queueing § Edit — the queued message whose editor is
  // open, and what is typed in it. Held HERE rather than in the row: a queued
  // row is keyed on its localId and a row that starts running is re-keyed, so
  // row state would vanish at exactly the moment it is needed (the edit that
  // lost the race has to go into the composer).
  // spec/14 § Attempt pager — which attempt each re-sent turn's pager is parked
  // on, by the turn's own seq. Absent means the one that settled (the last).
  const [attemptSelRaw, setAttemptSel] = useState<ReadonlyMap<number, AttemptSelection>>(new Map());
  const handleAttemptAt = useCallback((seq: number, idx: number, lastSeq: number) => {
    setAttemptSel((m) => new Map(m).set(seq, { idx, lastSeq }));
  }, []);
  const [queuedEdit, setQueuedEdit] = useState<{ localId: string; text: string } | null>(null);
  // Text handed to the mounted composer (a queued edit that lost the race).
  const [composerInsert, setComposerInsert] = useState<{ text: string; nonce: number } | null>(
    null,
  );
  // spec/20-hooks.md § On the user's message — `checking` drives the
  // composer's "Checking…" state; `hookBlock` is the pending send a `block`
  // (or a failed/timed-out hook) held, shown as a card above the composer
  // until the user picks Use suggestion / Edit / Send anyway.
  const [hookChecking, setHookChecking] = useState(false);
  const [hookBlock, setHookBlock] = useState<{
    message: string;
    files: OutgoingFile[];
    results: HookRunResult[];
    afterTurn: boolean;
    interrupt: boolean;
  } | null>(null);
  const [composerReplace, setComposerReplace] = useState<{ text: string; nonce: number } | null>(
    null,
  );
  // spec/04 § Branching — the user turn being edited in the main composer
  // (everything from it down is greyed). `savedDraft` is what was typed in the
  // composer before, put back when the edit ends.
  const [turnEdit, setTurnEdit] = useState<{ seq: number; savedDraft: string } | null>(null);
  useEffect(() => {
    setTurnEdit(null);
    setQueuedEdit(null);
    setComposerInsert(null);
    setHookChecking(false);
    setHookBlock(null);
  }, [chatId]);

  const handleQueuedDraft = useCallback((localId: string, text: string | null): void => {
    setQueuedEdit(text === null ? null : { localId, text });
  }, []);

  // The message left the queue while its editor was open: it went in (or was
  // removed) with its OLD text. Close the editor, say so, and keep the edit.
  useEffect(() => {
    if (!queuedEdit) return;
    const still = timeline.find((e) => e.kind === 'message' && e.localId === queuedEdit.localId);
    if (still?.queued) return;
    pushError(
      still || isLocalIdSettled(chatId, queuedEdit.localId)
        ? errorCopy.title('messageSent')
        : errorCopy.title('messageGone'),
      { detail: 'Your edit is in the composer' },
    );
    setComposerInsert({ text: queuedEdit.text, nonce: Date.now() });
    setQueuedEdit(null);
  }, [timeline, queuedEdit, pushError, chatId]);

  // The text of each edit sent and not yet confirmed, so a refusal can put it
  // back in the composer (spec/04 § Message queueing § Edit).
  const sentEdits = useRef(new Map<string, string>());
  const queueRefusal = useChatStore((s) => s.queueRefusal);
  const seenRefusal = useRef(queueRefusal?.nonce ?? 0);
  useEffect(() => {
    if (!queueRefusal || queueRefusal.nonce === seenRefusal.current) return;
    seenRefusal.current = queueRefusal.nonce;
    if (queueRefusal.chatId !== chatId) return;
    const refused = queueRefusedCopy(queueRefusal.action, queueRefusal.reason);
    pushError(refused.title, { detail: refused.detail });
    if (queueRefusal.action === 'edit') {
      const text = sentEdits.current.get(queueRefusal.localId);
      if (text !== undefined) setComposerInsert({ text, nonce: Date.now() });
    }
    sentEdits.current.delete(queueRefusal.localId);
  }, [queueRefusal, chatId, pushError]);

  const handleEditQueued = useCallback(
    (entry: ChatEventEntry, text: string): void => {
      const localId = entry.localId!;
      setQueuedEdit(null);
      // An edit to nothing on a message with nothing attached is a remove.
      if (text.length === 0 && !(entry.attachments && entry.attachments.length > 0)) {
        handleUnqueue(localId);
        return;
      }
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      try {
        sentEdits.current.set(localId, text);
        ws.send({ type: 'chat.edit_queued_request', chatId, localId, message: text });
      } catch (err) {
        pushError(errorCopy.failed('edit'), { detail: (err as Error).message });
      }
    },
    [ws, chatId, pushError, handleUnqueue],
  );

  const handleRetryDelivery = useCallback(
    (localId: string): void => {
      deliveryTracker.retry(chatId, localId);
    },
    [chatId],
  );

  // spec/14 § Running-turn controls — a `turnStopped` message was already seen
  // by the agent before the user stopped it, so "Continue" sends a fresh nudge
  // turn rather than re-submitting this message's text (which the agent already
  // has in context and would just see twice).
  const handleContinueTurn = useCallback((): void => {
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return;
    }
    sendMessage(chatId, CONTINUE_TEXT, [], { send: (e) => ws.send(e) });
  }, [ws, chatId, pushError]);

  // spec/12 § Continue — Continue on an interrupted chat is its own request, not
  // a typed message: the host decides how the turn carries on.
  const handleContinueInterrupted = useCallback((): void => {
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return;
    }
    ws.send({ type: 'chat.continue_request', chatId });
  }, [ws, chatId, pushError]);

  // spec/04 § Branching — one stable TrackNav per fork point, rebuilt only when
  // the graph itself changes so the transcript's memoisation survives.
  const baseTrackNav = useMemo(
    () =>
      branchGraph
        ? buildTrackNav(branchGraph.branches, branchGraph.activeBranchId)
        : new Map<number, TrackNav>(),
    [branchGraph],
  );
  const trackNav = useMemo(
    () =>
      branchGraph
        ? placeTrackNav(baseTrackNav, branchGraph.branches, branchGraph.activeBranchId, timeline)
        : baseTrackNav,
    [baseTrackNav, branchGraph, timeline],
  );
  // spec/04 § Forking — edit and side thread are offered only where the fork
  // would succeed (the entry, or an earlier one, carries a provider id).
  const branchPoints = useMemo(() => branchPointsOf(timeline, row?.model), [timeline, row?.model]);

  const handleFork = useCallback(
    async (seq: number, message: string, files: OutgoingFile[] = []): Promise<boolean> => {
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return false;
      }
      if (message.length === 0 && files.length === 0) {
        pushError(errorCopy.title('textNeeded'), { detail: 'Add text or an attachment' });
        return false;
      }
      // The replacement turn's files go up first (the fork carries refs, as a
      // normal send does); a failed upload leaves the edit open untouched.
      const refs: AttachmentRef[] = [];
      try {
        for (const a of files) {
          // An attachment already uploaded to the draft carries its ref; only a
          // file that has not gone up yet is uploaded here.
          const ref =
            a.ref ??
            (a.refPromise
              ? await a.refPromise
              : a.file
                ? (await api.uploadAttachment(chatId, a.file)).ref
                : undefined);
          if (!ref) throw new Error(`${a.name} has nothing to upload`);
          refs.push({ id: ref.id, name: ref.name, mimeType: ref.mimeType, kind: ref.kind });
        }
      } catch (err) {
        pushError(errorCopy.failed('upload'), { detail: (err as Error).message });
        return false;
      }
      // Everything from the edited turn down belongs to the track we're
      // leaving. The prefix ABOVE it is shared with the new track, so keep it
      // and let the fork's turn stream in beneath — no replay round-trip, and
      // never a moment showing a conversation that no longer exists.
      const disabledTools = useToolsStore.getState().disabledFor(chatId);
      try {
        ws.send({
          type: 'chat.fork_request',
          chatId,
          seq,
          message,
          localId: `fork-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          ...(refs.length > 0 ? { attachments: refs } : {}),
          ...(disabledTools.length > 0 ? { disabledTools } : {}),
        });
      } catch (err) {
        pushError(errorCopy.failed('edit'), { detail: (err as Error).message });
        return false;
      }
      // Only once the host acknowledges the fork (it announces the new active
      // track via `chat.branches`) — a refused fork must leave the turns alone.
      const before = useChatStore.getState().branchGraphs[chatId]?.activeBranchId;
      // The old track is what is on screen NOW. The socket coalesces events, so
      // the new track's echo and reply can land in the very commit that carries
      // the acknowledgement — filtering by seq then would take them with it.
      const leaving = new Set(
        (useChatStore.getState().timelines[chatId] ?? []).filter((e) => e.seq >= seq),
      );
      const unsubscribe = useChatStore.subscribe((s) => {
        const now = s.branchGraphs[chatId]?.activeBranchId;
        if (now === before) return;
        unsubscribe();
        clearTimeout(timer);
        editedToBranchRef.current = now ?? null;
        useChatStore.setState((st) => ({
          timelines: {
            ...st.timelines,
            [chatId]: (st.timelines[chatId] ?? []).filter((e) => !leaving.has(e)),
          },
        }));
      });
      const timer = setTimeout(() => {
        unsubscribe();
        pushError(errorCopy.failed('edit'), { detail: 'the host did not confirm the new track' });
      }, 15000);
      return true;
    },
    [ws, chatId, pushError],
  );

  // A `turnFailed` message was already delivered and run — its `localId` is
  // permanently used up (the host dedups a repeat), so retrying it is a
  // brand new turn with the same text, not a re-send of the old localId
  // (unlike `handleRetryDelivery`, which re-sends one that never took effect).
  const handleRetryTurn = useCallback(
    (clicked: ChatEventEntry): void => {
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      // Retrying an assistant reply re-runs the user turn it answered.
      let entry = clicked;
      if (clicked.role === 'assistant') {
        const tl = useChatStore.getState().timelines[chatId] ?? [];
        const at = tl.findIndex((e) => e === clicked || e.seq === clicked.seq);
        const prior = tl
          .slice(0, at < 0 ? 0 : at)
          .reverse()
          .find(
            (e) =>
              e.kind === 'message' &&
              e.role === 'user' &&
              !e.goalTrigger &&
              !e.hookTrigger &&
              !e.jobTrigger &&
              e.origin !== 'machine' &&
              (e.content ?? '').length > 0,
          );
        if (!prior) {
          pushError(errorCopy.title('noEarlierMessage'));
          return;
        }
        entry = prior;
      }
      // A turn that ran and settled is already in the agent's session, so a
      // second copy would be read as the user asking again. Where the provider
      // can branch, fork at the turn instead: the new track replaces the
      // message and its reply rather than adding to them (spec/04 § Branching).
      if (
        !entry.turnFailed &&
        modelHasCapability(useChatStore.getState().chats[chatId]?.model ?? null, 'editAtMessage')
      ) {
        void handleFork(
          entry.seq,
          entry.content ?? '',
          (entry.attachments ?? []).map((ref) => ({ name: ref.name, kind: ref.kind, ref })),
        );
        return;
      }
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      // spec/12 § Retry in place — no second bubble: the retry names the turn it
      // re-runs and the host folds the result into that bubble as another
      // attempt (the `< >` pager). The failure mark on the bubble stays until
      // the retry is observed running, so an undelivered retry is not silent.
      const disabledTools = useToolsStore.getState().disabledFor(chatId);
      deliveryTracker.submit(
        chatId,
        entry.content ?? '',
        localId,
        entry.attachments,
        (e) => ws.send(e),
        disabledTools,
        entry.seq,
      );
    },
    [ws, chatId, pushError, handleFork],
  );

  // Carry a settled user turn back into the main composer: its text, and every
  // control the composer has (model, approval mode, attachments).
  const handleEditTurn = useCallback(
    (seq: number, text: string): void => {
      setTurnEdit((cur) => ({
        seq,
        savedDraft: cur?.savedDraft ?? useComposerDraftStore.getState().get(chatId),
      }));
      setComposerReplace({ text, nonce: Date.now() });
    },
    [chatId],
  );

  function endTurnEdit(): void {
    const edit = turnEdit;
    if (!edit) return;
    setTurnEdit(null);
    setComposerReplace({ text: edit.savedDraft, nonce: Date.now() });
  }

  const handleSwitchTrack = useCallback(
    (branchId: string): void => {
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      // A different track is a different conversation: drop this one and let
      // the host's replay of the newly-active track repopulate it. The
      // requests travel in order on the same socket, so the replay reflects the
      // switch that preceded it.
      clearTimeline(chatId);
      try {
        ws.send({ type: 'chat.branch_switch_request', chatId, branchId });
        // force: the just-cleared timeline recomputes fromSeq -1, which can
        // collide with the cursor cached by this chat's very first load
        // (see api/ws.ts's requestHistory) and get silently dropped.
        ws.requestHistory(chatId, { force: true });
      } catch (err) {
        pushError(errorCopy.failed('switch track'), { detail: (err as Error).message });
      }
    },
    [ws, chatId, pushError, clearTimeline],
  );

  if (!row) {
    return <ChatNotFound chatId={chatId} />;
  }

  async function handleSend(
    message: string,
    files?: OutgoingFile[],
    _chatId?: string,
    sendOpts?: { afterTurn?: boolean; interrupt?: boolean; dictated?: boolean },
  ): Promise<boolean | void> {
    if (turnEdit) {
      const ok = await handleFork(turnEdit.seq, message.trim(), files ?? []);
      if (!ok) return false;
      setTurnEdit(null);
      setComposerReplace({ text: turnEdit.savedDraft, nonce: Date.now() });
      return;
    }
    const afterTurn = sendOpts?.afterTurn === true;
    const interrupt = sendOpts?.interrupt === true;
    // patch/todo.md — `/goal <text>` sets the chat's goal INSTEAD of sending a
    // chat turn (a bare `/goal` clears it). It's a REST mutation (no WS needed),
    // handled before the connection check so it works even while a turn's WS is
    // down. Optimistic set, reverting + surfacing a toast on failure (NO FALLBACK).
    // `/clear` clears the visible chat transcript from the UI without touching
    // server-side history. The host still has the full history; the surface
    // just starts with a blank screen so the chat feels fresh.
    if (parseClearCommand(message)) {
      clearTimeline(chatId);
      return;
    }
    // spec/04 § Goals — `/goal <condition>` sets the goal AND starts a turn
    // with `condition` as the directive, exactly as typing it yourself would
    // (Claude Code's own `/goal`). A bare `/goal` (goal: null) clears it and
    // sends nothing — there is no condition to act on. Either way the set is
    // a REST mutation (no WS needed), optimistic, reverting + toasting on
    // failure (NO FALLBACK).
    const parsedGoal = parseGoalCommand(message);
    if (parsedGoal.isGoal) {
      const prev = row?.goal ?? null;
      setGoal(chatId, parsedGoal.goal);
      void api.setGoal(chatId, parsedGoal.goal).catch((err) => {
        setGoal(chatId, prev);
        pushError(errorCopy.failed('set goal'), { detail: (err as Error).message });
      });
      if (parsedGoal.message === '') return;
      message = parsedGoal.message;
    }
    // `/job <name>` fires that job once, now (the Jobs page's "Run now"),
    // instead of sending a chat turn. REST only; every failure is surfaced.
    const parsedJob = parseJobCommand(message);
    if (parsedJob.isJob) {
      if (parsedJob.query === null) {
        pushError(errorCopy.title('invalidCommand'), { detail: 'Usage: /job <name>' });
        return;
      }
      const query = parsedJob.query;
      void (async () => {
        try {
          const { jobs } = (await api.listJobs()) as { jobs: { id: string; name: string }[] };
          const m = matchJob(jobs, query);
          if (m.kind === 'none') {
            pushError(errorCopy.title('notFoundMatch'), { detail: query });
          } else if (m.kind === 'many') {
            pushError(errorCopy.title('severalMatches'), {
              detail: `${query}: ${m.names.join(', ')}`,
            });
          } else {
            await api.runJob(m.id);
          }
        } catch (err) {
          pushError(errorCopy.title('jobNotRun'), { detail: (err as Error).message });
        }
      })();
      return;
    }
    // patch/todo.md — `/remind <text>` sets the chat's reminder INSTEAD of
    // sending a chat turn (a bare `/remind` clears it). REST mutation (no WS),
    // optimistic set, reverting + surfacing a toast on failure (NO FALLBACK).
    const parsedReminder = parseReminderCommand(message);
    if (parsedReminder.isReminder) {
      if (parsedReminder.error !== undefined) {
        pushError(errorCopy.failed('set reminder'), { detail: parsedReminder.error });
        return;
      }
      const prev = row?.reminder ?? null;
      const prevEvery = row?.reminderEvery ?? null;
      setReminder(chatId, parsedReminder.reminder, parsedReminder.every);
      void api.setReminder(chatId, parsedReminder.reminder, parsedReminder.every).catch((err) => {
        setReminder(chatId, prev, prevEvery);
        pushError(errorCopy.failed('set reminder'), { detail: (err as Error).message });
      });
      return;
    }
    // 02-host.md § Self-wake — `/loop <interval> <message>` arms a durable
    // recurring self-wake INSTEAD of sending a chat turn; a bare `/loop`
    // cancels it. Unlike `/goal`/`/remind` this is not local banner state — it
    // is a REST call straight through to the host's WakeScheduler (the same
    // one `patch_loop` reaches), so there is nothing to set optimistically
    // here: the wake bar picks it up off the `chat.state` echo, same as an
    // agent-armed wake already does today.
    const parsedLoop = parseLoopCommand(message);
    if (parsedLoop.isLoop) {
      if (parsedLoop.every === null) {
        void api.setLoop(chatId, null).catch((err) => {
          pushError(errorCopy.failed('stop loop'), { detail: (err as Error).message });
        });
      } else if (parsedLoop.message === null) {
        pushError(errorCopy.title('invalidCommand'), {
          detail: 'Usage: /loop <interval> [--in <delay> | --at <HH:MM>] <message>',
        });
      } else if (parsedLoop.startIn !== undefined && parsedLoop.startAt !== undefined) {
        pushError(errorCopy.title('invalidCommand'), {
          detail: '/loop takes --in or --at, not both',
        });
      } else {
        let startAt: string | undefined;
        if (parsedLoop.startAt !== undefined) {
          const iso = resolveStartAt(parsedLoop.startAt);
          if (iso === null) {
            pushError(errorCopy.title('invalidCommand'), {
              detail: `Can’t read --at ${parsedLoop.startAt}. Use HH:MM or a date.`,
            });
            return;
          }
          startAt = iso;
        }
        void api
          .setLoop(chatId, {
            every: parsedLoop.every,
            message: parsedLoop.message,
            ...(parsedLoop.startIn !== undefined ? { in: parsedLoop.startIn } : {}),
            ...(startAt !== undefined ? { at: startAt } : {}),
          })
          .catch((err) => {
            pushError(errorCopy.failed('start loop'), { detail: (err as Error).message });
          });
      }
      return;
    }
    // spec/04-chats-and-folders.md § Model — `/model <name>` changes the
    // chat's model INSTEAD of sending a chat turn, the same way the picker
    // does (`chat.model_request` on the live socket), matched against the
    // host's catalogue by id/label. A bare `/model`, or a query matching zero
    // or more than one catalogue entry, is a usage error and sends nothing —
    // never rounded to a near match (spec/04 § Model).
    const parsedModel = parseModelCommand(message);
    if (parsedModel.isModel) {
      if (parsedModel.query === null) {
        pushError(errorCopy.title('invalidCommand'), { detail: 'Usage: /model <name>' });
        return;
      }
      const catalog = getModelCatalog();
      const result = matchModel(parsedModel.query, catalog.models);
      if (result.status === 'not_found') {
        pushError(errorCopy.title('modelNotFound'), { detail: parsedModel.query });
        return;
      }
      if (result.status === 'ambiguous') {
        pushError(errorCopy.title('severalMatches'), {
          detail: `${parsedModel.query}: ${result.candidates.join(', ')}`,
        });
        return;
      }
      if (result.modelId === row?.model) return;
      // Another provider's model opens the provider switch, as the picker does:
      // a new linked chat (spec/04 § Provider switches).
      if (
        row?.model != null &&
        harnessForModel(result.modelId) !== harnessForModel(row.model) &&
        !isReservedSpecialThread(chatId)
      ) {
        draftLinkedChat(chatId, result.modelId).then(
          (path) => navigate(path),
          (err: unknown) =>
            pushError(errorCopy.title('linkedChatFailed'), { detail: linkedChatError(err) }),
        );
        return;
      }
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      ws.send({ type: 'chat.model_request', chatId, model: result.modelId });
      return;
    }
    // spec/04-chats-and-folders.md § Effort — `/effort <level>` changes the
    // chat's thinking-effort override INSTEAD of sending a chat turn, the same
    // way the picker does (`chat.effort_request` on the live socket). A bare
    // `/effort` clears the override; an unrecognised level is a usage error
    // and sends nothing.
    const parsedEffort = parseEffortCommand(message);
    if (parsedEffort.isEffort) {
      if (parsedEffort.unknown !== null) {
        pushError(errorCopy.title('unknownLevel'), { detail: parsedEffort.unknown });
        return;
      }
      if (row?.model !== undefined && row.model !== null && !modelSupportsEffort(row.model)) {
        pushError(errorCopy.title('effortUnavailable'));
        return;
      }
      if (parsedEffort.effort === row?.effort) return;
      if (!ws) {
        pushError(errorCopy.title('notConnected'));
        return;
      }
      ws.send({ type: 'chat.effort_request', chatId, effort: parsedEffort.effort });
      return;
    }
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return;
    }
    // spec/20-hooks.md § Checking a message — every ordinary send is checked
    // before it is handed to delivery. "Send anyway" (the block card) bypasses
    // this and calls `doSend` directly with the hooks it already has results
    // for, rather than asking the server to check the same message twice.
    // The turn is echoed into the stream NOW and held back from delivery
    // until the check lands — a check is a server round trip, and Send must
    // not feel like it waits on one. A block withdraws the echo again.
    setHookChecking(true);
    const localId = echoTurn(message, files ?? [], afterTurn, interrupt, true);
    if (sendOpts?.dictated === true) markDictatedSend(localId);
    let check: Awaited<ReturnType<typeof api.checkHooks>>;
    try {
      check = await api.checkHooks(chatId, message, files ?? []);
    } finally {
      setHookChecking(false);
    }
    if (check.decision === 'block') {
      cancelHeld(chatId, localId);
      setHookBlock({ message, files: files ?? [], results: check.results, afterTurn, interrupt });
      return false;
    }
    attachAdvise(localId, check.results);
    releaseHeld(chatId, localId);
  }

  /**
   * Echo a turn into the stream and queue it for delivery (see lib/sendQueue.ts,
   * spec/15 § Composer → Attachments). `hold` keeps it from delivery until
   * `releaseHeld` / `cancelHeld`. Returns the turn's localId.
   */
  function echoTurn(
    message: string,
    files: OutgoingFile[],
    afterTurn: boolean,
    interrupt: boolean,
    hold: boolean,
  ): string {
    if (!ws) throw new Error('not connected');
    // Optimistically render the user's own message immediately — the host
    // streams back only the assistant reply, never a live echo of the input.
    // A message with attachments shows its local files, uploading, and goes
    // out once they have all landed; turns reach delivery in send order. From
    // there the tracker holds it pending, redelivers on a flap/restart, and
    // marks it "not delivered — tap to retry" if it stays unacked (spec/12).
    // The per-chat Tools panel OFF set is captured at send time.
    return sendMessage(chatId, message, files, {
      send: (e) => ws.send(e),
      ...(afterTurn ? { afterTurn: true } : {}),
      ...(interrupt ? { onDelivered: handlePromote } : {}),
      ...(hold ? { hold: true } : {}),
    });
  }

  function attachAdvise(localId: string, results: HookRunResult[]): void {
    const advise = (Array.isArray(results) ? results : []).filter(
      (r) => r.status !== 'ok' || r.decision === 'advise',
    );
    if (advise.length === 0) return;
    useChatStore.getState().patchLocalMessage(chatId, localId, {
      hookAdvise: advise.map((r) => ({
        hookId: r.hookId,
        hookName: r.hookName,
        ...(r.status !== 'ok'
          ? { analysis: `Hook failed: ${r.error ?? r.status}` }
          : r.analysis !== undefined
            ? { analysis: r.analysis }
            : {}),
      })),
    });
  }

  /** The send proper, past every hook check ("Send anyway"). */
  function doSend(
    message: string,
    files: OutgoingFile[],
    results: HookRunResult[],
    afterTurn = false,
    interrupt = false,
  ): void {
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return;
    }
    attachAdvise(echoTurn(message, files, afterTurn, interrupt, false), results);
  }

  function handleHookSendAnyway(): void {
    if (!hookBlock) return;
    doSend(
      hookBlock.message,
      hookBlock.files,
      hookBlock.results,
      hookBlock.afterTurn,
      hookBlock.interrupt,
    );
    setHookBlock(null);
  }

  function handleHookEdit(): void {
    setHookBlock(null);
  }

  function handleHookUseSuggestion(suggestion: string): void {
    setComposerReplace({ text: suggestion, nonce: Date.now() });
    setHookBlock(null);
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
    // Parity with Claude Code's interrupt: stop the in-flight turn. The host
    // closes the SDK query (interrupts tool calls + the model turn) and settles
    // the chat back to idle; queued turns then drain as normal.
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

  // "Thinking…" indicator. A `running` chat must NEVER look dead. The host can
  // take several seconds before the first token (send→first-token), and — the
  // important case — the agent often pauses BETWEEN messages while it does
  // extended thinking or tool calls (e.g. sends "let me research this", then
  // works for a while before the answer). Show the indicator throughout, and
  // hide it ONLY while a message is actively STREAMING, where the streaming
  // bubble's caret already shows progress. A SETTLED assistant message with
  // `activity` still `running` means more output is coming, so we keep showing
  // it (previously we hid on any assistant message, which made the mid-turn
  // thinking gap look stuck). The one cost is a brief flash after the FINAL
  // message for the ~1s before `activity` flips running→idle — an acceptable
  // trade for never looking dead mid-turn.
  // spec/04 ## Message queueing — queued turns are held at the tail of the
  // timeline and render BELOW the indicator, so everything about the live turn
  // (including "is the last message streaming?") is read from the entries above
  // that block. Reading the raw tail instead would let a queued turn mask an
  // actively streaming reply and put the dots back under the caret.
  let queuedFrom = timeline.length;
  while (queuedFrom > 0 && timeline[queuedFrom - 1]?.queued) queuedFrom--;
  const lastEntry = timeline[queuedFrom - 1];
  const lastIsStreaming =
    lastEntry?.kind === 'message' && lastEntry.role === 'assistant' && lastEntry.streaming === true;
  // A message still uploading its attachments is not a running turn: it is in
  // the stream at once, pending, with its own `Uploading n/total` line (spec/15
  // § Composer → Attachments), so it needs no indicator of its own here.
  const showThinking = isRunning(row) && !lastIsStreaming;

  // The live transcript and the queued block sit either side of the indicator,
  // so the timeline is emitted in two passes. A live entry's key carries its
  // real index so it stays unique across the split; a queued entry's key is its
  // own `localId` (see below), which is stable no matter where the split falls.
  //
  // spec/08 § Action — a job-spawned chat's first user turn is the trigger
  // prompt/payload the job service sent (a `spawn` action's rendered `prompt`
  // or `/<skill>\n<payload>`), never something the user typed. Only that ONE entry
  // is flagged: later turns in a persistent (`ensure`) job chat could be a
  // later fire OR the user chiming in, and there's no per-message signal to tell
  // those apart, so only the unambiguous first turn gets the quiet treatment.
  const firstUserSeq = row.jobId
    ? timeline.find((e) => e.kind === 'message' && e.role === 'user')?.seq
    : undefined;

  // spec/14 § Main chat panel — "Tool runs collapse to one row": a maximal run
  // of groupable tool entries making MORE than one call is emitted as a single
  // <ToolGroup> instead of one row per call and one per result.
  // One state, not three. While the limit card is up it IS the account of why
  // the turn did not run, so the trailing "Turn interrupted" line and the red
  // failure that carry the same news in the provider's words are not drawn
  // under it. Only the trailing run is affected: an older failure further up
  // the transcript is history and stays.
  const limitCardUp = Boolean(row?.chatStatus?.limit);
  let limitTailStart = timeline.length;
  if (limitCardUp) {
    while (limitTailStart > 0) {
      const t = timeline[limitTailStart - 1];
      if (
        !t ||
        !(t.kind === 'error' || (t.kind === 'message' && t.role === 'system' && t.synthetic))
      )
        break;
      limitTailStart--;
    }
  }
  // Where each snooze began (spec/04 § Snooze → Back): a permanent divider sits
  // before the first entry after the log position the snooze started at. Which
  // of them are already drawn is tracked across the two `renderEntries` calls.
  const snoozeRecords = row?.snoozeRecords ?? [];
  const dividersPlaced = new Set<number>();
  const dividersBefore = (seq: number | null): JSX.Element[] => {
    const found: JSX.Element[] = [];
    snoozeRecords.forEach((record, idx) => {
      if (dividersPlaced.has(idx) || (seq !== null && seq <= record.startSeq)) return;
      dividersPlaced.add(idx);
      found.push(<SnoozeDivider key={`snooze-${record.startedAt}`} record={record} />);
    });
    return found;
  };
  // Where each stopped / interrupted turn ended (spec/14 § Running-turn
  // controls): the marker sits before the next turn's user message, or at the
  // end of the live transcript, so it reads as "the agent stopped HERE". A turn
  // that also failed keeps its failed line on the message instead.
  // The Continue action sits on the newest interruption line, and only while the
  // server says the chat is Interrupted (spec/12 § Continue).
  const interruptedLineSeq =
    row.chatStatus?.state === 'interrupted'
      ? [...timeline]
          .reverse()
          .find(
            (e) => e.kind === 'message' && e.role === 'system' && e.content === INTERRUPTION_LINE,
          )?.seq
      : undefined;
  // Where each stopped / interrupted turn ended: by its `turnId`, from the
  // server's `chat.stopped` / `chatStatus.lastEnd` (the store notes the point
  // of the transcript each ended at). A status that states an end the store
  // has not seen (a reloaded chat) draws it at the end of the transcript.
  const lastEnd = row.chatStatus?.lastEnd;
  const endMarks: TurnEndMark[] = [...(turnEnds ?? [])];
  if (
    lastEnd &&
    turnEndLine(lastEnd) !== null &&
    !endMarks.some((m) => m.turnId === lastEnd.turnId)
  ) {
    endMarks.push({
      turnId: lastEnd.turnId,
      cause: lastEnd.cause,
      ...(lastEnd.stoppedBy !== undefined ? { stoppedBy: lastEnd.stoppedBy } : {}),
      anchor: null,
    });
  }
  const stopMarkerAt = new Map<number, TurnEndMark[]>();
  for (const m of endMarks) {
    let at = queuedFrom;
    if (m.anchor) {
      const { seq, localId } = m.anchor;
      const k = timeline.findIndex(
        (e, idx) =>
          idx < queuedFrom && (localId !== undefined ? e.localId === localId : e.seq === seq),
      );
      if (k >= 0) at = k + 1;
    }
    stopMarkerAt.set(at, [...(stopMarkerAt.get(at) ?? []), m]);
  }
  const stopMarkersPlaced = new Set<number>();
  const stopMarkersBefore = (idx: number): JSX.Element[] => {
    const found: JSX.Element[] = [];
    stopMarkerAt.forEach((entries, at) => {
      if (at > idx || stopMarkersPlaced.has(at)) return;
      stopMarkersPlaced.add(at);
      for (const m of entries) {
        found.push(
          <TurnStopMarker
            key={`stop-${m.turnId}`}
            mark={m}
            onContinueTurn={
              lastEnd?.turnId === m.turnId && turnEndOffersContinue(m) && !isRunning(row)
                ? handleContinueTurn
                : undefined
            }
          />,
        );
      }
    });
    return found;
  };

  // Place of the hovered ↑ within the queued block; null when none is hovered.
  const promoteHoverIdx =
    promoteHover === null
      ? -1
      : timeline.findIndex((e, idx) => idx >= queuedFrom && e.localId === promoteHover);
  const promoteHoverPos = promoteHoverIdx < 0 ? null : promoteHoverIdx - queuedFrom + 1;

  // A page chosen before a newer attempt arrived is dropped, so the new run shows.
  const attemptSel = liveAttemptSelection(timeline, attemptSelRaw);
  const paging = attemptPaging(timeline, attemptSel);
  const renderEntries = (from: number, to: number): JSX.Element[] => {
    const out: JSX.Element[] = [];
    // Each `view_file` call paired with its own result, and the indices of the
    // results those pairs use up. Resolved before rendering because a batch puts
    // a call and its result several entries apart, so neither the row that draws
    // the file nor the run that must not redraw its result can be decided by
    // looking only at what sits next to them.
    const viewFileResult = new Map<number, ChatEventEntry>();
    const usedByViewFile = new Set<number>();
    for (let k = from; k < to; k++) {
      const call = timeline[k];
      if (!call || paging.hidden.has(k) || !toolOwnsRow(call)) continue;
      const j = resultIndexFor(timeline, call, k, to);
      if (j === -1) continue;
      const found = timeline[j];
      if (!found) continue;
      viewFileResult.set(k, found);
      usedByViewFile.add(j);
    }
    // The same message sent to several chats is one card naming them all, not
    // one full card per chat. Only sends separated by nothing but other sends'
    // calls and results merge (a parallel batch); the followers' calls are
    // skipped here and their results are already in `usedByViewFile`.
    const mergedSends = new Set<number>();
    const sendGroups = new Map<number, { chatId: string; failed: boolean }[]>();
    for (let k = from; k < to; k++) {
      const first = timeline[k];
      if (!first || mergedSends.has(k) || paging.hidden.has(k) || !viewFileResult.has(k)) continue;
      const head = first.kind === 'tool_call' ? sendToCall(first.tool, first.toolArgs) : null;
      if (!head) continue;
      const others: { chatId: string; failed: boolean }[] = [];
      for (let j = k + 1; j < to; j++) {
        const e = timeline[j];
        if (!e || paging.hidden.has(j)) break;
        if (e.kind === 'tool_result') continue;
        const t = e.kind === 'tool_call' ? sendToCall(e.tool, e.toolArgs) : null;
        if (!t || t.message !== head.message || !viewFileResult.has(j)) break;
        if (t.chatId !== head.chatId && !others.some((o) => o.chatId === t.chatId)) {
          others.push({ chatId: t.chatId, failed: viewFileResult.get(j)?.toolIsError === true });
        }
        mergedSends.add(j);
      }
      if (others.length > 0) sendGroups.set(k, others);
    }
    let i = from;
    while (i < to) {
      const entry = timeline[i];
      if (!entry) break;
      out.push(...stopMarkersBefore(i));
      out.push(...dividersBefore(entry.seq));
      if (i >= limitTailStart) {
        i++;
        continue;
      }
      // A reply of an attempt the `< >` pager is not parked on.
      if (paging.hidden.has(i)) {
        i++;
        continue;
      }
      // Queued turns that all hit the same failure (a session limit) each
      // raise their own error; the same failure straight after itself is
      // drawn once.
      if (entry.kind === 'error' && i > from) {
        const prev = timeline[i - 1];
        if (
          prev?.kind === 'error' &&
          prev.content === entry.content &&
          prev.errorCode === entry.errorCode
        ) {
          i++;
          continue;
        }
      }
      // Back-to-back "was offline" lines for one host, with nothing between
      // them, are one outage: only the last is drawn, spanning the whole run.
      let shown = entry;
      if (entry.kind === 'message' && entry.role === 'system') {
        const run = hostOfflineRun(timeline, i);
        if (run) {
          if (!run.isLast) {
            i++;
            continue;
          }
          // Drawn through the same reader as any other line: the one text form.
          const { hostOffline: _typed, ...rest } = entry;
          shown = { ...rest, content: `${run.hostName} was offline ${run.span}` };
        }
      }
      // An answer to a voice hand-off is drawn on the hand-off's own row.
      if (
        entry.kind === 'message' &&
        entry.role === 'assistant' &&
        handoffAnswerSeqs.has(entry.seq)
      ) {
        i++;
        continue;
      }
      // Already drawn inside the file's own row above.
      if (usedByViewFile.has(i) || mergedSends.has(i)) {
        i++;
        continue;
      }
      // The question card already IS this tool's row — call and result would
      // repeat it (spec/14 § Question prompts).
      if (isQuestionRowCoveredByCard(entry, timeline)) {
        i++;
        continue;
      }
      // Shown, not summarised: a `view_file` takes its own row so the file is
      // on screen unconditionally, next to other calls or not.
      const ownResult = viewFileResult.get(i);
      if (ownResult) {
        const group = sendGroups.get(i);
        const head = group ? sendToCall(entry.tool, entry.toolArgs) : null;
        out.push(
          group && head ? (
            <SentToCard
              key={`${entry.seq}-${i}`}
              chatId={head.chatId}
              parentChatId={chatId}
              message={head.message}
              extraTargets={group}
              {...(ownResult.toolIsError ? { failed: true } : {})}
            />
          ) : (
            <ToolCall key={`${entry.seq}-${i}`} entry={entry} result={ownResult} chatId={chatId} />
          ),
        );
        i++;
        continue;
      }
      if (isGroupableToolEntry(entry)) {
        let end = i;
        let calls = 0;
        for (let j = i; j < to; j++) {
          const next = timeline[j];
          if (!next || !isGroupableToolEntry(next) || usedByViewFile.has(j) || paging.hidden.has(j))
            break;
          if (next.kind === 'tool_call') calls++;
          end = j + 1;
        }
        if (calls > 1) {
          const runEntries = timeline.slice(i, end);
          out.push(
            <ToolGroup key={`g-${entry.seq}-${i}`} entries={runEntries} chatId={chatId} />,
            ...mcpAppCards(runEntries, chatId),
          );
          i = end;
          continue;
        }
        // One call and its own result are ONE thing that happened, not two
        // (User: "tool call appears twice"). A run of 2+ folds into a ToolGroup
        // above; a lone call folds its result into the same row here, so the
        // result never gets a second "Read →" line of its own.
        const paired = pairedResult(timeline, i, to);
        if (paired) {
          out.push(
            <ToolCall key={`${entry.seq}-${i}`} entry={entry} result={paired} chatId={chatId} />,
            ...mcpAppCards([entry, paired], chatId),
          );
          i += 2;
          continue;
        }
      }
      out.push(
        <TimelineEntry
          // A queued entry is keyed on its own `localId`, not its rendered
          // index: the index of every queued turn shifts each time the running
          // turn emits an entry above it (they are held at the tail), and an
          // index key made React unmount and remount the row on each of those,
          // resetting its local state (an open queued-message editor, say).
          // `localId` is unique within the queued block (the store's
          // `chat.queued` case matches on it), and the `q-` prefix keeps it from
          // ever colliding with the `<seq>-<index>` form used by everything else.
          key={
            entry.queued && entry.localId !== undefined ? `q-${entry.localId}` : `${entry.seq}-${i}`
          }
          entry={shown}
          chatId={chatId}
          isJobTrigger={entry.seq === firstUserSeq}
          {...(entry.kind === 'message' && entry.voiceHandoff
            ? { handoff: voiceHandoffs[entry.seq] }
            : {})}
          // spec/04 ## Message queueing — 1-based place within the queued block
          // (which is the timeline tail from `queuedFrom`), so the chip renumbers
          // the moment a promote or remove reorders it.
          queuePos={entry.queued ? i - queuedFrom + 1 : undefined}
          {...(entry.queued && promoteHoverPos !== null
            ? { queueScope: i - queuedFrom + 1 <= promoteHoverPos ? 'send' : 'stay' }
            : {})}
          onPromoteHover={setPromoteHover}
          hostOnline={hostOnline}
          onPermission={handlePermission}
          onApproveAll={handleApproveAllPending}
          onQuestionAnswer={handleQuestionAnswer}
          {...(resnoozeTarget(row, Date.now()) !== null
            ? { onQuestionAnswerAndSnooze: handleQuestionAnswerAndSnooze }
            : {})}
          onQuestionCancel={handleQuestionCancel}
          onQuestionActivity={handleQuestionActivity}
          onUnqueue={handleUnqueue}
          {...(modelHasCapability(row.model, 'interrupt') ? { onPromote: handlePromote } : {})}
          onQueuedDraft={handleQueuedDraft}
          onEditQueued={handleEditQueued}
          {...(queuedEdit !== null && entry.queued && entry.localId === queuedEdit.localId
            ? { queuedDraft: queuedEdit.text }
            : {})}
          onRetryDelivery={handleRetryDelivery}
          onRetryTurn={handleRetryTurn}
          onContinueTurn={handleContinueTurn}
          {...(interruptedLineSeq !== undefined && entry.seq === interruptedLineSeq
            ? { onContinueInterrupted: handleContinueInterrupted }
            : {})}
          onEditTurn={handleEditTurn}
          branchPoint={branchPoints.get(entry.seq)}
          {...(turnEdit?.seq === entry.seq && !entry.queued ? { editAnchor: true } : {})}
          onSwitchTrack={handleSwitchTrack}
          tracks={trackNav.get(entry.seq)}
          {...(paging.pageable.get(entry.seq) ? { attemptPageable: true } : {})}
          {...(attemptSel.has(entry.seq) ? { attemptAt: attemptSel.get(entry.seq)! } : {})}
          onAttemptAt={handleAttemptAt}
        />,
      );
      i++;
    }
    out.push(...stopMarkersBefore(to));
    // Snoozes that began after everything drawn so far close the transcript.
    if (to === timeline.length) out.push(...dividersBefore(null));
    return out;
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
              onScroll={onStreamScroll}
              onWheel={onStreamWheel}
              onTouchStart={onStreamTouchStart}
              onTouchMove={onStreamTouchMove}
              onTouchEnd={onStreamTouchEnd}
              onKeyDown={onStreamKeyDown}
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
              {showScrollUp && railPoints.length > 0 ? (
                <div className="scroll-down-anchor scroll-up-anchor">
                  <nav
                    className="scroll-rail"
                    data-testid="scroll-rail"
                    aria-label="Jump through the chat"
                    onPointerEnter={() => {
                      railHoverRef.current = true;
                    }}
                    onPointerLeave={() => {
                      railHoverRef.current = false;
                      armRailHide();
                    }}
                  >
                    <button
                      type="button"
                      className="scroll-rail-top"
                      data-testid="scroll-to-top"
                      aria-label="Scroll to first message"
                      title="Scroll to first message"
                      onClick={() => railJump(railPoints[0]?.seq, true)}
                    >
                      <ChevronUp size={16} aria-hidden="true" />
                    </button>
                    {railPoints.map((m, idx) => (
                      <button
                        key={m.seq}
                        type="button"
                        className="scroll-rail-stop"
                        data-testid="scroll-rail-stop"
                        aria-label={idx === 0 ? `First message, ${m.label}` : `Jump to ${m.label}`}
                        onClick={() => railJump(m.seq, idx === 0)}
                      >
                        <span className="scroll-rail-label">{m.label}</span>
                        <span className="scroll-rail-dot" aria-hidden="true" />
                      </button>
                    ))}
                  </nav>
                </div>
              ) : null}
              {showScrollDown ? (
                <div className="scroll-down-anchor">
                  <button
                    type="button"
                    className="scroll-down-btn"
                    data-testid="scroll-to-bottom"
                    aria-label="Scroll to latest message"
                    title="Scroll to latest message"
                    onClick={() => {
                      followRef.current = true;
                      setShowScrollDown(false);
                      scrollToBottom();
                    }}
                  >
                    <ChevronDown size={18} aria-hidden="true" />
                    {callOn ? <span className="scroll-down-new">new</span> : null}
                  </button>
                </div>
              ) : null}
            </section>
          </PendingApprovalCountContext.Provider>
        </BlobChatIdContext.Provider>
        <TaskBar key={`tasks-${row.chatId}`} row={row} />
        {composerBlocked ? (
          <div className="composer-readonly" data-testid="composer-readonly">
            Disabled. Re-enable from the header to use it again.
          </div>
        ) : (
          // `key={chatId}` forces a remount on every chat switch — the
          // composer's typed-but-unsent text is local `useState`, and
          // without this React reuses the same instance across a chatId
          // change (same type + position in the tree), leaking one chat's
          // draft text into whatever chat is now open (Todoist —
          // "when archiving, the draft input text is not cleared... the
          // page itself should be isolated to avoid leaking"). This isolates
          // it for EVERY navigation path (archive, sidebar click, keyboard
          // switch), not just archive.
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
              hostId={row.hostId}
              folder={row.folder}
              onOpenVoiceSettings={() => navigate('/settings/voice')}
              onOpenDictationSettings={() => navigate('/settings/dictation')}
              // spec/14 § Composer — unsent text belongs to the chat it was
              // typed in. Read non-reactively: `initialValue` is seeded once
              // per mount and the `key={chatId}` remount above is what re-seeds
              // it, so subscribing here would only re-render the whole route on
              // every keystroke.
              initialValue={useComposerDraftStore.getState().get(chatId)}
              onScheduleSend={async (message, at) => {
                await api.setLoop(chatId, { message, at });
              }}
              onAddToTodo={handleAddToTodo}
              onValueChange={(t) => {
                if (!turnEdit) useComposerDraftStore.getState().setDraft(chatId, t);
              }}
              {...(turnEdit ? { editingTurn: { onCancel: endTurnEdit } } : {})}
              // spec/14 § Composer — opening a chat puts the cursor in the
              // composer, so you can type straight away without clicking it.
              // The `key={chatId}` above is what makes this fire on EVERY
              // navigation into a chat rather than only the first mount: the
              // remount re-runs the mount effect. The composer declines the
              // cursor when something else already owns it (a permission or
              // question card, an open modal, a field being typed into).
              autoFocus
              onSend={handleSend}
              insert={composerInsert}
              replace={composerReplace}
              checking={hookChecking}
              {...(meetingShown ? { placeholder: 'Ask about the meeting…' } : {})}
              running={stopOffered(row.chatStatus)}
              {...(modelHasCapability(row.model, 'interrupt') ? { onStop: handleStop } : {})}
            />
          </>
        )}
      </MeetingLayout>
    </main>
  );
}
