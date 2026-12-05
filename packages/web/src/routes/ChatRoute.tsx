// ChatRoute — main panel for /chats/:chatId.
//
// Renders header + event stream + composer. Real diff viewer + file browser
// land in group 19 (the Monaco editor right-rail).

import { formatClock, formatWhen } from '../lib/formatDateTime.js';
import { isDictatedSend, markDictatedSend } from '../lib/dictatedSends.js';
import { useViewPositionStore } from '../stores/viewPositionStore.js';
import type { JSX } from 'react';
import {
  Fragment,
  createContext,
  memo,
  useCallback,
  useLayoutEffect,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useMarkChatNotificationsRead } from '../stores/notificationsStore.js';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { OpenableButton, OpenableLink } from '../components/OpenableLink.js';
import { RemoteCallBanner } from '../components/RemoteCallBanner.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { railMarkers, nextFarState, isFar, type FarState } from '../lib/scrollRail.js';
import { classifyTurnFailure } from '../lib/turnFailure.js';
import { branchPointsOf } from '../lib/branchPoints.js';
import { sendToNewChat, selectionWithin } from '../lib/sendToNewChat.js';
import { quoteSelectionIntoComposer } from '../lib/quoteSelection.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SPECIAL_THREAD_IDS,
  modelHasCapability,
  modelSupportsEffort,
  hasTaskNotification,
  isEditToolCall as isEditToolCallWire,
  isGroupableToolCall,
  todoCardItems,
  type TodoCardItem,
  parseBackgroundTaskNotice,
  parseGoalAppeal,
  parseGoalOutcome,
  taskNotificationSummary,
  labelForRun,
  toolSource,
  type AttachmentRef,
  type BackgroundTaskNotice,
  type ChatBranch,
  type GoalAppealNotice,
  type GoalOutcomeNotice,
  type SystemContextItem,
  errorCopy,
} from '@patch/wire';
import { systemMessageSummary } from '../lib/systemMessageSummary';
import {
  compactModelLabel,
  harnessForModel,
  isReservedSpecialThread,
  isVoiceTool,
  CONTINUE_TEXT,
} from '@patch/wire';
import { draftLinkedChat, linkedChatError } from '../lib/linkedChat.js';
import {
  backRecord,
  parseAgentReturn,
  parseAskHuman,
  parseCallReply,
  parseChatSend,
  sendToCall,
  type AgentReturn,
  type CallReply,
  type ChatSend,
} from '@patch/wire';
import { AgentMessageCard, useChatName } from '../components/AgentMessageCard.js';
import { SnoozeDivider } from '../components/SnoozeDivider.js';
import { ContinuationDivider } from '../components/ContinuationDivider.js';
import { ModelSwitchRule } from '../components/ModelSwitchRule.js';
import { hostOfflineSpan, isHostAway, WAITING_BUBBLE_TEXT, type WireEvent } from '@patch/wire';
import type { Job, JobTrigger } from '@patch/wire/jobs';
import { describeTrigger } from '../lib/jobDescribe.js';
import { isLocalIdSettled, useChatStore, type TurnEndMark } from '../stores/chatStore.js';
import { loadTranscript, dropTranscript, setBranch, trimCache } from '../lib/transcriptCache.js';
import { usePresenceStore } from '../stores/presenceStore.js';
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
import { SkillRefChatContext, useSkillTarget } from '../components/SkillRef.js';
import { linkSkillTokens } from '../lib/skillToken.js';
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

/** What the Manager is, said where a newcomer first meets it: its empty chat. */
export const MANAGER_EMPTY_LINE = 'Ask about any of your chats, or have it message them for you.';
import { CONNECT_PATH, ClaudeDisconnectedBanner } from '../components/ClaudeDisconnectedBanner.js';
import { ChatSignInBanner } from '../components/ChatSignInBanner.js';
import { OutOfUsageBanner } from '../components/OutOfUsageBanner.js';
import { RetiredModelBanner } from '../components/RetiredModelBanner.js';
import { JobBar } from '../components/JobBar.js';
import { ChatHostBanner } from '../components/ChatHostBanner.js';
import { EmptyChat } from '../components/EmptyChat.js';
import { ChatNotFound } from '../components/ChatNotFound.js';
import { useUiStore } from '../stores/uiStore.js';
import { copyImageToClipboard } from '../lib/copyImage.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useToolsStore } from '../stores/toolsStore.js';
import { deliveryTracker } from '../lib/deliveryTracker.js';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker.js';
import { addToTodoList } from '../lib/addToTodo.js';
import {
  cancelHeld,
  discardUpload,
  releaseHeld,
  retryUpload,
  sendMessage,
  type OutgoingFile,
} from '../lib/sendQueue.js';
import type { PatchWs } from '../api/ws.js';
import { getActiveWs } from '../api/ws.js';
import { MeetingEditChips, MeetingLayout } from '../components/MeetingPanel.js';
import { isMeetingShown, useMeetingStore } from '../stores/meetingStore.js';
import { presentFailure } from '../lib/usage.js';
import { BackgroundTaskBar } from '../components/BackgroundTaskBar.js';
import { StrayProcessBar } from '../components/StrayProcessBar.js';
import { StatusPill, StatusRow } from '../components/StatusRow.js';
import { BrowserHandoffPanel } from '../components/BrowserHandoffPanel.js';
import { SignInCard } from '../components/SignInCard.js';
import { ArtifactBar } from '../components/ArtifactBar.js';
import type {
  ChatEventEntry,
  DelegateUpdateInfo,
  LocalAttachment,
  VoiceHandoffView,
} from '../stores/chatStore.js';
import { VoiceHandoffRow } from '../components/VoiceHandoffRow.js';
import { Markdown, useStreamingMarkdownText } from '../components/Markdown.js';
import { ContextMenu, useContextMenu } from '../components/ContextMenu.js';
import {
  openSideThreadDraft,
  openExistingSideThread,
  ownThreadEvents,
} from '../lib/sideThreadActions.js';
import { openDiffForFile } from '../lib/openDiff.js';
import { artifactDescriptor, openArtifact } from '../lib/openArtifact.js';
import { PadCard, padIdOfArtifact } from '../components/PadCard.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { stripControlTokens } from '../lib/controlTokens.js';
import {
  QUEUE_EDIT_LABEL,
  QUEUE_PROMOTE_LABEL,
  QUEUE_REMOVE_LABEL,
  creditPause,
  queueChip,
  queueRefusedCopy,
  stopOffered,
  turnEndLine,
  turnEndOffersContinue,
  type CreditPause,
} from '@patch/wire';
import { attemptPaging, liveAttemptSelection, type AttemptSelection } from '../lib/turnAttempts.js';
import { ASK_USER_QUESTION, isQuestionRowCoveredByCard } from '../lib/askUserQuestion.js';
import { QuestionCard } from '../components/QuestionCard.js';
import { AskHumanCard } from '../components/AskHumanCard.js';
import { NeedsYouBar } from '../components/NeedsYouBar.js';
import { failureText, toolCallSummary, toolRunNarrative } from '../lib/toolSummary.js';
import { toolLabel } from '../lib/toolsCatalog.js';
import { formatElapsed } from '../lib/backgroundTasks.js';
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  GitFork,
  RotateCcw,
  Copy,
  X,
  MessageSquarePlus,
  Quote,
  LayoutTemplate,
  Mic,
  LoaderCircle,
  Pencil,
  ArrowUp,
  SquarePen,
  Phone,
  Clock,
  Check,
  Volume2,
  Square,
  Pause,
  Play,
  Bot,
  MessageSquareShare,
} from 'lucide-react';
import { CloseIcon } from '../components/icons.js';
import {
  ToolDisclosure,
  boxTime,
  cancelRequested,
  requestToolCancel,
  toolRowOpen,
  type ToolBoxState,
} from '../components/ToolDisclosure.js';
import { McpAppCard } from '../components/McpAppCard.js';
import { parseMcpToolName } from '../lib/mcpApps.js';
import { ImageLightbox, imageDownloadName } from '../components/ImageLightbox.js';
import { thumbUrl } from '../lib/thumbUrl.js';
import { useReadAloud } from '../lib/readAloud.js';
import { isRunning } from '../stores/types.js';
import { splitQuoteLines } from '../lib/quoteLines.js';

// How many unresolved, sweepable permission requests this chat has right now.
// A question card is not one: approve-all deliberately steps past it (spec/14
// § Question prompts). Carried in context rather than as a <TimelineEntry>
// prop so a change re-renders only the permission cards, not the whole
// memoised transcript (spec/14 § "Transcript render cost is O(changed)").
const PendingApprovalCountContext = createContext(0);

// Which chat's transcript is being drawn, for building blob URLs.
//
// Replay sends tool output as a REFERENCE, never a body (spec/04 § History —
// blobs), so a row that wants its picture or its result has to know the chat
// to fetch it under. Carried in context rather than threaded as a prop
// through every nesting level of ToolFields, which recurses arbitrarily deep.
const BlobChatIdContext = createContext<string | null>(null);

/** Where a blob's bytes are served from. Immutable — the sha is the content. */
/** A chat's name from the store, for tool rows that name another chat. */
function chatNameOf(chatId: string): string | undefined {
  return useChatStore.getState().chats[chatId]?.name || undefined;
}

function blobUrl(chatId: string, sha: string): string {
  return `/api/chats/${encodeURIComponent(chatId)}/blob/${sha}`;
}

/** Bytes as something a person reads at a glance. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A whole tool result left in the blob store, as replay sends it. */
interface ToolBlobRef {
  $blob: string;
  bytes: number;
  preview: string;
}

function asBlobRef(value: unknown): ToolBlobRef | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const sha = v['$blob'];
  if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) return null;
  const bytes = typeof v['bytes'] === 'number' ? v['bytes'] : 0;
  const preview = typeof v['preview'] === 'string' ? v['preview'] : '';
  return { $blob: sha, bytes, preview };
}

function isSweepablePermission(e: ChatEventEntry): boolean {
  return Boolean(e.requestId) && !e.permissionResolved && e.tool !== ASK_USER_QUESTION;
}

// Stable empty-array reference. Returning a literal `[]` from a Zustand
// selector creates a new reference on every call — Zustand's default
// Object.is equality treats it as changed → re-render → selector → new []
// → infinite loop → React #185. Hoist module-level so the identity is
// stable across calls when the underlying value is undefined.
const EMPTY_TIMELINE: ChatEventEntry[] = [];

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

/**
 * spec/04 § Branching — the track switcher shown on ONE forked turn: which of
 * that fork point's tracks is active, how many there are, and the branch on
 * either side. `null` for an end of the range (the arrow is disabled).
 */
export interface TrackNav {
  index: number;
  total: number;
  prevBranchId: string | null;
  nextBranchId: string | null;
}

/**
 * Build the per-fork-point track navigation from a chat's branch graph.
 *
 * A fork point is a seq at which one or more branches were forked; its tracks
 * are the branch they forked FROM followed by the forks themselves, in creation
 * order. The active one is whichever track the active branch is on — the active
 * branch itself, or (for a fork of a fork) the ancestor of it that sits in this
 * fork point's track list.
 *
 * Returns a Map keyed by seq so the transcript can hand each entry a stable
 * object and keep its memoisation (spec/14 § Transcript render cost).
 */
export function buildTrackNav(
  branches: ChatBranch[],
  activeBranchId: string,
): Map<number, TrackNav> {
  const byId = new Map(branches.map((b) => [b.branchId, b]));
  // The active branch and every ancestor of it — the path through the graph.
  // Deepest-first: the active branch, then its parent, then its grandparent…
  const activePath: string[] = [];
  let cursor: string | null = activeBranchId;
  while (cursor !== null && !activePath.includes(cursor)) {
    activePath.push(cursor);
    cursor = byId.get(cursor)?.parentBranchId ?? null;
  }

  const bySeq = new Map<number, string[]>();
  for (const b of branches) {
    // spec/14 § Side threads panel — a side thread is never a track to
    // SWITCH to (it never becomes active, spec/04 § Branching), so it gets
    // its own marker (§ Side threads panel — "IN THE MAIN CHAT"), not a slot
    // in the edit-fork `‹ n/m ›` switcher.
    if (b.forkFromSeq === null || b.parentBranchId === null || b.sideThread) continue;
    const tracks = bySeq.get(b.forkFromSeq) ?? [b.parentBranchId];
    tracks.push(b.branchId);
    bySeq.set(b.forkFromSeq, tracks);
  }

  const out = new Map<number, TrackNav>();
  for (const [seq, tracks] of bySeq) {
    // The parent track is an ancestor of every fork made here, so it matches the
    // active path even when a FORK is the one being viewed. Resolve deepest-first
    // so the active track is the specific one on screen, not its ancestor.
    const activeId = activePath.find((id) => tracks.includes(id));
    const index = activeId === undefined ? -1 : tracks.indexOf(activeId);
    // A fork point on a track the user isn't currently on has no active member;
    // it isn't rendered (its turn isn't in this transcript either).
    if (index < 0) continue;
    out.set(seq, {
      index,
      total: tracks.length,
      prevBranchId: index > 0 ? (tracks[index - 1] ?? null) : null,
      nextBranchId: index < tracks.length - 1 ? (tracks[index + 1] ?? null) : null,
    });
  }
  return out;
}

/**
 * An edit fork logs its replacement turn under a fresh seq, so the turn on
 * screen is not at the fork point's own seq (that one belongs to the track it
 * replaced). Move each fork point's switcher onto the replacement it produced:
 * walking the active path from the root, the replacement of the fork made at
 * `S` is the first user turn in `[S, S')`, where `S'` is the next fork down the
 * path (the deeper fork's cut-off). A replacement a deeper fork has itself
 * replaced is not on screen, so it gets no switcher.
 */
export function placeTrackNav(
  nav: Map<number, TrackNav>,
  branches: ChatBranch[],
  activeBranchId: string,
  timeline: readonly ChatEventEntry[],
): Map<number, TrackNav> {
  const byId = new Map(branches.map((b) => [b.branchId, b]));
  const forks: number[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(activeBranchId);
  while (cursor && !seen.has(cursor.branchId)) {
    seen.add(cursor.branchId);
    if (cursor.forkFromSeq !== null && !cursor.sideThread) forks.unshift(cursor.forkFromSeq);
    cursor = cursor.parentBranchId === null ? undefined : byId.get(cursor.parentBranchId);
  }
  const out = new Map(nav);
  forks.forEach((from, i) => {
    const to = forks[i + 1] ?? Number.POSITIVE_INFINITY;
    const replacement = timeline.find(
      (e) => e.kind === 'message' && e.role === 'user' && e.seq >= from && e.seq < to,
    );
    const here = nav.get(from);
    if (replacement && here && !out.has(replacement.seq)) out.set(replacement.seq, here);
  });
  return out;
}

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
      if (!call || paging.hidden.has(k) || !isViewFileCall(call)) continue;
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

// spec/14 ## Main chat panel — "Transcript render cost is O(changed), not
// O(transcript)". One transcript entry = one memoised render unit. The store
// keeps the object identity of every entry an event did NOT touch, so with
// stable callbacks from ChatRoute a streaming delta (one per token) re-renders
// exactly the one entry that changed instead of the whole conversation. Without
// this the chat page gets slower the longer it runs — the user's "Chat page slow".
/** The seqs of every agent message drawn inside a hand-off's row. */
export function answerSeqsOf(handoffs: Record<number, VoiceHandoffView>): Set<number> {
  const seqs = new Set<number>();
  for (const h of Object.values(handoffs)) for (const seq of h.answerSeqs ?? []) seqs.add(seq);
  return seqs;
}

const EMPTY_HANDOFFS: Record<number, VoiceHandoffView> = {};

/**
 * Where entry `i` sits in a run of consecutive "<host> was offline" lines for the
 * same host: whether it is the run's last, and the one line that covers the run.
 * Null when `i` is not in a run of two or more.
 */
function hostOfflineRun(
  timeline: readonly ChatEventEntry[],
  i: number,
): { isLast: boolean; hostName: string; span: string } | null {
  const parse = (e: ChatEventEntry | undefined) =>
    e && e.kind === 'message' && e.role === 'system' ? hostOfflineSpan(e, formatClock) : null;
  const here = parse(timeline[i]);
  if (!here) return null;
  let start = i;
  while (parse(timeline[start - 1])?.hostName === here.hostName) start--;
  let end = i;
  while (parse(timeline[end + 1])?.hostName === here.hostName) end++;
  if (start === end) return null;
  return {
    isLast: i === end,
    hostName: here.hostName,
    span: `${parse(timeline[start])!.from} to ${parse(timeline[end])!.to}`,
  };
}

const TimelineEntry = memo(function TimelineEntry({
  entry,
  chatId,
  isJobTrigger,
  handoff,
  queuePos,
  queueScope,
  onPromoteHover,
  hostOnline,
  onPermission,
  onApproveAll,
  onQuestionAnswer,
  onQuestionAnswerAndSnooze,
  onQuestionCancel,
  onQuestionActivity,
  onUnqueue,
  onPromote,
  queuedDraft,
  onQueuedDraft,
  onEditQueued,
  onRetryDelivery,
  onRetryTurn,
  onContinueTurn,
  onContinueInterrupted,
  onEditTurn,
  branchPoint,
  editAnchor,
  onSwitchTrack,
  tracks,
  attemptPageable,
  attemptAt,
  onAttemptAt,
}: {
  entry: ChatEventEntry;
  chatId: string;
  /** spec/04 § Forking — whether an edit or a side thread here would fork. */
  branchPoint?: { edit: boolean; side: boolean } | undefined;
  /** spec/12 § Continue — set on the newest interruption line of an Interrupted chat. */
  onContinueInterrupted?(): void;
  /** spec/08 § Action — this is the job-spawned chat's trigger turn (see `firstUserSeq` above). */
  isJobTrigger?: boolean;
  /** spec/14 § Hand-off rows — where the voice hand-off this entry is stands. */
  handoff?: VoiceHandoffView | undefined;
  /** 1-based place in the queued block; set only on a queued entry. */
  queuePos?: number;
  /** While a ↑ is hovered: `send` = goes with it, `stay` = stays queued. */
  queueScope?: 'send' | 'stay';
  onPromoteHover?(localId: string | null): void;
  hostOnline?: boolean;
  onPermission(
    requestId: string,
    approve: boolean,
    answers?: Record<string, string>,
    sessionAllow?: boolean,
    reason?: string,
  ): void;
  onApproveAll(): void;
  /** spec/14 § Question prompts — the user's `AskUserQuestion` selections. */
  onQuestionAnswer(requestId: string, answers: Record<string, string>): void;
  /** Only when the chat woke from a snooze to ask: answer, then snooze it again. */
  onQuestionAnswerAndSnooze?(requestId: string, answers: Record<string, string>): void;
  onQuestionCancel(requestId: string): void;
  onQuestionActivity(): void;
  onUnqueue?(localId: string): void;
  onPromote?(localId: string): void;
  /**
   * spec/04 ## Message queueing § Edit — the text in this queued message's
   * open editor; absent while it is closed. Owned by `ChatRoute`.
   */
  queuedDraft?: string;
  /** Open (text), update (text) or close (null) this queued message's editor. */
  onQueuedDraft?(localId: string, text: string | null): void;
  /** Save a queued message's edit (`chat.edit_queued_request`). */
  onEditQueued?(entry: ChatEventEntry, text: string): void;
  onRetryDelivery?(localId: string): void;
  /** spec/12 — retry a `turnFailed` message (a brand new turn, not a re-send). */
  onRetryTurn?(entry: ChatEventEntry): void;
  /** spec/14 § Running-turn controls — nudge a `turnStopped` chat onward with a fresh turn. */
  onContinueTurn?(): void;
  /** spec/04 § Branching — edit this user turn, forking a new track from it. */
  onEditTurn?(seq: number, text: string): void;
  /** This turn is the one being edited in the main composer (spec/04 § Branching). */
  editAnchor?: boolean;
  onSwitchTrack?(branchId: string): void;
  /** Set when this turn is a fork point with more than one track. */
  tracks?: TrackNav;
  /** An attempt of this re-sent turn has replies or a failure to page to. */
  attemptPageable?: boolean;
  /** The attempt the pager is parked on; absent = the last. */
  attemptAt?: number;
  onAttemptAt?(seq: number, idx: number, lastSeq: number): void;
}): JSX.Element {
  // spec/14 § Background task completions — a completion notice reported by the
  // layer underneath is its own entry, not a system message the reader has to
  // decode. A system message that is not one falls through to the ordinary
  // message render below.
  if (entry.kind === 'message' && entry.role === 'system') {
    // spec/02 § Per-turn process / warm sessions — a reply Claude Code wrote
    // itself, not the agent. A muted line that says whose words they are.
    if (entry.synthetic) return <SyntheticNoticeLine entry={entry} />;
    // spec/12 § Chat status — the quiet line the record keeps of a host's absence.
    const away = hostOfflineSpan(entry, formatClock);
    if (away) {
      return (
        <div className="host-line" data-testid="host-line">
          <span>{away.hostName} was offline</span>
          <span className="mono">{`${away.from} to ${away.to}`}</span>
        </div>
      );
    }
    // spec/12 § Continue — where a turn was cut off because its machine went
    // down, with Continue on every surface while the chat is Interrupted.
    if (entry.content === INTERRUPTION_LINE) {
      return (
        <div className="delivery-status interrupted turn-stop-marker" data-testid="turn-cut-off">
          <span>Turn interrupted</span>
          {onContinueInterrupted ? (
            <button
              type="button"
              className="delivery-retry"
              data-testid="turn-cut-off-continue"
              onClick={() => onContinueInterrupted()}
            >
              Continue
            </button>
          ) : null}
        </div>
      );
    }
    // spec/10 § Backend credentials — a turn that moved to another account is
    // a status note, the same quiet line as a call's cost.
    if (entry.accountSwitch) {
      return (
        <div className="call-summary-line" data-testid="account-switch">
          {entry.content ?? ''}
        </div>
      );
    }
    // spec/07 § Call cost — the one quiet line a finished call leaves.
    if ((entry.content ?? '').startsWith('[call] ')) {
      const reply = parseCallReply((entry.content ?? '').slice('[call] '.length));
      if (reply) return <CallReplyCard reply={reply} />;
      return (
        <div className="call-summary-line" data-testid="call-summary">
          {(entry.content ?? '').slice('[call] '.length)}
        </div>
      );
    }
    const notice = parseBackgroundTaskNotice(entry.content ?? '');
    if (notice) return <BackgroundTaskEntry notice={notice} />;
    // spec/04 § Goals — a goal resolving met/impossible marks the transcript
    // with a quiet system-role row rather than a new agent turn (there is
    // none to tag — see `goalTrigger` below for the `not_met` case, which IS one).
    const goalOutcome = parseGoalOutcome(entry.content ?? '');
    if (goalOutcome) return <GoalOutcomeLine outcome={goalOutcome} />;
    const goalAppeal = parseGoalAppeal(entry.content ?? '');
    if (goalAppeal) return <GoalAppealLine appeal={goalAppeal} />;
  }
  // spec/14 § Background task completions — the same completion, but arriving
  // still wrapped in its raw block because the host only lifts it on the live
  // path (spec/02). Nobody typed it and none of its plumbing is worth reading,
  // so it gets the quiet-line-with-disclosure treatment rather than a user
  // bubble. Checked before the job-trigger branch: a notification is what it is
  // even when it lands as a job chat's first user turn.
  if (
    entry.kind === 'message' &&
    entry.role === 'user' &&
    hasTaskNotification(entry.content ?? '')
  ) {
    return <RawBackgroundTaskLine entry={entry} />;
  }
  // spec/14 § Job trigger turn — a job's trigger prompt/payload (spec/08 §
  // Action) is transcript furniture like a compaction boundary, not a message
  // the user wrote: one quiet line, click to expand, instead of a full user bubble.
  // `isJobTrigger` catches only the chat's unambiguous FIRST turn (the
  // `spawn` action's own prompt, which carries no per-message signal of its
  // own — see `firstUserSeq` above); `entry.jobTrigger` catches every OTHER
  // turn a job fired in (a `continue`/`message` action's later fire), which
  // the host flags from that turn's own `chat.input.source.kind === 'job'`.
  if (entry.kind === 'message' && entry.role === 'user' && (isJobTrigger || entry.jobTrigger)) {
    return <JobTriggerLine entry={entry} />;
  }
  // spec/20-hooks.md § On the agent's response, spec/14 § Agent-response
  // hooks — a `block` resubmit the host fired is transcript furniture like
  // a job trigger turn, not a message the user wrote. Unlike the job trigger's
  // generic label, this one names the blocking hook(s) — the row's content
  // IS the hook's own analysis (spec/20-hooks.md: "no invisible injection"),
  // so showing it collapsed-by-default rather than as a full bubble is the
  // only difference from an ordinary turn.
  // spec/14 § Main chat panel — Hand-off rows: what the call's voice agent asked
  // the chat's agent, with its answer inside. Not the user's words (those are
  // their own bubble above).
  if (entry.kind === 'message' && entry.role === 'user' && entry.voiceHandoff) {
    return (
      <VoiceHandoffRow
        request={stripVoiceTag(entry.content ?? '')}
        handoff={handoff}
        at={entry.messageAt ?? entry.at}
      />
    );
  }
  // Another chat's `patch_send_to` landing here: "From <chat>", opening it.
  if (entry.kind === 'message' && entry.role === 'user') {
    const send = parseChatSend(entry.content ?? '');
    if (send) return <FromChatCard send={send} />;
  }
  // spec/04 § Send back — a side thread's conclusion arriving on this track.
  if (entry.kind === 'message' && entry.role === 'system' && entry.branchSendBack) {
    const from = entry.branchSendBack.fromBranchName ?? 'a side thread';
    const prefix = `From ${from}: `;
    const text = (entry.content ?? '').startsWith(prefix)
      ? (entry.content ?? '').slice(prefix.length)
      : (entry.content ?? '');
    return <AgentMessageCard direction="from" name={from} text={text} testid="branch-send-back" />;
  }
  // A background `patch_agent` finishing: the host delivers its reply as a
  // machine turn, but nobody typed it, so it is a quiet system row (queued or
  // not) — never a user bubble.
  if (entry.kind === 'message' && entry.role === 'user') {
    const agentReturn = parseAgentReturn(entry.content ?? '');
    if (agentReturn) return <AgentReturnLine agentReturn={agentReturn} />;
  }
  // Anything else the host started on its own (self-wake, sweep nudge, todo
  // advancing) is system input too, not a user bubble.
  if (entry.kind === 'message' && entry.role === 'user' && entry.origin === 'machine') {
    return <JobTriggerLine entry={entry} />;
  }
  if (entry.kind === 'message' && entry.role === 'user' && entry.hookTrigger) {
    return <HookTriggerLine entry={entry} />;
  }
  // spec/04 § Goals — a `not_met` resubmit, the same quiet-furniture
  // treatment as a hook's `block` (it IS one, functionally): the row's
  // content is the evaluator's own reason, verbatim.
  if (entry.kind === 'message' && entry.role === 'user' && entry.goalTrigger) {
    return <GoalTriggerLine entry={entry} />;
  }
  if (entry.kind === 'message') {
    return (
      <MessageEntry
        entry={entry}
        chatId={chatId}
        {...(queuePos !== undefined ? { queuePos } : {})}
        {...(queueScope ? { queueScope } : {})}
        {...(onPromoteHover ? { onPromoteHover } : {})}
        {...(hostOnline !== undefined ? { hostOnline } : {})}
        {...(onUnqueue ? { onUnqueue } : {})}
        {...(onPromote ? { onPromote } : {})}
        {...(queuedDraft !== undefined ? { queuedDraft } : {})}
        {...(onQueuedDraft ? { onQueuedDraft } : {})}
        {...(onEditQueued ? { onEditQueued } : {})}
        {...(onRetryDelivery ? { onRetryDelivery } : {})}
        {...(onRetryTurn ? { onRetryTurn } : {})}
        {...(onContinueTurn ? { onContinueTurn } : {})}
        {...(onEditTurn ? { onEditTurn } : {})}
        {...(branchPoint ? { branchPoint } : {})}
        {...(editAnchor ? { editAnchor } : {})}
        {...(onSwitchTrack ? { onSwitchTrack } : {})}
        {...(tracks ? { tracks } : {})}
        {...(attemptPageable ? { attemptPageable } : {})}
        {...(attemptAt !== undefined ? { attemptAt } : {})}
        {...(onAttemptAt ? { onAttemptAt } : {})}
      />
    );
  }
  if (entry.kind === 'tool_call') {
    return <ToolCall entry={entry} chatId={chatId} />;
  }
  if (entry.kind === 'artifact') {
    return <ArtifactCard entry={entry} chatId={chatId} />;
  }
  if (entry.kind === 'compaction') {
    return <CompactionLine entry={entry} />;
  }
  if (entry.kind === 'permission_mode') {
    return <PermissionModeLine entry={entry} />;
  }
  if (entry.kind === 'note') {
    return (
      <div className="system-context-group" data-testid="note-entry">
        <ToolDisclosure
          testid="note"
          variant="system-context"
          summary={entry.noteLabel ?? 'Note'}
          detail={<SystemContextText text={entry.content ?? ''} />}
        />
      </div>
    );
  }
  if (entry.kind === 'handoff') {
    return (
      <div className="mode-change" data-testid="handoff-divider">
        <span className="mode-change-label">{entry.content ?? ''}</span>
      </div>
    );
  }
  if (entry.kind === 'handoff_link') {
    return <HandoffLinkLine entry={entry} />;
  }
  if (entry.kind === 'session_gone') {
    return <SessionGoneLine entry={entry} chatId={chatId} />;
  }
  // (attachments render inline within the message branch above)
  if (entry.kind === 'tool_result') {
    return <ToolResult entry={entry} />;
  }
  if (entry.kind === 'permission') {
    // spec/14 § Question prompts — the agent asking the user to choose is not
    // an approval, and gets the question card instead of Approve/Deny.
    if (entry.tool === ASK_USER_QUESTION) {
      return (
        <QuestionCard
          entry={entry}
          onAnswer={onQuestionAnswer}
          onAnswerAndSnooze={onQuestionAnswerAndSnooze}
          onCancel={onQuestionCancel}
          onActivity={onQuestionActivity}
        />
      );
    }
    return (
      <PermissionCard
        entry={entry}
        chatId={chatId}
        onPermission={onPermission}
        onApproveAll={onApproveAll}
      />
    );
  }
  if (entry.kind === 'error') {
    // A failed turn, rendered in the transcript where the missing reply is
    // (spec/12 § No fallbacks). The code sits alongside the message because
    // `sdk_error` is the half that makes a report actionable.
    return (
      <div className="turn-error" role="alert" data-testid="turn-error">
        <span className="turn-error-body">{presentFailure(entry.content ?? '')}</span>
        {entry.errorCode === 'chatgpt_login_required' ? (
          <Link className="turn-error-action" to={CONNECT_PATH} data-testid="turn-error-sign-in">
            Sign in
          </Link>
        ) : entry.errorCode !== undefined && entry.errorCode !== 'sdk_error' ? (
          <code className="turn-error-code">{entry.errorCode}</code>
        ) : null}
      </div>
    );
  }
  return <div className="system">{entry.content}</div>;
});

/**
 * A background task the agent layer has finished (spec/14 § Background task
 * completions). The badge is what marks it as coming from the layer underneath
 * rather than from the conversation — without it the line reads as something
 * Patch itself said.
 */
function BackgroundTaskEntry({ notice }: { notice: BackgroundTaskNotice }): JSX.Element {
  const meta = [
    notice.kind,
    notice.status,
    ...(notice.exitCode === null ? [] : [`exit ${notice.exitCode}`]),
  ].join(' · ');
  return (
    <div className="bg-task" data-testid="bg-task">
      <span className="bg-task-badge" data-testid="bg-task-badge" title="Claude Code">
        <ClaudeMark />
      </span>
      <span className="bg-task-title" data-testid="bg-task-title">
        {notice.description}
      </span>
      <span className="bg-task-meta">{meta}</span>
    </div>
  );
}

/**
 * A background task completion the surface received as a raw
 * `<task-notification>` user turn (spec/14 § Background task completions). One
 * line: Claude's mark, the block's own summary sentence, and a chevron onto the
 * block itself. A block with no summary reads as a bare `Background task` — the
 * sentence is the block's to give, not ours to invent.
 */
function RawBackgroundTaskLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const content = entry.content ?? '';
  return (
    <ToolDisclosure
      testid="bg-task-notice"
      variant="trigger bg-task-line"
      summary={taskNotificationSummary(content) ?? 'Background task'}
      badge={
        <span className="bg-task-badge" data-testid="bg-task-notice-badge" title="Claude Code">
          <ClaudeMark />
        </span>
      }
      detail={<code>{content}</code>}
    />
  );
}

/** Claude's burst mark, drawn so the badge needs no image asset. */
function ClaudeMark(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" aria-label="Claude Code" role="img">
      <g stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" transform="translate(12 12)">
        {[0, 36, 72, 108, 144].map((deg) => (
          <line key={deg} x1="0" y1="-8.5" x2="0" y2="8.5" transform={`rotate(${deg})`} />
        ))}
      </g>
    </svg>
  );
}

// spec/14 § Messages — Long user messages collapse (accordion). Line/char
// thresholds, whichever comes first: a long paste is usually many short
// lines (a list, a log, a stack trace) OR one dense block, so either signal
// alone must trigger the collapse.
const LONG_MESSAGE_LINE_THRESHOLD = 8;
const LONG_MESSAGE_CHAR_THRESHOLD = 600;

/**
 * A message's markdown. In a sent user message a `/skill` links to its
 * SKILL.md; the skills query only runs for a message that has a `/word` in it,
 * so ordinary messages cost nothing.
 */
function MessageMarkdown({
  role,
  chatId,
  content,
  streaming,
}: {
  role: string | undefined;
  chatId: string;
  content: string;
  streaming: boolean;
}): JSX.Element {
  if (role === 'user' && /(^|\s)\/[A-Za-z]/.test(content)) {
    return <UserSkillMarkdown chatId={chatId} content={content} streaming={streaming} />;
  }
  return <Markdown content={content} streaming={streaming} />;
}

function UserSkillMarkdown({
  chatId,
  content,
  streaming,
}: {
  chatId: string;
  content: string;
  streaming: boolean;
}): JSX.Element {
  const folder = useChatStore((st) => st.chats[chatId]?.folder ?? '');
  const hostId = useChatStore((st) => st.chats[chatId]?.hostId ?? '');
  const { data } = useQuery({
    queryKey: ['skills', folder, hostId],
    queryFn: () => api.skills(folder, hostId),
    enabled: folder.trim() !== '' && hostId.trim() !== '',
  });
  const linked = data ? linkSkillTokens(content, new Set(data.skills ?? [])) : content;
  return (
    <SkillRefChatContext.Provider value={chatId}>
      <Markdown content={linked} streaming={streaming} />
    </SkillRefChatContext.Provider>
  );
}

/**
 * One message turn. Split out of `TimelineEntry` because a USER turn is
 * EDITABLE (spec/04 § Branching) and therefore holds state — hooks can't live
 * behind `TimelineEntry`'s kind branches.
 */
function MessageEntry({
  entry,
  chatId,
  queuePos,
  queueScope,
  onPromoteHover,
  hostOnline,
  onUnqueue,
  onPromote,
  queuedDraft,
  onQueuedDraft,
  onEditQueued,
  onRetryDelivery,
  onRetryTurn,
  onContinueTurn,
  onEditTurn,
  branchPoint,
  editAnchor,
  onSwitchTrack,
  tracks,
  attemptPageable,
  attemptAt,
  onAttemptAt,
}: {
  entry: ChatEventEntry;
  chatId: string;
  /** 1-based place in the queued block; set only on a queued entry. */
  queuePos?: number;
  queueScope?: 'send' | 'stay';
  onPromoteHover?(localId: string | null): void;
  hostOnline?: boolean;
  onUnqueue?(localId: string): void;
  onPromote?(localId: string): void;
  /**
   * spec/04 ## Message queueing § Edit — the text in this queued message's
   * open editor; absent while it is closed. Owned by `ChatRoute`.
   */
  queuedDraft?: string;
  /** Open (text), update (text) or close (null) this queued message's editor. */
  onQueuedDraft?(localId: string, text: string | null): void;
  /** Save a queued message's edit (`chat.edit_queued_request`). */
  onEditQueued?(entry: ChatEventEntry, text: string): void;
  onRetryDelivery?(localId: string): void;
  onRetryTurn?(entry: ChatEventEntry): void;
  /** spec/14 § Running-turn controls — nudge a `turnStopped` chat onward with a fresh turn. */
  onContinueTurn?(): void;
  /** spec/04 § Forking — whether an edit or a side thread here would fork. */
  branchPoint?: { edit: boolean; side: boolean };
  onEditTurn?(seq: number, text: string): void;
  /** This turn is the one being edited in the main composer (spec/04 § Branching). */
  editAnchor?: boolean;
  onSwitchTrack?(branchId: string): void;
  tracks?: TrackNav;
  /** An attempt of this re-sent turn has replies or a failure to page to. */
  attemptPageable?: boolean;
  /** The attempt the pager is parked on; absent = the last. */
  attemptAt?: number;
  onAttemptAt?(seq: number, idx: number, lastSeq: number): void;
}): JSX.Element {
  // spec/04 ## Message queueing — a queued entry on a chat paused for credit
  // says so. Selected as a primitive so the selector never returns a fresh object.
  const pauseKey = useChatStore((s) => {
    const p = entry.queued ? creditPause(s.chats[chatId] ?? {}) : null;
    return p === null ? undefined : JSON.stringify(p);
  });
  const pause = useMemo(
    () => (pauseKey === undefined ? null : (JSON.parse(pauseKey) as CreditPause)),
    [pauseKey],
  );
  const chip = queueChip({ position: queuePos ?? 1, delivery: entry.delivery, pause });
  // spec/14 § Side threads panel TRIGGER — hover button + right-click "Open
  // side thread" on ANY message, user or agent.
  const sideThreadMenu = useContextMenu();
  const navigate = useNavigate();
  // What "Send to new chat" carries: the selection made inside this message
  // when the menu was opened, else the whole message. Captured on open — by the
  // time an item is clicked the selection may be gone.
  const [menuSelection, setMenuSelection] = useState('');
  // Subscribe to the stable `branchGraphs[chatId]` reference (reassigned only
  // by `chat.branches`) and filter in a memo — a selector that returns a
  // fresh `.filter()` array every render never settles for
  // `useSyncExternalStore`, which re-renders forever comparing it to itself.
  const branchGraphHere = useChatStore((s) => s.branchGraphs[chatId]);
  const sideBranchesHere = useMemo(
    () =>
      (branchGraphHere?.branches ?? []).filter((b) => b.sideThread && b.forkFromSeq === entry.seq),
    [branchGraphHere, entry.seq],
  );
  // spec/04 ## Message queueing § Edit — a QUEUED message opens the same
  // editor, but its text lives in `ChatRoute` (see `queuedEdit` there), since
  // this row is re-keyed the moment the message starts running.
  const isQueuedEdit = entry.queued === true && entry.localId !== undefined && !!onQueuedDraft;
  const draft = isQueuedEdit ? (queuedDraft ?? null) : null;
  const editFolder = useChatStore((st) => st.chats[chatId]?.folder ?? '');
  const editHostId = useChatStore((st) => st.chats[chatId]?.hostId ?? null);
  const setDraft = (text: string | null): void => {
    if (isQueuedEdit) onQueuedDraft!(entry.localId!, text);
  };
  // A queued message's inline edit replaces its text in the queue; emptying it is
  // a remove, which `onEditQueued` decides. A settled turn is edited in the main
  // composer instead (spec/04 § Branching).
  function saveEdit(text: string): void {
    onEditQueued?.(entry, text.trim());
  }
  // spec/14 § Messages — Long user messages collapse (accordion). Plain React
  // state, not persisted: reopening the chat resets to collapsed, same as the
  // `draft` state on this component.
  const [expanded, setExpanded] = useState(false);
  // spec/12 § A turn is owed until it settles — which ATTEMPT of this turn the
  // `< >` pager is parked on. `null` means "the one that settled", which is the
  // last: a turn that recovered shows its recovered self at rest, and its
  // failed attempts only when the user walks back to them.
  // G2-d1: strip internal [[…]] control markers so they never render as
  // literal transcript text — they are turned into their UI affordance
  // (edit/permission card) elsewhere.
  const text = stripControlTokens(entry.content ?? '');
  // The text to RENDER, which is `text` except while it is still arriving: a
  // streaming bubble re-parses the whole message on every frame it changes, so
  // `useStreamingMarkdownText` holds the intermediate frames to a rate the
  // parse can afford (see its note — this is what stopped the window locking up
  // for as long as an agent was talking). Called here, above every conditional
  // return below, because it is a hook.
  const renderedText = useStreamingMarkdownText(text, entry.streaming === true);
  // A voice reply's words not yet said (still to be spoken, or never, after a cut).
  const unspoken = entry.voice && entry.unspoken ? entry.unspoken : undefined;
  // G2-d2: a message whose ENTIRE content was a control marker (e.g. the
  // user typed exactly `[[permission]]`) strips to empty. Rendering it would
  // produce a confusing blank labelled bubble with a role header and no body.
  // A still-streaming entry is kept (its text is arriving); a settled empty
  // message is intentionally omitted. spec/14: control tokens are "either
  // suppressed or transformed into their intended UI affordance". BUT an
  // image-only message (a pasted/attached image with no typed text) has empty
  // text yet MUST still render — otherwise the attachment vanishes with the
  // bubble (spec/14 § Composer — attachments render inline).
  const hasAttachments =
    (!!entry.attachments && entry.attachments.length > 0) ||
    (!!entry.localAttachments && entry.localAttachments.length > 0);
  // spec/14 § Messages — Long user messages collapse (accordion). Only a
  // SETTLED user turn qualifies: a still-streaming turn is actively growing,
  // so clamping arriving text would read as broken rather than tidy — it
  // re-evaluates once `entry.streaming` clears. Assistant replies are never
  // clamped; they already render unboxed at full reading measure.
  const isLongUserMessage =
    entry.role === 'user' &&
    !entry.streaming &&
    (text.split('\n').length > LONG_MESSAGE_LINE_THRESHOLD ||
      text.length > LONG_MESSAGE_CHAR_THRESHOLD);
  const collapsed = isLongUserMessage && !expanded;
  // spec/12 § A turn is owed until it settles — every run of THIS turn. A turn
  // run once has no list at all, which is almost all of them.
  const attempts = entry.attempts;
  const attemptCount = attempts?.length ?? 1;
  // The meta strip names where and on what the turn ran: the chat's host and model.
  // That is the chat's agent, so a line the voice spoke carries neither.
  const agentRanTurn = entry.role !== 'user' && entry.messageAt !== undefined && !entry.voice;
  const metaModel = useChatStore((st) => st.chats[chatId]?.model ?? null);
  const metaHost = usePresenceStore((st) => {
    const hostId = useChatStore.getState().chats[chatId]?.hostId ?? '';
    return (st.hosts[hostId]?.host?.hostName ?? hostId).trim();
  });
  // User: "< > to show the retries IF THERE IS FAILED CONTENT". A turn that went
  // round again with nothing to show for the earlier go gets the marker but no
  // pager — arrows onto an empty page are a control that does nothing.
  const pagedAttempts = attempts !== undefined && attemptPageable ? attempts : undefined;
  const attemptIdx = Math.min(attemptAt ?? attemptCount - 1, attemptCount - 1);
  const setAttemptAt = (idx: number): void =>
    onAttemptAt?.(entry.seq, idx, attempts?.[attemptCount - 1]?.seq ?? entry.seq);
  const shownAttempt = pagedAttempts?.[attemptIdx];
  // A voice note appears LIVE (the user, patch/todo.md): its bubble renders the
  // instant the user finishes speaking, before any transcript exists — so an
  // empty-content `transcribing` entry must NOT be dropped by the empty guard.
  if (
    text.length === 0 &&
    !entry.streaming &&
    !hasAttachments &&
    !entry.transcribing &&
    unspoken === undefined
  )
    return <></>;
  // spec/04 § Branching — only a SETTLED user turn is editable. A turn still
  // carrying a `localId` is the optimistic echo of something in flight: it has
  // no place in the transcript yet, so the host has no fork point for it and
  // offering the pencil would promise something it can't do (NO FALLBACK).
  const editable =
    entry.role === 'user' &&
    entry.localId === undefined &&
    !entry.queued &&
    !entry.transcribing &&
    !entry.streaming &&
    // Features follow the provider's declared capability (spec/02 § Provider
    // adapters), and the fork needs a provider id to fork at (spec/04 § Forking).
    branchPoint?.edit === true &&
    onEditTurn !== undefined;
  // spec/14 § Side threads panel TRIGGER — "Hovering any message (user or
  // agent)". Same settled-turn restriction as the edit pencil (above), minus
  // the user-only role check: a seq the host has no persisted record of yet
  // has no fork point to hang a side thread off (NO FALLBACK).
  const settledTurn =
    (entry.role === 'user' || entry.role === 'assistant') &&
    entry.localId === undefined &&
    !entry.queued &&
    !entry.transcribing &&
    !entry.streaming &&
    text.length > 0;
  // A side thread is a branch at a turn: offered only where the provider
  // declares it and the entry gives the fork a provider id (spec/04 § Side threads).
  const canSideThread = settledTurn && branchPoint?.side === true;
  // A settled turn can be retried from the hover button or the context menu —
  // same settled-turn rule as the side-thread trigger. A user turn is sent again
  // as a brand new turn (spec/12 § turn retry); an assistant reply re-runs the
  // user turn it answered.
  const canRetry = settledTurn && onRetryTurn !== undefined;
  // Copy needs only some text on a user or agent turn; unlike side thread and
  // retry it has no persisted-seq requirement, so a streaming reply can be copied.
  const canCopy =
    (entry.role === 'user' || entry.role === 'assistant') && !entry.transcribing && text.length > 0;
  const canRead = entry.role === 'assistant' && !entry.streaming && text.length > 0;
  const readKey = `${chatId}:${entry.seq}`;
  return (
    <div
      className={`msg msg-${entry.role}${entry.streaming ? ' streaming' : ''}${entry.queued ? ' queued' : ''}${entry.queued && queueScope ? ` scope-${queueScope}` : ''}${entry.queued && draft !== null ? ' queued-editing' : ''}${entry.deliveryPending || entry.upload ? ' sending' : ''}${entry.deliveryFailed || entry.turnFailed ? ' delivery-failed' : ''}${entry.transcribing ? ' transcribing' : ''}${entry.voice ? ' voice' : ''}${isLongUserMessage ? ' collapsible' : ''}${collapsed ? ' collapsed' : ''}${editable && draft === null ? ' has-edit' : ''}${editAnchor ? ' msg-edit-anchor' : ''}`}
      {...(settledTurn
        ? {
            onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => {
              // A link keeps the platform's own menu (Copy Link Address, Open Link in
              // Patch/Browser): this menu's Copy would take the whole message.
              if ((e.target as Element).closest?.('a[href]')) return;
              setMenuSelection(selectionWithin(e.currentTarget));
              sideThreadMenu.openAt(e);
            },
          }
        : {})}
      data-testid="msg"
      data-seq={entry.seq}
      data-message-at={entry.messageAt}
      data-streaming={entry.streaming ? 'true' : undefined}
      data-queued={entry.queued ? 'true' : undefined}
      data-paused={entry.queued && pause ? 'true' : undefined}
      data-queue-scope={entry.queued ? queueScope : undefined}
      data-delivery-pending={entry.deliveryPending ? 'true' : undefined}
      data-waiting={entry.deliveryPending && !entry.queued && !hostOnline ? 'true' : undefined}
      data-delivery-failed={entry.deliveryFailed ? 'true' : undefined}
      data-turn-failed={entry.turnFailed ? 'true' : undefined}
      data-transcribing={entry.transcribing ? 'true' : undefined}
    >
      {/* Live voice-note placeholder: the bubble is up while the clip is still
          being transcribed. An animated mic + "Transcribing…" reads as live
          feedback; it is replaced in place by the recognised text. */}
      {entry.transcribing ? (
        <div className="content transcribing" data-testid="msg-transcribing" aria-live="polite">
          <Mic size={14} aria-hidden="true" />
          <span className="transcribing-label">Transcribing…</span>
        </div>
      ) : null}
      {/* B1 (DESKTOP-REVIEW): don't render the text bubble when there's no
          text — an image-only message would otherwise show an empty
          accent-tint bubble. A still-streaming turn keeps the bubble (its
          caret + arriving text belong there). */}
      {/* spec/04 § Branching — editing a turn opens it in place. Saving forks a
          new track from it; cancelling puts the turn back untouched. */}
      {draft !== null ? (
        <Composer
          chatId={chatId}
          hostId={editHostId}
          folder={editFolder}
          initialValue={draft}
          onValueChange={setDraft}
          onSend={() => {
            throw new Error('an edit composer does not send');
          }}
          edit={{
            onSave: saveEdit,
            onCancel: () => setDraft(null),
            allowEmpty: isQueuedEdit,
          }}
        />
      ) : text.length > 0 || entry.streaming || unspoken !== undefined ? (
        <>
          <div className={entry.voice ? 'msg-voice-row' : 'msg-content-row'}>
            {entry.voice ? <CallMark /> : null}
            <div
              className={`content md${collapsed ? ' clamped' : ''}${isQueuedEdit ? ' queued-editable' : ''}${unspoken !== undefined ? ' has-unspoken' : ''}`}
              data-testid="msg-content"
              // spec/04 ## Message queueing § Edit — clicking a queued message's
              // text opens it for editing in place.
              {...(isQueuedEdit
                ? {
                    role: 'button',
                    tabIndex: 0,
                    title: 'Edit',
                    onClick: () => setDraft(entry.content ?? ''),
                    onKeyDown: (e: React.KeyboardEvent) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      setDraft(entry.content ?? '');
                    },
                  }
                : {})}
            >
              {text.length > 0 ? (
                <MessageMarkdown
                  role={entry.role}
                  chatId={chatId}
                  content={renderedText}
                  streaming={entry.streaming === true}
                />
              ) : null}
              {unspoken !== undefined ? (
                <span className="msg-unspoken" data-testid="msg-unspoken">
                  {unspoken}
                </span>
              ) : null}
              {entry.streaming ? <span className="stream-caret" aria-hidden="true" /> : null}
            </div>
          </div>
          {entry.role === 'assistant' && !entry.streaming ? (
            <MeetingEditChips chatId={chatId} seq={entry.seq} messageAt={entry.messageAt} />
          ) : null}
          {/* spec/14 § Messages — Long user messages collapse (accordion).
              Icon-only, no label — the content itself (truncated or not) is
              the summary, unlike `ToolDisclosure`'s one-line stand-in text. */}
          {isLongUserMessage ? (
            <button
              type="button"
              className="msg-collapse-toggle"
              data-testid="msg-collapse-toggle"
              aria-expanded={expanded}
              aria-label={expanded ? 'collapse message' : 'expand message'}
              title={expanded ? 'Collapse message' : 'Expand message'}
              onClick={() => setExpanded((v) => !v)}
            >
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          ) : null}
        </>
      ) : null}
      {editable && draft === null ? (
        <button
          type="button"
          className="msg-edit"
          data-testid="msg-edit"
          aria-label="edit this message"
          title="Edit"
          onClick={() => onEditTurn!(entry.seq, entry.content ?? '')}
        >
          <Pencil size={14} aria-hidden="true" />
        </button>
      ) : null}
      {/* spec/04 § Branching — this turn is a fork point: switch tracks. */}
      {tracks && tracks.total > 1 ? (
        <div className="track-switcher" data-testid="track-switcher">
          <button
            type="button"
            className="track-prev"
            data-testid="track-prev"
            aria-label="previous track"
            disabled={tracks.prevBranchId === null}
            onClick={() => tracks.prevBranchId && onSwitchTrack?.(tracks.prevBranchId)}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <span className="track-count" data-testid="track-count">
            {tracks.index + 1}/{tracks.total}
          </span>
          <button
            type="button"
            className="track-next"
            data-testid="track-next"
            aria-label="next track"
            disabled={tracks.nextBranchId === null}
            onClick={() => tracks.nextBranchId && onSwitchTrack?.(tracks.nextBranchId)}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {/* spec/12 § A turn is owed until it settles — page the ATTEMPTS of this
          one turn. The SAME control as the track switcher above, deliberately:
          Tom asked for "< >", and a second, differently-shaped pager for the
          same gesture would be a new thing to learn. Arrows and a count, no
          explanatory copy (spec/14 § Branching). Only drawn when a superseded
          attempt has failed content to walk back to. */}
      {pagedAttempts ? (
        <div className="track-switcher" data-testid="attempt-switcher">
          <button
            type="button"
            className="track-prev"
            data-testid="attempt-prev"
            aria-label="previous attempt"
            disabled={attemptIdx === 0}
            onClick={() => setAttemptAt(Math.max(0, attemptIdx - 1))}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <span className="track-count" data-testid="attempt-count">
            {attemptIdx + 1}/{pagedAttempts.length}
          </span>
          <button
            type="button"
            className="track-next"
            data-testid="attempt-next"
            aria-label="next attempt"
            disabled={attemptIdx === pagedAttempts.length - 1}
            onClick={() => setAttemptAt(Math.min(pagedAttempts.length - 1, attemptIdx + 1))}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {/* The failed content of the attempt the pager is parked on. Only a
          SUPERSEDED attempt has any — the settled one is what the transcript
          around this bubble already is. */}
      {shownAttempt?.error !== undefined ? (
        <div className="attempt-error" role="status" data-testid="attempt-error">
          <span className="attempt-error-body">{shownAttempt.error}</span>
          {shownAttempt.errorCode !== undefined ? (
            <code className="turn-error-code">{shownAttempt.errorCode}</code>
          ) : null}
        </div>
      ) : null}
      {/* A turn sent from this browser draws its files from the local copies
          (spec/15 § Composer → Attachments) — they are on screen before any
          upload lands. */}
      {entry.localAttachments && entry.localAttachments.length > 0 ? (
        <MessageAttachments
          chatId={chatId}
          attachments={entry.localAttachments}
          {...(entry.attachments ? { refs: entry.attachments } : {})}
        />
      ) : entry.attachments && entry.attachments.length > 0 ? (
        <MessageAttachments chatId={chatId} attachments={entry.attachments} />
      ) : null}
      {/* spec/04 ## Message queueing: a parked turn shows a chip saying when it
          goes in (Queued, titled with the event that releases
          it), a promote (↑) affordance that interrupts the running turn so
          the queue starts draining now (it does not reorder the queue), and a
          remove (×) that cancels it. The ↑ is always visible (spec/14 §
          Running-turn controls) — it is the queued message's most useful
          control and must not depend on discovering hover. It is the only
          thing on a queued message that interrupts: sending never does, and
          nothing interrupts on a timer (spec/04 § Message queueing). */}
      {entry.queued ? (
        <div
          className="queued-tools"
          data-testid="queued-tools"
          data-tone={chip.tone}
          role="group"
          aria-label={chip.text}
          title={chip.title}
        >
          {entry.localId && onPromote ? (
            <button
              type="button"
              className="queued-icon queued-promote"
              data-testid="queued-promote"
              aria-label={QUEUE_PROMOTE_LABEL}
              title={QUEUE_PROMOTE_LABEL}
              onClick={() => onPromote(entry.localId!)}
              onMouseEnter={() => onPromoteHover?.(entry.localId!)}
              onMouseLeave={() => onPromoteHover?.(null)}
              onFocus={() => onPromoteHover?.(entry.localId!)}
              onBlur={() => onPromoteHover?.(null)}
            >
              <ArrowUp size={16} aria-hidden="true" />
            </button>
          ) : null}
          {isQueuedEdit && draft === null ? (
            <button
              type="button"
              className="queued-icon queued-edit"
              data-testid="queued-edit"
              aria-label={QUEUE_EDIT_LABEL}
              title={QUEUE_EDIT_LABEL}
              onClick={() => setDraft(entry.content ?? '')}
            >
              <Pencil size={15} aria-hidden="true" />
            </button>
          ) : null}
          {entry.localId && onUnqueue ? (
            <button
              type="button"
              className="queued-icon queued-remove"
              data-testid="queued-remove"
              aria-label={QUEUE_REMOVE_LABEL}
              title={QUEUE_REMOVE_LABEL}
              onClick={() => onUnqueue(entry.localId!)}
            >
              <CloseIcon />
            </button>
          ) : null}
        </div>
      ) : null}
      {/* spec/12 § Guaranteed input delivery — a distinct delivery-status line
          for an OUTGOING turn we haven't yet observed take effect. Kept
          separate from the type-ahead queue-position chip above, and worded
          differently on purpose (spec/04 ## Message queueing): when the daemon
          is offline the input waits on reconnection, not on the running turn,
          so it never reads as a queue place; otherwise it is simply in-flight
          ("Sending…"). A failed delivery offers a tap-to-retry, never a silent
          forever-spinner. */}
      {/* spec/15 § Composer → Attachments — before it is sent, a turn with
          attachments says how its uploads are going: `Uploading 1/3`, or `Not
          uploaded` with Retry and × (discard). */}
      {entry.upload && entry.localId ? (
        entry.upload.failed ? (
          <div className="delivery-status failed" data-testid="upload-failed">
            <span data-testid="upload-status">Not uploaded</span>
            <button
              type="button"
              className="delivery-retry"
              data-testid="upload-retry"
              onClick={() => retryUpload(chatId, entry.localId!)}
            >
              Retry
            </button>
            <button
              type="button"
              className="upload-discard"
              data-testid="upload-discard"
              aria-label="discard message"
              title="Discard"
              onClick={() => discardUpload(chatId, entry.localId!)}
            >
              <CloseIcon />
            </button>
          </div>
        ) : (
          <div className="delivery-status" data-testid="upload-status" role="status">
            {`Uploading ${entry.upload.done}/${entry.upload.total}`}
          </div>
        )
      ) : entry.deliveryFailed ? (
        <div className="delivery-status failed" data-testid="delivery-failed">
          <span>Not delivered.</span>
          {entry.localId && onRetryDelivery ? (
            <button
              type="button"
              className="delivery-retry"
              data-testid="delivery-retry"
              onClick={() => onRetryDelivery(entry.localId!)}
            >
              Tap to retry
            </button>
          ) : null}
        </div>
      ) : entry.turnFailed ? (
        // spec/12 — this turn WAS delivered and ran, then failed generically
        // partway through. Same treatment as an undelivered message (not a
        // separate error line): the failure reads as "this message needs
        // resending", regardless of which hop actually broke.
        <TurnFailedStatus entry={entry} onRetryTurn={onRetryTurn} onContinueTurn={onContinueTurn} />
      ) : entry.deliveryPending && !entry.queued ? (
        <div
          className="delivery-status pending"
          data-testid="delivery-pending"
          data-waiting={hostOnline ? undefined : 'true'}
          aria-live="polite"
        >
          <span
            className="delivery-pending-icon"
            data-testid="delivery-pending-icon"
            data-icon="clock"
          >
            <Clock size={12} strokeWidth={2.5} aria-hidden />
          </span>
          {hostOnline ? 'Sending…' : WAITING_BUBBLE_TEXT}
        </div>
      ) : null}
      {/* spec/14 § Messages — the per-message meta strip: facts ABOUT the turn
          rather than of it, hidden until the message is hovered or focused, the
          same reveal `.msg-edit` uses (and permanently visible where there is
          no hover, so it exists on the phone). Tom: "subtle marker on hover
          below chat with the rest of the stuff like time".

          The time this turn actually arrived sits FIRST (left-hand side of the
          strip) when known — `entry.messageAt`, sourced from the daemon's own
          `chat.message.createdAt`, never the store's `at` (the moment the
          FRAME arrived at this client, which is "now" on every replay). Absent
          entirely when the daemon/transcript carried no real time: showing
          nothing beats inventing one. The retry marker follows it.

          The message's own tools (side thread, copy, retry) sit in the same
          strip, first, so they reveal together with the time instead of
          hanging in the gutter. Tom: "put these chat tools next to the rest of
          the hover state below the chat, in line".

          Host and model follow the time on agent messages only: they are the
          chat's current ones, which says nothing about a message Tom typed. */}
      {canSideThread ||
      canCopy ||
      canRead ||
      canRetry ||
      entry.messageAt !== undefined ||
      attemptCount > 1 ||
      entry.midTurn === true ? (
        <div className="msg-meta" data-testid="msg-meta">
          {canSideThread || canCopy || canRead || canRetry ? (
            <span className="msg-tools" data-testid="msg-tools">
              {canSideThread ? (
                <button
                  type="button"
                  className="msg-side-thread"
                  data-testid="msg-side-thread-trigger"
                  aria-label="Open side thread"
                  title="Open side thread"
                  onClick={() => openSideThreadDraft(chatId, entry.seq, text)}
                >
                  <GitFork size={14} aria-hidden="true" />
                </button>
              ) : null}
              {canCopy ? <MessageCopyButton text={text} /> : null}
              {canRead ? <MessageReadButton readKey={readKey} text={text} /> : null}
              {canRetry ? (
                <button
                  type="button"
                  className="msg-retry"
                  data-testid="msg-retry-trigger"
                  aria-label="Retry"
                  title="Retry"
                  onClick={() => onRetryTurn(entry)}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                </button>
              ) : null}
            </span>
          ) : null}
          {entry.messageAt !== undefined ? (
            <span data-testid="msg-time">{formatMessageTime(entry.messageAt)}</span>
          ) : null}
          {entry.midTurn === true ? (
            <span data-testid="msg-meta-position">{midTurnPositionLabel(entry.midTurnStep)}</span>
          ) : null}
          {agentRanTurn && metaHost !== '' ? (
            <span data-testid="msg-meta-host">{metaHost}</span>
          ) : null}
          {agentRanTurn && metaModel ? <span data-testid="msg-meta-model">{metaModel}</span> : null}
          {attemptCount > 1 ? (
            <span data-testid="msg-meta-retries">{retriedLabel(attemptCount - 1)}</span>
          ) : null}
        </div>
      ) : null}
      {entry.systemContext && entry.systemContext.length > 0 ? (
        <SystemContextDisclosures items={entry.systemContext} />
      ) : null}
      {settledTurn ? (
        <ContextMenu
          anchor={sideThreadMenu.anchor}
          onClose={sideThreadMenu.close}
          label="Message actions"
          testId="msg-context-menu"
          items={[
            ...(canRetry
              ? [
                  {
                    id: 'retry',
                    label: 'Retry',
                    icon: <RotateCcw size={14} aria-hidden="true" />,
                    run: () => onRetryTurn(entry),
                  },
                ]
              : []),
            {
              id: 'copy',
              label: 'Copy',
              icon: <Copy size={14} aria-hidden="true" />,
              // The selection when there is one, else the message's markdown source
              // (same as the hover copy button). A failed write is logged, not hidden.
              run: () => {
                navigator.clipboard
                  .writeText(menuSelection || text)
                  .catch((err: unknown) => console.error('Copy failed', err));
              },
            },
            ...(canSideThread
              ? [
                  {
                    id: 'open-side-thread',
                    label: 'Open side thread',
                    icon: <GitFork size={14} aria-hidden="true" />,
                    run: () => openSideThreadDraft(chatId, entry.seq, text),
                  },
                ]
              : []),
            {
              id: 'quote',
              label: 'Quote',
              icon: <Quote size={14} aria-hidden="true" />,
              run: () => {
                const input = document.querySelector<HTMLTextAreaElement>(
                  '[data-testid="composer-input"]',
                );
                quoteSelectionIntoComposer(
                  chatId,
                  menuSelection || text,
                  input?.selectionStart ?? undefined,
                );
                requestAnimationFrame(() => input?.focus());
              },
            },
            {
              id: 'send-to-new-chat',
              label: 'Send to new chat',
              icon: <MessageSquarePlus size={14} aria-hidden="true" />,
              run: () => navigate(sendToNewChat(chatId, menuSelection || text)),
            },
          ]}
        />
      ) : null}
      {/* spec/14 § Side threads panel — "IN THE MAIN CHAT": a message with
          side threads carries a marker per thread. Clicking opens the panel
          on that tab. */}
      {sideBranchesHere.map((b) => (
        <SideThreadMarker key={b.branchId} chatId={chatId} branch={b} />
      ))}
      {entry.hookAdvise && entry.hookAdvise.length > 0 ? (
        <HookAdviseNote advise={entry.hookAdvise} />
      ) : null}
    </div>
  );
}

/** Hover-strip button: read this message aloud, or stop it while it plays. */
function MessageReadButton({ readKey, text }: { readKey: string; text: string }): JSX.Element {
  const playing = useReadAloud((st) => st.speaking === readKey);
  const pushError = useUiStore((st) => st.pushError);
  const label = playing ? 'Stop reading' : 'Read aloud';
  return (
    <button
      type="button"
      className="msg-read"
      data-testid="msg-read-trigger"
      data-state={playing ? 'playing' : 'idle'}
      aria-label={label}
      title={label}
      onClick={() => {
        try {
          if (playing) useReadAloud.getState().stop();
          else useReadAloud.getState().speak(readKey, text);
        } catch (err) {
          console.error('Read aloud failed', err);
          pushError(errorCopy.failed('read aloud'), {
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }}
    >
      {playing ? <Square size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
    </button>
  );
}

/**
 * spec/14 § Messages — hover-revealed copy button in the message gutter. Puts
 * the message's markdown source on the clipboard; the icon becomes a tick for a
 * moment, or a cross when the write fails (NO FALLBACK: a copy that did nothing
 * must say so).
 */
/**
 * spec/14 § Running-turn controls — where a turn was stopped or cut off by a
 * newer message. Drawn in the transcript at the point the turn ended (after
 * whatever the agent had produced), not under the user's message that started
 * it. Muted, not the danger colour: neither is an error.
 */
/** The line the host writes where a restart cut a turn off (spec/12 § Continue). */
const INTERRUPTION_LINE = 'Turn interrupted by restart';

function TurnStopMarker({
  mark,
  onContinueTurn,
}: {
  mark: TurnEndMark;
  onContinueTurn: (() => void) | undefined;
}): JSX.Element {
  const line = turnEndLine(mark);
  // Stopped: Continue nudges with a fresh turn rather than resubmitting text
  // the agent already has in context.
  return (
    <div className="turn-divider" data-testid="turn-stopped" role="separator">
      <span className="lbl">{line}</span>
      <span className="rule" />
      {onContinueTurn ? (
        <button
          type="button"
          className="turn-divider-act"
          data-testid="turn-stopped-continue"
          onClick={() => onContinueTurn()}
        >
          Continue
        </button>
      ) : null}
    </div>
  );
}

/** Copies the image at `url` to the clipboard; the outcome shows as a notice or an error. */
function CopyImageButton({ url, className }: { url: string; className: string }): JSX.Element {
  return (
    <button
      type="button"
      className={className}
      data-testid="copy-image"
      aria-label="Copy image"
      title="Copy image"
      onClick={(e) => {
        e.stopPropagation();
        copyImageToClipboard(url).then(
          () => useUiStore.getState().pushOk('Copied'),
          (err: Error) =>
            useUiStore.getState().pushError(errorCopy.failed('copy'), { detail: err.message }),
        );
      }}
    >
      <Copy size={14} aria-hidden />
    </button>
  );
}

function MessageCopyButton({ text }: { text: string }): JSX.Element {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const settle = (next: 'copied' | 'failed'): void => {
    setState(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  };
  const label = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy';
  const Icon = state === 'copied' ? Check : state === 'failed' ? X : Copy;
  return (
    <button
      type="button"
      className="msg-copy"
      data-testid="msg-copy-trigger"
      data-state={state}
      aria-label={label}
      title={label}
      onClick={() => {
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(text))
          .then(
            () => settle('copied'),
            () => settle('failed'),
          );
      }}
    >
      <Icon size={14} aria-hidden="true" />
    </button>
  );
}

/**
 * spec/20-hooks.md § On the user's message — a small note naming the hook(s)
 * that advised on this message, expandable to each one's analysis. This
 * surface's own session only (§ Never reaches the agent): client-local state
 * attached to the sent message, not part of the persisted transcript.
 */
function HookAdviseNote({
  advise,
}: {
  advise: NonNullable<ChatEventEntry['hookAdvise']>;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <div className="msg-hook-advise" data-testid="msg-hook-advise">
      <button
        type="button"
        className="msg-hook-advise-toggle"
        data-testid="msg-hook-advise-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {advise.map((a) => a.hookName).join(', ')}
      </button>
      {open ? (
        <div className="msg-hook-advise-body" data-testid="msg-hook-advise-body">
          {advise.map((a) => (
            <div key={a.hookId}>{a.analysis}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * spec/14 § Side threads panel — "Side thread · N messages · running" marker
 * under a message that has a side thread forked from it. The message count
 * is read through the same branch-history query the panel itself uses
 * (`['side-thread-history', chatId, branchId]`), so opening the panel right
 * after costs nothing extra — TanStack Query dedupes the identical key.
 */
function SideThreadMarker({ chatId, branch }: { chatId: string; branch: ChatBranch }): JSX.Element {
  const needsYou = useChatStore(
    (s) => (s.sideThreadPermissions[`${chatId}::${branch.branchId}`]?.length ?? 0) > 0,
  );
  const { data } = useQuery({
    queryKey: ['side-thread-history', chatId, branch.branchId],
    queryFn: () => api.getChatHistory(chatId, { branchId: branch.branchId }),
    refetchInterval: branch.running ? 2000 : false,
  });
  const count = ownThreadEvents(
    (data?.events ?? []) as Array<{ seq: number }>,
    branch.forkFromSeq,
  ).length;
  const status = needsYou ? 'needs you' : branch.running ? 'running' : null;
  const dotClass = needsYou ? 'stp-dot-needs-you' : branch.running ? 'stp-dot-running' : '';
  return (
    <button
      type="button"
      className="msg-side-thread-marker"
      data-testid={`side-thread-marker-${branch.branchId}`}
      onClick={() => openExistingSideThread(chatId, branch.branchId)}
    >
      <span className={`stp-dot ${dotClass}`} aria-hidden="true" />
      Side thread{count > 0 ? ` · ${count} message${count === 1 ? '' : 's'}` : ''}
      {status ? ` · ${status}` : ''}
    </button>
  );
}

/**
 * A note's text, and the legacy disclosure of records written before notes
 * were their own entries (`systemContext` on a user message): every
 * `<system-reminder>` block that turn carried, collapsed by default. Quiet
 * furniture like `CompactionLine`/`JobTriggerLine`, not a banner: it says
 * nothing unless clicked. New notes render as `note` entries instead.
 */
function SystemContextText({ text }: { text: string }): JSX.Element {
  return (
    <div className="system-context-text">
      {splitQuoteLines(text).map((run, i) =>
        run.quote ? (
          <blockquote key={i} className="system-context-quote">
            {run.text}
          </blockquote>
        ) : (
          <span key={i}>{run.text}</span>
        ),
      )}
    </div>
  );
}

function SystemContextDisclosures({ items }: { items: SystemContextItem[] }): JSX.Element {
  return (
    <div className="system-context-group" data-testid="system-context-group">
      {items.map((item, i) => (
        <ToolDisclosure
          key={i}
          testid="system-context"
          variant="system-context"
          summary={item.label}
          detail={<SystemContextText text={item.text} />}
        />
      ))}
    </div>
  );
}

/**
 * spec/02 § Provider-level context — Claude Code's OWN provider-level context
 * this chat has received (environment, model identity, token counts, ...), as
 * distinct from `SystemContextDisclosures` above (Patch's own five
 * hand-injected reminders, captured per-turn). Chat-scoped rather than
 * per-message: one row per `providerType`, upserted in place as it recurs
 * (`ChatRow.providerContext` — a token-count reminder alone can fire hundreds
 * of times in a session, so this is never "one row per occurrence"). Sits
 * with the chat's other standing banners (GoalBanner, ReminderBanner, ...)
 * above the transcript — sorted by first sighting, so a row's position never
 * jumps as it updates. `null` when the chat has received none.
 */
function ProviderContextPanel({
  row,
}: {
  row: import('../stores/types.js').ChatRow;
}): JSX.Element | null {
  const verbosity = usePreferencesStore((s) => s.preferences.providerContextVerbosity);
  const entries = Object.entries(row.providerContext ?? {}).sort(
    ([, a], [, b]) => a.firstSeq - b.firstSeq,
  );
  if (entries.length === 0 || verbosity === 'off') return null;
  return (
    <div className="provider-context-panel" data-testid="provider-context-panel">
      {entries.map(([providerType, entry]) => (
        <ToolDisclosure
          key={providerType}
          testid="provider-context"
          variant="system-context"
          summary={entry.count > 1 ? `${entry.label} ×${entry.count}` : entry.label}
          detail={<SystemContextText text={entry.text} />}
          defaultOpen={verbosity === 'full'}
        />
      ))}
    </div>
  );
}

/**
 * How many times this turn had to go round again, in words (spec/12 § A turn is
 * owed until it settles). the user asked for it in exactly this register — "Retried
 * twice" — so one and two are words and anything beyond counts, which is where
 * words stop being quicker to read than a digit.
 */
export function retriedLabel(retries: number): string {
  if (retries === 1) return 'Retried once';
  if (retries === 2) return 'Retried twice';
  return `Retried ${retries} times`;
}

/** Where in the running turn a mid-turn message reached the agent (spec/04 § Message delivery). */
export function midTurnPositionLabel(step: number | undefined): string {
  return step === undefined || step === 0 ? 'at the start' : `after step ${step}`;
}

/**
 * The real time a message arrived, for the per-message meta strip
 * (`entry.messageAt` — spec/14 § Messages). `HH:MM` when the turn arrived
 * today — the surrounding transcript already gives the day — with the date
 * prepended (`D MMM HH:MM`) when it didn't, so a message from a previous day
 * doesn't read as if it just arrived.
 */
export function formatMessageTime(at: number, now: number = Date.now()): string {
  return formatWhen(at, now);
}

// A page the agent published with `patch_artifact` (spec/14 § Artifacts).
// Title + source file, nothing else; clicking shows it in the web panel
// (desktop) or a new tab (browser).
function ArtifactCard({ entry, chatId }: { entry: ChatEventEntry; chatId: string }): JSX.Element {
  const padId = padIdOfArtifact(entry.artifactId);
  if (padId !== null) {
    return <PadCard padId={padId} title={entry.artifactTitle ?? padId} chatId={chatId} />;
  }
  const url = entry.artifactUrl ?? '';
  return (
    <OpenableButton
      opens={artifactDescriptor(url, chatId)}
      className="artifact-card"
      data-testid="artifact-card"
      onOpen={() => openArtifact(url, chatId)}
    >
      <LayoutTemplate size={16} aria-hidden />
      <span className="artifact-title">{entry.artifactTitle}</span>
      <span className="artifact-path">{entry.artifactPath}</span>
    </OpenableButton>
  );
}

// Inline attachments carried by a user turn (spec/14 § Composer — "render
// inline in the stream"). Images render as pictures, other files as chips
// linking to the served copy. The URL is built from the chatId + ref id, so a
// persisted message and an optimistic echo render identically.
// A turn sent from this browser passes its LOCAL files instead (an image drawn
// from its object URL) plus, once they have uploaded, the matching `refs`
// (index for index): an image keeps showing the local copy, a file chip links
// to the served copy — and to nothing until there is one.
function MessageAttachments({
  chatId,
  attachments,
  refs,
}: {
  chatId: string;
  attachments: AttachmentRef[] | LocalAttachment[];
  refs?: AttachmentRef[];
}): JSX.Element {
  // spec/14 § Composer — tapping an inline image opens an IN-APP zoomable
  // lightbox, never a new browser tab. Non-image files still open their served
  // copy (there's nothing to zoom).
  const [lightbox, setLightbox] = useState<{ url: string; alt: string } | null>(null);
  return (
    <div className="msg-attachments" data-testid="msg-attachments">
      {attachments.map((att: AttachmentRef | LocalAttachment, i) => {
        const ref = 'id' in att ? att : refs?.[i];
        const served =
          ref === undefined
            ? undefined
            : `/api/chats/${encodeURIComponent(chatId)}/attachment/${encodeURIComponent(ref.id)}`;
        const itemKey = `${i}-${att.name}`;
        if (att.kind === 'image') {
          const url = 'id' in att ? served! : att.url!;
          return (
            <span key={itemKey} className="msg-attachment-img-wrap">
              <button
                type="button"
                className="msg-attachment-img-btn"
                data-testid="msg-attachment-img"
                aria-label={`View ${att.name}`}
                onClick={() => setLightbox({ url, alt: att.name })}
              >
                <img className="msg-attachment-img" src={thumbUrl(url)} alt={att.name} />
              </button>
              <CopyImageButton url={url} className="img-copy-overlay" />
            </span>
          );
        }
        return (
          <a
            key={itemKey}
            className="msg-attachment-file"
            {...(served !== undefined ? { href: served } : { 'aria-disabled': true })}
            target="_blank"
            rel="noreferrer"
            data-testid="msg-attachment-file"
          >
            <FileText size={14} aria-hidden />
            {att.name}
          </a>
        );
      })}
      {lightbox ? (
        <ImageLightbox url={lightbox.url} alt={lightbox.alt} onClose={() => setLightbox(null)} />
      ) : null}
    </div>
  );
}

/**
 * The MCP App cards (SEP-1865) for the calls in a run of entries: one per MCP
 * tool call that has its result. Each draws nothing unless its tool declares a
 * UI, so they sit outside a collapsed run, where the user can see them.
 */
function mcpAppCards(entries: ChatEventEntry[], chatId: string): JSX.Element[] {
  const out: JSX.Element[] = [];
  entries.forEach((e, i) => {
    if (e.kind !== 'tool_call' || isVoiceTool(e.tool) || parseMcpToolName(e.tool) === null) return;
    const paired = e.callId
      ? entries.find((r) => r.kind === 'tool_result' && r.callId === e.callId)
      : undefined;
    if (!paired) return;
    out.push(<McpAppCard key={`app-${e.seq}-${i}`} chatId={chatId} call={e} result={paired} />);
  });
  return out;
}

function TodoCard({ items }: { items: TodoCardItem[] }): JSX.Element {
  return (
    <ul className="todo-card" data-testid="todo-card" aria-label="Plan">
      {items.map((t, i) => (
        <li key={i} className="todo-card-item" data-testid="todo-card-item" data-status={t.status}>
          <span className="todo-card-mark" aria-hidden>
            {t.status === 'completed' ? <Check size={12} strokeWidth={3} /> : null}
          </span>
          <span className="todo-card-text">{t.text}</span>
        </li>
      ))}
    </ul>
  );
}

// Tool calls render COLLAPSED by default (spec/14 ## Main chat panel: "Tool
// calls: collapsed by default with one-line summary; click to expand full args
// + result"). File-edit tools expand to a read-only unified diff (spec/14
// "Diffs: inline unified diff view for file-edit tools").
function ToolCall({
  entry,
  result,
  chatId,
}: {
  entry: ChatEventEntry;
  /** This call's own tool_result, folded into the same row (spec/14). */
  result?: ChatEventEntry;
  chatId: string;
}): JSX.Element {
  const args = (entry.toolArgs ?? {}) as Record<string, unknown>;
  const isEdit = isEditToolCall(entry);
  // A call with no result AND still in the chat's own open-call set is still
  // running: the row says so (spinner + elapsed) instead of reading like a
  // finished one. Keyed on THIS call's id, not the chat-wide `activity`/
  // `openToolCalls` — those go back to `running`/positive the moment a turn
  // the user queued behind a stop gets promoted, which used to make an
  // already-cancelled call's row keep ticking for as long as that later turn
  // ran, looking exactly like a still-running (or stuck) command.
  const isCallOpen = useChatStore((s) => {
    const callId = entry.callId;
    return !!callId && !!s.chats[chatId]?.openCallIds?.includes(callId);
  });
  // The clock runs from when the call really started (`startedAt`, from the
  // wire), never from when this surface received it — reopening a chat must
  // not restart it. A call with no known start shows the spinner and no clock.
  // A question is the agent waiting on the user, not a tool doing work: no timer.
  // Nor is a call still waiting on Approve/Deny: it has not started, so a
  // clock on it counts the user's own hesitation as the command's runtime.
  const awaitingApproval = useChatStore((s) => {
    const args = JSON.stringify(entry.toolArgs ?? {});
    return !!s.chats[chatId]?.pendingPermissions.some(
      (p) => p.tool === entry.tool && JSON.stringify(p.args ?? {}) === args,
    );
  });
  const ownLabel = useChatStore((s) => {
    const id = entry.callId;
    return id === undefined ? undefined : s.toolRunSummaries[chatId]?.[id];
  });
  // The whole turn's clock, shown beside the call's own: the per-call timer
  // restarts with every call, so a long run of short calls never reads as long.
  const turnSince = useChatStore((s) => turnStartOf(s.timelines[chatId]));
  const runningSince =
    !result && isCallOpen && !awaitingApproval && !isQuestionTool(entry.tool)
      ? { at: entry.startedAt, turn: turnSince }
      : undefined;

  // spec/14 § Tool calls — `view_file` exists to SHOW the user a file, so its
  // row is the file itself rather than a disclosure that has to be opened.
  // Matched on the label so it works whether the stream carries the bare name
  // or the `mcp__patch__` id. A result that ISN'T a valid ack (an error, say)
  // falls through to the ordinary row — no empty frame, no fallback.
  if (entry.tool && toolLabel(entry.tool) === 'view_file' && result) {
    const view = viewFilePayload(result.toolResult);
    if (view) return <ViewFileCard view={view} chatId={chatId} />;
  }
  // `link_file` points at a file on the host's disk: a card with its path and
  // open / reveal buttons, nothing uploaded. Same rule — an error result falls
  // through to the ordinary row.
  if (entry.tool && toolLabel(entry.tool) === 'link_file' && result) {
    const link = linkFilePayload(result.toolResult);
    if (link) return <LinkFileCard link={link} chatId={chatId} />;
  }

  // One-line summary naming what the call is doing (spec/14 ## Main chat
  // panel) — the same derivation a collapsed run labels its calls with, so a
  // call reads identically whether or not it happened to land in a run. A file
  // edit keeps naming its path directly: that summary is the click target that
  // opens the file's diff, so it must name the file even when the model wrote
  // a description. The rest of the args still live only in the expanded detail.
  // A lone call is a run of one: the host narrates it too ("Looking at the
  // picture…" while it runs, then the closed label), so it is never a bare
  // static row. Until that lands the derived phrase stands in.
  const aiLabel = !isEdit ? labelForRun(ownLabel, [entry.callId])?.summary : null;
  const settled = result !== undefined || runningSince === undefined;
  const summary = isEdit
    ? `${settled ? 'Edited' : 'Editing'} ${String(args.file_path)}`
    : entry.tool === 'TaskStop'
      ? `${settled ? 'Stopped' : 'Stopping'} task ${String(args['task_id'] ?? args['taskId'] ?? '')}`
      : (aiLabel ?? toolCallSummary(entry.tool, entry.toolArgs, chatNameOf, settled));
  const boxState: ToolBoxState = result?.toolIsError
    ? 'failed'
    : runningSince !== undefined
      ? 'working'
      : 'done';
  const box = {
    state: boxState,
    source: toolSource(entry.tool),
    time: boxTime(entry.startedAt ?? entry.at),
  };

  // spec/14 ## Main chat panel — the agent's plan is a checklist card with a
  // marker per step, not a "Updating the todo list" row. Args that are not a
  // todo list fall through to the ordinary row.
  const todoItems = entry.tool === 'TodoWrite' ? todoCardItems(entry.toolArgs) : null;
  if (todoItems) return <TodoCard items={todoItems} />;

  // spec/09 § `### push`, spec/14 ## Main chat panel — every `patch_notify`
  // call renders as a green box carrying the message, so the transcript shows
  // when the chat fired a notification and what it said. A `deepLink` is a
  // tappable row inside the box (not buried in the expanded JSON), opening the
  // same URI a push tap would.
  // spec/14 § Action requests — a `patch_ask_human` is the agent blocked on
  // the user, so its task is the card itself, links and codes live. Args that
  // are not its shape fall through to the ordinary row.
  const askHuman =
    entry.tool && toolLabel(entry.tool) === 'patch_ask_human'
      ? parseAskHuman(entry.toolArgs)
      : null;
  if (askHuman)
    return (
      <AskHumanCard
        task={askHuman.task}
        chatId={chatId}
        {...(askHuman.why ? { why: askHuman.why } : {})}
      />
    );

  // A message to another chat is one "Sent to <chat>" card: the text that
  // went, and the chat's name opening it. A refused send says so on the card.
  const sendTo = sendToCall(entry.tool, entry.toolArgs);
  if (sendTo) {
    return (
      <SentToCard
        chatId={sendTo.chatId}
        parentChatId={chatId}
        message={sendTo.message}
        {...(result?.toolIsError ? { failed: true } : {})}
      />
    );
  }

  if (entry.tool && toolLabel(entry.tool) === 'patch_notify') {
    const message = typeof args['message'] === 'string' ? args['message'] : '';
    const importance = typeof args['importance'] === 'string' ? args['importance'] : 'normal';
    const deepLink =
      typeof args['deepLink'] === 'string' && args['deepLink'] ? args['deepLink'] : null;
    return (
      <ToolDisclosure
        testid="notify-box"
        variant="tool-call-notify"
        state="done"
        summary="Sent you a notification"
        source={`Notifications · ${importance}`}
        time={boxTime(entry.startedAt ?? entry.at)}
        attrs={{ 'data-importance': importance, ...(deepLink ? { 'data-deeplink': 'true' } : {}) }}
        extra={
          <>
            {message ? (
              <div className="tool-call-notify-message" data-testid="notify-message">
                <Markdown content={message} />
              </div>
            ) : null}
            {deepLink ? (
              <a
                className="tool-call-deeplink"
                href={deepLink}
                target="_blank"
                rel="noreferrer"
                data-testid="tool-call-deeplink"
              >
                <ExternalLink size={13} aria-hidden />
                {deepLink}
              </a>
            ) : null}
          </>
        }
        detail={<ToolFields value={entry.toolArgs} />}
      />
    );
  }

  // spec/14 ## Main chat panel — a `patch_job_*` call changes what runs on a
  // SCHEDULE, so its row announces itself instead of collapsing into the same
  // one-liner an `ls` gets. Reported 11 Sep 2026: a chat created a 30-minute
  // recurring job and the user "didn't see anything at all". The effect
  // outlives the turn and is not re-readable from the transcript, so the row
  // names the change and links to the job itself.
  const jobRow = jobCallRow(entry.tool, args, result?.toolResult);
  if (jobRow) {
    return (
      <ToolDisclosure
        testid="tool-call"
        variant="tool-call-job"
        state={result?.toolIsError ? 'failed' : 'done'}
        summary={jobRow.name ? `${jobRow.verb}: ${jobRow.name}` : jobRow.verb}
        source={jobRow.trigger ? `Jobs · ${jobRow.trigger}` : 'Jobs'}
        time={boxTime(entry.startedAt ?? entry.at)}
        attrs={{ 'data-job': 'true' }}
        extra={
          jobRow.jobId ? (
            <OpenableLink
              className="tool-call-job-link"
              to={`/jobs/${jobRow.jobId}`}
              opens={{ kind: 'page', page: 'job', jobId: jobRow.jobId }}
              onClick={(e) => {
                e.preventDefault();
                useLayoutStore
                  .getState()
                  .openTab(
                    { kind: 'page', page: 'job', jobId: jobRow.jobId! },
                    { placement: 'tab' },
                  );
              }}
              data-testid="tool-call-job-link"
            >
              <CalendarClock size={13} aria-hidden />
              Open job
            </OpenableLink>
          ) : undefined
        }
        detail={<ToolFields value={entry.toolArgs} />}
      />
    );
  }

  // spec/14 § Main chat panel — Delegate tool row: a `patch_delegate` call is
  // the one tool row that never collapses to the ordinary one-liner — it
  // carries a live status pill and an "Open transcript" link instead.
  if (
    entry.tool &&
    (toolLabel(entry.tool) === 'patch_agent' || toolLabel(entry.tool) === 'patch_delegate')
  ) {
    return (
      <DelegateToolCall
        chatId={chatId}
        args={args}
        result={result}
        summary={summary}
        time={box.time}
      />
    );
  }

  // A `Skill` call invoked a named skill from `.claude/skills` — the row names
  // it and, where the file is reachable, links straight to its `SKILL.md` (the
  // same Edit-link mechanism the Jobs view's Skill field already offers —
  // `resolveSkillLink`, `openFileInBrowser`). Split into its own component
  // because it needs its own `useQuery` for that folder's skills, which must
  // not run for every other tool call in the transcript.
  if (entry.tool === 'Skill') {
    return <SkillToolCall chatId={chatId} args={args} summary={summary} time={box.time} />;
  }

  // A `Monitor` call arms a background watcher that outlives this turn, so the
  // row names what it watches and shows the command whose stdout lines become
  // events. Its standing state is a row in the background task bar above the
  // transcript (spec/14 § Main chat panel — Background task bar).
  if (entry.tool === 'Monitor') {
    const description = typeof args['description'] === 'string' ? args['description'] : '';
    const command = typeof args['command'] === 'string' ? args['command'] : '';
    return (
      <ToolDisclosure
        testid="tool-call"
        variant="tool-call-monitor"
        state="working"
        summary={`Watching ${description || command}`}
        source="Terminal"
        time={boxTime(entry.startedAt ?? entry.at)}
        attrs={{ 'data-monitor': 'true' }}
        extra={<code className="tool-call-monitor-command">{command}</code>}
        detail={<ToolFields value={entry.toolArgs} />}
      />
    );
  }

  // G3-1: clicking a file-edit tool-call line opens the docked diff editor in
  // the right rail (Monaco) for that file — including every file in the SAME
  // agent edit, so the change-set rail can navigate between them. A separate
  // chevron toggles an inline read-only unified diff preview computed from
  // the stream's old/new strings (spec/14 ## Main chat panel: "Diffs: inline
  // unified diff view for file-edit tools (read-only preview from the
  // stream); collapsed by default, like other tool calls"). The two controls
  // are independent: the chevron never opens the Monaco editor, and the
  // summary click never toggles the inline preview.
  if (isEdit) {
    const filePath = String(args.file_path);
    const oldStr = typeof args.old_string === 'string' ? args.old_string : '';
    const newStr = typeof args.new_string === 'string' ? args.new_string : '';
    return (
      <EditToolCall
        chatId={chatId}
        filePath={filePath}
        oldStr={oldStr}
        newStr={newStr}
        summary={summary}
        time={box.time}
      />
    );
  }

  // A call that failed says why under its header, without opening the box.
  const failure = result?.toolIsError ? failureText(result.toolResult) : undefined;

  // Collapsed the row still reads as the call; expanded it shows the args it
  // was made with AND what came back, since those are two halves of one event.
  return (
    <ToolDisclosure
      {...(entry.callId ? { openKey: entry.callId } : {})}
      testid="tool-call"
      summary={summary}
      {...box}
      {...(runningSince !== undefined ? { runningSince } : {})}
      {...(runningSince !== undefined && entry.tool === 'Bash' && entry.callId
        ? { onCancel: () => requestToolCancel(chatId, entry.callId!) }
        : {})}
      {...(result?.toolIsError && entry.callId && cancelRequested.has(entry.callId)
        ? { cancelledChip: true }
        : {})}
      {...(failure !== undefined
        ? {
            extra: (
              <div className="tool-call-failure" data-testid="tool-call-failure">
                {failure}
              </div>
            ),
          }
        : {})}
      detail={
        <>
          <ToolFields value={entry.toolArgs} />
          {result ? (
            <div className="tool-result-inline" data-testid="tool-call-result">
              {isFileWriteTool(entry.tool) && !result.toolIsError ? (
                // The tool's own reply is addressed to the model ("no need to
                // Read it back"); a person gets the outcome. Errors stay raw.
                <span className="tool-field-scalar">
                  {typeof args['file_path'] === 'string' ? `Saved ${args['file_path']}` : 'Saved'}
                </span>
              ) : (
                <ToolFields value={result.toolResult} />
              )}
            </div>
          ) : null}
        </>
      }
    />
  );
}

/** Tools whose successful reply is an instruction to the model, not information. */
function isFileWriteTool(tool: string | undefined): boolean {
  return tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit';
}

/**
 * The row for a `Skill` tool call: names the skill and, where its `SKILL.md`
 * is reachable through a chat on the same (host, folder), makes the row a
 * link to it — same containment rule and same `resolveSkillLink` the Jobs
 * view's Skill field already uses, so a skill living outside this chat's
 * folder (a host-wide one) states why instead of offering a link that
 * would 404. The tooltip is the skill's own frontmatter `description:`,
 * fetched alongside its path via `GET /api/skills`.
 */
function SkillToolCall({
  chatId,
  args,
  summary,
  time,
}: {
  chatId: string;
  args: Record<string, unknown>;
  summary: string;
  time: string | undefined;
}): JSX.Element {
  const skillName = typeof args['skill'] === 'string' ? args['skill'] : '';
  const { target, description, open } = useSkillTarget(chatId, skillName);
  return (
    <ToolDisclosure
      testid="tool-call"
      variant="tool-call-skill"
      state="done"
      summary={summary}
      source="Skills"
      time={time}
      attrs={{ 'data-skill': 'true' }}
      detail={
        target && !('reason' in target) ? (
          <button
            type="button"
            className="tool-call-skill-link link-btn"
            data-testid="tool-call-skill-link"
            title={description || undefined}
            onClick={open}
          >
            Open SKILL.md
          </button>
        ) : target && 'reason' in target ? (
          <span className="tool-call-skill-reason" data-testid="tool-call-skill-unavailable">
            {target.reason}
          </span>
        ) : (
          <span className="tool-field-scalar">{description || skillName}</span>
        )
      }
    />
  );
}

/**
 * The tool_result at `i + 1` belonging to the tool_call at `i`, or undefined
 * if the call has no result yet (still running) or the next entry is somebody
 * else's. Matched on `callId` — the id the host pairs them with on the wire
 * (`ChatToolCallEvent.callId` / `ChatToolResultEvent.callId`) — so an
 * interleaved run can never fold the wrong result into a call.
 */
/**
 * This call's own result, wherever it landed.
 *
 * `pairedResult` takes the result immediately after the call, which is what a
 * lone call looks like. A BATCH does not: the agent emits every call and then
 * every result, so `[call a, call b, result a, result b]` leaves no call
 * adjacent to its own result. That is the ordinary case rather than the odd one
 * — agents batch constantly — and for `view_file` it decides whether the file is
 * rendered at all, so the result is matched by `callId` across the range.
 */
function resultIndexFor(
  timeline: ChatEventEntry[],
  call: ChatEventEntry,
  i: number,
  to: number,
): number {
  if (!call.callId) return -1;
  for (let j = i + 1; j < to; j++) {
    const next = timeline[j];
    if (next?.kind === 'tool_result' && next.callId === call.callId) return j;
  }

  return -1;
}

function pairedResult(
  timeline: ChatEventEntry[],
  i: number,
  to: number,
): ChatEventEntry | undefined {
  const call = timeline[i];
  const next = timeline[i + 1];
  if (!call || !next || i + 1 >= to) return undefined;
  if (next.kind !== 'tool_result') return undefined;
  if (!call.callId || call.callId !== next.callId) return undefined;
  return next;
}

// Generic key/value formatting for a tool call's args or a tool result's
// payload. spec/14 only requires "click to expand full args + result" — it
// doesn't mandate a raw JSON dump, and a wall of braces/quotes is hard to
// scan. Each field gets its own `key: value` row; a nested object/array
// recurses into its own indented field list rather than collapsing back to a
// JSON blob. Renders nothing for `null`/`undefined`/`{}` (no empty dl), which
// keeps the "toolArgs entirely omitted" case an empty detail pane rather than
// literal "{}" text.
//
// spec/14 § Tool calls — an image content block (e.g. from `Read` loading a
// screenshot) renders as the actual picture instead of recursing into its
// `source.data` field and dumping a wall of base64 text (User: "is it trying
// to show an image?" — it wasn't; now it does).
function ToolFields({ value }: { value: unknown }): JSX.Element {
  const chatId = useContext(BlobChatIdContext);
  if (value === null || value === undefined) return <></>;
  const blob = asBlobRef(value);
  if (blob) return <ToolBlobBody blob={blob} />;
  const image = imageDataUri(value, chatId);
  if (image) return <ToolImage {...image} />;
  if (typeof value !== 'object') {
    return <span className="tool-field-scalar">{formatFieldScalar(value)}</span>;
  }
  // An array's positions are not field names. Labelling them printed a literal
  // "0:" / "1:" above every element — most visibly under a `Read` image result,
  // whose payload is the two-element content array [text, image] (User: "0:
  // artifact"). Elements stack unlabelled; only real object keys get a <dt>.
  if (Array.isArray(value)) {
    if (value.length === 0) return <></>;
    return (
      <div className="tool-field-list" data-testid="tool-field-list">
        {value.map((v, i) => (
          <div className="tool-field-item" key={i}>
            <ToolFieldValue value={v} />
          </div>
        ))}
      </div>
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return <></>;
  return (
    <dl className="tool-fields">
      {entries.map(([key, v]) => (
        <div className="tool-field-row" key={key}>
          <dt className="tool-field-key">{key}</dt>
          <dd className="tool-field-value">
            <ToolFieldValue value={v} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One field's value: a picture, a nested field list, or a scalar. */
function ToolFieldValue({ value }: { value: unknown }): JSX.Element {
  const chatId = useContext(BlobChatIdContext);
  const image = imageDataUri(value, chatId);
  if (image) return <ToolImage {...image} />;
  if (value !== null && typeof value === 'object') return <ToolFields value={value} />;
  return <>{formatFieldScalar(value)}</>;
}

/**
 * A data: URI for a value shaped like Anthropic's image content block
 * (`{ type: 'image', source: { type: 'base64', media_type, data } }`), or
 * `null` if `value` isn't one. This is the shape a tool result's content
 * carries when e.g. `Read` loads an image file — the only image shape any
 * tool call/result currently produces, so nothing else is treated as one.
 * Matches the `image` variant of `@patch/wire`'s `ChatToolResultContentBlock`
 * (see the doc comment on `ChatToolResultEvent.result`) — checked
 * field-by-field here rather than parsed against that type directly, since a
 * real image block may carry extra fields (e.g. `cache_control`) that must
 * not stop it from being recognised.
 */
function imageDataUri(value: unknown, chatId: string | null): ToolImageSource | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v['type'] !== 'image') return null;
  const source = v['source'];
  if (typeof source !== 'object' || source === null) return null;
  const s = source as Record<string, unknown>;
  const mediaType = s['media_type'];
  if (typeof mediaType !== 'string' || mediaType.length === 0) return null;
  const width = typeof s['width'] === 'number' ? s['width'] : undefined;
  const height = typeof s['height'] === 'number' ? s['height'] : undefined;
  if (s['type'] === 'blob') {
    // The common case since replay stopped carrying image bytes: the browser
    // streams the picture itself, on its own schedule, and caches it for good.
    const sha = s['$blob'];
    if (typeof sha !== 'string' || chatId === null) return null;
    return { src: blobUrl(chatId, sha), width, height, mediaType };
  }
  if (s['type'] !== 'base64') return null;
  const data = s['data'];
  if (typeof data !== 'string' || data.length === 0) return null;
  // Still reached by a LIVE result, which carries its bytes inline — only the
  // logged copy is externalised.
  return { src: `data:${mediaType};base64,${data}`, width, height, mediaType };
}

/** Where a tool image comes from, and the box to hold for it. */
interface ToolImageSource {
  src: string;
  width?: number | undefined;
  height?: number | undefined;
  mediaType?: string | undefined;
}

// A tool call/result's image content block, expanded inline: same
// click-to-zoom in-app lightbox as a message's own image attachments
// (`MessageAttachments`/`ImageLightbox`), so an image renders identically
// whether the user attached it or a tool call produced it.
function ToolImage({ src, width, height, mediaType }: ToolImageSource): JSX.Element {
  const [open, setOpen] = useState(false);
  // The intrinsic `width`/`height` below are what reserve the picture's box
  // before any of its bytes arrive (with `max-width: 100%; height: auto` in
  // index.css). Without them a transcript full of images shoves itself around
  // as each one lands — which is half of what "it scrolls through the
  // messages one by one" actually looks like.
  return (
    <>
      <button
        type="button"
        className="tool-field-img-btn"
        data-testid="tool-field-image"
        aria-label="View image"
        onClick={() => setOpen(true)}
      >
        <img
          className="tool-field-img"
          src={thumbUrl(src)}
          alt=""
          loading="lazy"
          decoding="async"
          {...(width !== undefined ? { width } : {})}
          {...(height !== undefined ? { height } : {})}
        />
      </button>
      {open ? (
        <ImageLightbox
          url={src}
          alt="Tool image"
          downloadName={mediaType ? imageDownloadName(mediaType) : undefined}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/**
 * A tool result whose body replay deliberately left in the blob store
 * (spec/04 § History — blobs). The row shows what it always showed — the
 * start of the text — and fetches the rest only if asked. Most of these are
 * never opened, which is the entire reason the body is not sent.
 *
 * NO FALLBACK: a failed fetch says so and stays failed. Quietly showing the
 * preview as though it were the whole result would turn a truncated tool
 * output into something that reads complete.
 */
function ToolBlobBody({ blob }: { blob: ToolBlobRef }): JSX.Element {
  const chatId = useContext(BlobChatIdContext);
  const [state, setState] = useState<
    { phase: 'loading' } | { phase: 'done'; value: unknown } | { phase: 'failed'; error: string }
  >({ phase: 'loading' });

  const load = useCallback((): void => {
    if (chatId === null) return;
    setState({ phase: 'loading' });
    fetch(blobUrl(chatId, blob.$blob))
      .then(async (r) => {
        if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
        return r.json() as Promise<unknown>;
      })
      .then((value) => setState({ phase: 'done', value }))
      .catch((err: unknown) =>
        setState({ phase: 'failed', error: err instanceof Error ? err.message : String(err) }),
      );
  }, [chatId, blob.$blob]);

  // Fetched on MOUNT, and this only mounts when the row is opened — the
  // detail pane is `{open ? … : null}`. So opening a row reads like opening a
  // row: no second click to see what the tool actually said. Nothing is
  // fetched for the rows nobody opens, which is the entire point of replay
  // not sending the bodies. The sha is the content, so the response is
  // `immutable` and reopening the row costs nothing.
  useEffect(() => load(), [load]);

  if (state.phase === 'done') return <ToolFields value={state.value} />;

  return (
    <div className="tool-blob" data-testid="tool-blob">
      {blob.preview ? <span className="tool-field-scalar">{blob.preview}</span> : null}
      {state.phase === 'failed' ? (
        <>
          <span className="tool-blob-error" data-testid="tool-blob-error">
            Could not load the rest: {state.error}
          </span>
          {/* NO FALLBACK: the preview stays visible but is never passed off as
              the whole result — there is always something saying it is not. */}
          <button
            type="button"
            className="tool-blob-load"
            data-testid="tool-blob-load"
            onClick={load}
          >
            Retry ({formatBytes(blob.bytes)})
          </button>
        </>
      ) : (
        <span className="tool-blob-load" data-testid="tool-blob-load">
          Loading {formatBytes(blob.bytes)}…
        </span>
      )}
    </div>
  );
}

/** What `view_file` hands back: where the rendered page lives, and what it is. */
interface ViewFileView {
  kind: 'image' | 'pdf' | 'audio' | 'video' | 'html' | 'file';
  /** Server-relative URL of the wrapped page (`/api/chats/:id/artifact/:aid`). */
  url: string;
  name: string;
  /** An image's real pixel size, so its box is held before it loads. */
  width?: number | undefined;
  height?: number | undefined;
  /** A downloadable file's size in bytes. */
  size?: number | undefined;
  /** A `file`'s inline preview page, when the host could build one. */
  previewUrl?: string | undefined;
  /** Why a previewable file has no preview. */
  previewError?: string | undefined;
  /** Where the file sits on the host's disk — what open file / open folder act on. */
  absPath?: string | undefined;
}

/**
 * Parse a `view_file` tool result. The host returns a SMALL json ack (the
 * point of the tool is that the bytes go to the screen, not into Claude's
 * context), which reaches the UI inside MCP's `{ content: [{ type: 'text',
 * text }] }` envelope — unwrapped here, with the bare-object shape also
 * accepted so a direct host payload renders the same.
 *
 * A live chat delivers the BARE content-block array, not the envelope:
 * `chatRunner.ts` sets `ChatToolResultEvent.result` to the SDK block's own
 * `content` (see the comment on that field in `packages/wire/src/events.ts`),
 * so the `{ content }` wrapper is already gone by the time a surface sees it.
 * Accept the array too, or every real `view_file` falls through to an
 * ordinary tool row and the file is never shown.
 */
function viewFilePayload(result: unknown): ViewFileView | null {
  const direct = asViewFile(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asViewFile(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block — a `view_file` ack is always valid JSON, so a block
      // that isn't simply is not the ack. No fallback rendering.
    }
  }
  return null;
}

function asViewFile(value: unknown): ViewFileView | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const kind = v['kind'];
  const url = v['url'];
  const name = v['name'];
  if (
    kind !== 'image' &&
    kind !== 'pdf' &&
    kind !== 'audio' &&
    kind !== 'video' &&
    kind !== 'html' &&
    kind !== 'file'
  )
    return null;
  if (typeof url !== 'string' || !url.startsWith('/api/')) return null;
  if (typeof name !== 'string' || name.length === 0) return null;
  const width = typeof v['width'] === 'number' ? v['width'] : undefined;
  const height = typeof v['height'] === 'number' ? v['height'] : undefined;
  const size = typeof v['size'] === 'number' ? v['size'] : undefined;
  const previewUrl =
    typeof v['previewUrl'] === 'string' && v['previewUrl'].startsWith('/api/')
      ? v['previewUrl']
      : undefined;
  const previewError = typeof v['previewError'] === 'string' ? v['previewError'] : undefined;
  const absPath = typeof v['absPath'] === 'string' ? v['absPath'] : undefined;
  return { kind, url, name, width, height, size, previewUrl, previewError, absPath };
}

/** What `link_file` hands back: a place on the host's disk, nothing uploaded. */
interface LinkFileView {
  name: string;
  absPath: string;
  isDirectory: boolean;
  size?: number | undefined;
  /** Inline preview page, when the host could build one. */
  previewUrl?: string | undefined;
  /** Why a previewable file has no preview. */
  previewError?: string | undefined;
}

/** Unwrap a `link_file` ack — same three result shapes as `viewFilePayload`. */
function linkFilePayload(result: unknown): LinkFileView | null {
  const asLink = (value: unknown): LinkFileView | null => {
    if (typeof value !== 'object' || value === null) return null;
    const v = value as Record<string, unknown>;
    if (v['kind'] !== 'link') return null;
    const name = v['name'];
    const absPath = v['absPath'];
    if (typeof name !== 'string' || name.length === 0) return null;
    if (typeof absPath !== 'string' || absPath.length === 0) return null;
    return {
      name,
      absPath,
      isDirectory: v['isDirectory'] === true,
      size: typeof v['size'] === 'number' ? v['size'] : undefined,
      previewUrl:
        typeof v['previewUrl'] === 'string' && v['previewUrl'].startsWith('/api/')
          ? v['previewUrl']
          : undefined,
      previewError: typeof v['previewError'] === 'string' ? v['previewError'] : undefined,
    };
  };
  const direct = asLink(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asLink(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block — a `link_file` ack is always valid JSON.
    }
  }
  return null;
}

/**
 * A `link_file` card: the file's name and where it is, with open / show-in-folder
 * buttons. They act on the disk the file is on, so they are offered only when
 * this Mac's own host owns the chat; anywhere else the card is the path alone.
 */
function LinkFileCard({ link, chatId }: { link: LinkFileView; chatId: string }): JSX.Element {
  const [openError, setOpenError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const chatHostId = useChatStore((st) => st.chats[chatId]?.hostId ?? '');
  const bridge = getDesktopBridge();
  const localHostBridge = bridge?.localHost;
  const openPathBridge = bridge?.openPath;
  const [localHostId, setLocalHostId] = useState<string | null>(null);
  useEffect(() => {
    if (localHostBridge === undefined || openPathBridge === undefined) return;
    let live = true;
    localHostBridge.status().then(
      (st) => {
        if (live) setLocalHostId(st.hostId);
      },
      (err: unknown) => console.error('local host status failed', err),
    );
    return () => {
      live = false;
    };
  }, [localHostBridge, openPathBridge]);
  const canOpen =
    openPathBridge !== undefined && localHostId !== null && localHostId === chatHostId;
  const open = (mode: 'file' | 'folder'): void => {
    setOpenError(null);
    (openPathBridge as NonNullable<typeof openPathBridge>)(link.absPath, mode).catch(
      (err: unknown) => setOpenError(err instanceof Error ? err.message : String(err)),
    );
  };
  // The in-app editor (host-files tab) works on any path on the chat's host,
  // so unlike open/reveal it needs no desktop bridge.
  const openInEditor = (): void => {
    const cut = link.absPath.lastIndexOf('/');
    const dir = cut > 0 ? link.absPath.slice(0, cut) : '/';
    const ui = useUiStore.getState();
    if (link.isDirectory) {
      ui.setHostBrowse({
        hostId: chatHostId,
        path: link.absPath,
        openFile: null,
        draft: null,
        version: null,
      });
    } else {
      ui.setHostBrowse({
        hostId: chatHostId,
        path: dir,
        openFile: { name: link.name, path: link.absPath },
        draft: null,
        version: null,
      });
      ui.addRecentHostFile({ hostId: chatHostId, path: link.absPath, name: link.name });
    }
    useLayoutStore.getState().openTab({ kind: 'page', page: 'host-files' }, { placement: 'tab' });
  };
  const Icon = link.isDirectory ? FolderOpen : FileText;
  return (
    <div className="view-file view-file-file" data-testid="link-file" data-kind="link">
      <div className="view-file-bar">
        <Icon size={14} aria-hidden />
        <span className="view-file-name" data-testid="link-file-name">
          {link.name}
        </span>
        {link.size !== undefined ? (
          <span className="view-file-size" data-testid="link-file-size">
            {formatBytes(link.size)}
          </span>
        ) : null}
        {chatHostId !== '' ? (
          <button
            type="button"
            className="view-file-download"
            data-testid="link-file-editor"
            aria-label={`Open ${link.name} in the editor`}
            title="Open in editor"
            onClick={openInEditor}
          >
            <SquarePen size={14} aria-hidden />
          </button>
        ) : null}
        {canOpen ? (
          <>
            <button
              type="button"
              className="view-file-download"
              data-testid="link-file-open"
              aria-label={`Open ${link.name}`}
              title={link.isDirectory ? 'Open folder' : 'Open file'}
              onClick={() => open('file')}
            >
              <ExternalLink size={14} aria-hidden />
            </button>
            {link.isDirectory ? null : (
              <button
                type="button"
                className="view-file-download"
                data-testid="link-file-reveal"
                aria-label={`Show ${link.name} in its folder`}
                title="Show in folder"
                onClick={() => open('folder')}
              >
                <FolderOpen size={14} aria-hidden />
              </button>
            )}
          </>
        ) : null}
      </div>
      <div className="view-file-path" data-testid="link-file-path">
        {link.absPath}
      </div>
      {openError !== null ? (
        <div className="view-file-error" data-testid="link-file-open-error" role="alert">
          {openError}
        </div>
      ) : null}
      {link.previewError !== undefined ? (
        <div className="view-file-error" data-testid="link-file-preview-error" role="alert">
          No preview: {link.previewError}
        </div>
      ) : null}
      {link.previewUrl !== undefined ? (
        <>
          <iframe
            className={`view-file-frame view-file-preview${expanded ? ' expanded' : ''}`}
            data-testid="link-file-preview"
            src={link.previewUrl}
            title={`Preview of ${link.name}`}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            loading="lazy"
          />
          <button
            type="button"
            className="view-file-more"
            data-testid="link-file-preview-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        </>
      ) : null}
    </div>
  );
}

/**
 * spec/14 ## Main chat panel — what a `patch_job_*` row announces. A job call
 * changes what runs on a SCHEDULE, so unlike an `ls` its effect outlives the
 * turn and cannot be re-read from the transcript: the row has to say what
 * changed and hand over a way to go and look at it.
 */
interface JobCallRow {
  /** Past-tense verb for the mutation — "Job created", "Job disabled". */
  verb: string;
  /** The job's name where the call or its result names it. */
  name: string | null;
  /** Schedule, via the SAME derivation the Jobs list row uses. */
  trigger: string | null;
  /** Id to link to, from the result or from the args it was called with. */
  jobId: string | null;
}

/**
 * The mutating `patch_job_*` tools and what each one DID. Read-only calls
 * (`patch_job_list`, `patch_job_runs`, `patch_job_webhooks`) are deliberately
 * absent: they change nothing, so they stay on the ordinary collapsed row.
 */
const JOB_CALL_VERBS: Record<string, string> = {
  patch_job_create: 'Job created',
  patch_job_update: 'Job updated',
  patch_job_delete: 'Job deleted',
  patch_job_enable: 'Job enabled',
  patch_job_disable: 'Job disabled',
};

/** A `{ jobId, job }` ack, however the tool layer happened to wrap it. */
function asJobAck(value: unknown): { jobId?: string; job?: Job } | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const jobId = typeof v['jobId'] === 'string' ? v['jobId'] : undefined;
  const job = typeof v['job'] === 'object' && v['job'] !== null ? (v['job'] as Job) : undefined;
  if (jobId === undefined && job === undefined) return null;
  return { jobId, job };
}

/**
 * Unwrap a job ack from a tool result. Same three shapes `view_file` has to
 * cope with: the bare object, MCP's `{ content: [{ type: 'text', text }] }`
 * envelope, and the bare content-block ARRAY a live chat delivers (see
 * `viewFilePayload` — `chatRunner.ts` strips the envelope before a surface
 * sees it). Missing the array shape is exactly how a real job create renders
 * as nothing while the test-shaped one renders fine.
 */
function jobAckPayload(result: unknown): { jobId?: string; job?: Job } | null {
  const direct = asJobAck(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asJobAck(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block — a job ack is always valid JSON, so a block that
      // isn't simply is not the ack.
    }
  }
  return null;
}

/** A value shaped enough like a trigger for `describeTrigger` to read it. */
function asTrigger(value: unknown): JobTrigger | null {
  if (typeof value !== 'object' || value === null) return null;
  return typeof (value as Record<string, unknown>)['type'] === 'string'
    ? (value as JobTrigger)
    : null;
}

/**
 * What a `patch_job_*` call should announce, or null for a call that is not a
 * job mutation. The result is the better source — it carries the job the
 * server actually stored — but a call with no usable result still announces
 * itself from the args it was made with, because "nothing visible happened"
 * is the failure this row exists to fix.
 */
function jobCallRow(
  tool: string | undefined,
  args: Record<string, unknown>,
  result: unknown,
): JobCallRow | null {
  if (!tool) return null;
  const verb = JOB_CALL_VERBS[toolLabel(tool)];
  if (!verb) return null;
  const ack = jobAckPayload(result);
  const job = ack?.job;
  const name = job?.name ?? (typeof args['name'] === 'string' ? args['name'] : null);
  const trigger = asTrigger(job?.trigger) ?? asTrigger(args['trigger']);
  const jobId = ack?.jobId ?? job?.id ?? (typeof args['jobId'] === 'string' ? args['jobId'] : null);
  return { verb, name, trigger: trigger ? describeTrigger(trigger) : null, jobId };
}

/** A `{ id, label }` delegate-create ack, however the tool layer wrapped it. */
function asDelegateAck(value: unknown): { id: string; label: string } | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const id = v['id'];
  const label = v['label'];
  if (typeof id === 'string' && id !== '' && typeof label === 'string' && label !== '') {
    return { id, label };
  }
  return null;
}

/**
 * Unwrap `patch_delegate`'s `{ id, label }` ack from its tool result — same
 * bare-object / MCP-envelope shapes `jobAckPayload` copes with (see there).
 */
function delegateAckPayload(result: unknown): { id: string; label: string } | null {
  const direct = asDelegateAck(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asDelegateAck(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block.
    }
  }
  return null;
}

const DELEGATE_STATUS_LABEL: Record<DelegateUpdateInfo['status'], string> = {
  running: 'Running',
  'awaiting-permission': 'Awaiting permission',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

/**
 * spec/14 § Main chat panel — Delegate tool row: a `patch_delegate` call
 * is a collapsible row INSIDE the parent transcript. It carries a live status pill
 * — sourced from `chat.delegate_update`, keyed by the subagent's own chatId
 * (the `id` its own tool result returns) — and a trailing "Open transcript"
 * link, because the subagent is never a chat this surface can open the
 * ordinary way (spec/04 § Chats and folders — Subagent). Until the result
 * lands (a near-instant gap — `patch_delegate` acks synchronously) there is
 * no id to key anything on, so it falls back to the ordinary disclosure row
 * rather than showing a pill with nothing behind it.
 */
function DelegateToolCall({
  chatId,
  args,
  result,
  summary,
  time,
}: {
  chatId: string;
  args: Record<string, unknown>;
  result?: ChatEventEntry;
  summary: string;
  time: string | undefined;
}): JSX.Element {
  const resultAck = delegateAckPayload(result?.toolResult);
  // A waiting `patch_agent` (the default) returns nothing until the child
  // settles, so a RUNNING child has no ack yet: find it in the live updates by
  // the label the host gave it (the title, else the start of the prompt).
  const updates = useChatStore((s) => s.delegateUpdates[chatId]);
  const ack = resultAck ?? (result ? null : liveDelegateForCall(updates ?? NO_DELEGATES, args));
  const live = ack ? updates?.[ack.id] : undefined;

  if (!ack) {
    return (
      <ToolDisclosure
        testid="tool-call"
        state={result ? 'done' : 'working'}
        summary={summary}
        source="Agents"
        time={time}
        detail={
          <>
            <ToolFields value={args} />
            {result ? (
              <div className="tool-result-inline" data-testid="tool-call-result">
                <ToolFields value={result.toolResult} />
              </div>
            ) : null}
          </>
        }
      />
    );
  }

  const status = live?.status ?? 'running';
  // Once the call has its result the card records the spawn and nothing more:
  // later runs of the same child (a follow-up) must not re-colour it. The
  // child's current state lives in the Agents bar.
  const spawned = resultAck !== null;
  const stateLabel = spawned ? 'Started' : DELEGATE_STATUS_LABEL[status];

  return (
    <ToolDisclosure
      testid="tool-call"
      variant="tool-call-delegate"
      state={
        !spawned && (status === 'running' || status === 'awaiting-permission')
          ? 'working'
          : status === 'failed' && !spawned
            ? 'failed'
            : 'done'
      }
      summary={summary}
      source={`Agents · ${stateLabel}`}
      time={time}
      attrs={{ 'data-delegate': 'true', 'data-agent-spawn-id': ack.id }}
      detail={<DelegateTranscript parentId={chatId} delegateId={ack.id} status={status} />}
    />
  );
}

const NO_DELEGATES: Record<string, DelegateUpdateInfo> = {};

/** The still-running child a not-yet-answered `patch_agent` call started. */
function liveDelegateForCall(
  updates: Record<string, DelegateUpdateInfo>,
  args: Record<string, unknown>,
): { id: string; label: string } | null {
  const title = typeof args['title'] === 'string' ? args['title'].trim() : '';
  const prompt =
    typeof args['prompt'] === 'string' ? args['prompt'].replace(/\s+/g, ' ').trim() : '';
  for (const [id, d] of Object.entries(updates)) {
    if (d.status !== 'running' && d.status !== 'awaiting-permission') continue;
    const stem = d.label.replace(/…$/, '').trim();
    if (title !== '' ? d.label === title : stem !== '' && prompt.startsWith(stem)) {
      return { id, label: d.label };
    }
  }
  return null;
}

/**
 * spec/14 § Main chat panel — Status list, Agents: the chat's `patch_delegate`
 * subagents. One running agent is one row; more fold into a single "Agents"
 * row (pill, first names, longest time, "· N done") that opens to one row per
 * agent. Each row opens the subagent's read-only transcript.
 */
function DelegateStrip({ chatId }: { chatId: string }): JSX.Element | null {
  const updates = useChatStore((s) => s.delegateUpdates[chatId] ?? NO_DELEGATES);
  const open = useUiStore((s) => s.delegatesOpen);
  const setOpen = useUiStore((s) => s.setDelegatesOpen);
  const showDone = useUiStore((s) => s.delegatesShowDone);
  const setShowDone = useUiStore((s) => s.setDelegatesShowDone);
  const [openId, setOpenId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const isLive = (d: DelegateUpdateInfo): boolean =>
    d.status === 'running' || d.status === 'awaiting-permission';
  const all = Object.entries(updates);
  const running = all.filter(([, d]) => isLive(d));
  const doneCount = all.length - running.length;
  const any = running.length > 0;
  useEffect(() => {
    if (!any) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [any]);
  if (!any) return null;

  const agentRow = (id: string, d: DelegateUpdateInfo, nested: boolean): JSX.Element => {
    const live = isLive(d);
    return (
      <Fragment key={id}>
        <StatusRow
          nested={nested}
          icon={
            live && !nested ? (
              <LoaderCircle className="status-spinner" size={16} aria-hidden />
            ) : null
          }
          label={nested ? undefined : 'Agent'}
          className={live ? '' : 'status-row-ended'}
          testId="delegate-strip-open"
          data-expanded={openId === id ? 'true' : 'false'}
          onActivate={() => setOpenId(openId === id ? null : id)}
          activateLabel={`Open transcript of "${d.label}"`}
          meta={
            live ? (
              <>
                {d.followUp ? <span data-testid="delegate-strip-followup">follow-up</span> : null}{' '}
                <span data-testid="delegate-strip-time">{formatElapsed(d.since, now)}</span>
              </>
            ) : null
          }
        >
          <span className="status-grow">{d.label}</span>
        </StatusRow>
        {openId === id ? (
          <DelegateTranscript parentId={chatId} delegateId={id} status={d.status} />
        ) : null}
      </Fragment>
    );
  };

  if (running.length === 1 && doneCount === 0) {
    const [id, d] = running[0] as [string, DelegateUpdateInfo];
    return (
      <div data-testid="delegate-strip" data-grouped="false">
        {agentRow(id, d, false)}
      </div>
    );
  }

  const listed = showDone ? [...running, ...all.filter(([, d]) => !isLive(d))] : running;
  const oldest = running.reduce((min, [, d]) => Math.min(min, d.since), Infinity);
  const summary = `${running.length} running`;
  return (
    <div data-testid="delegate-strip" data-grouped="true">
      <StatusRow
        icon={<LoaderCircle className="status-spinner" size={16} aria-hidden />}
        label="Agents"
        meta={<span data-testid="delegate-strip-time">{formatElapsed(oldest, now)}</span>}
      >
        <StatusPill
          open={open}
          onToggle={() => setOpen(!open)}
          testId="delegate-strip-toggle"
          label={open ? `Collapse ${summary}` : `Expand ${summary}`}
        >
          {summary}
        </StatusPill>
        {doneCount > 0 ? <span className="status-muted">{`· ${doneCount} done`}</span> : null}
        {open ? (
          doneCount > 0 ? (
            <button
              type="button"
              className="status-link status-link-underline status-muted"
              data-testid="delegate-strip-show-done"
              aria-pressed={showDone}
              onClick={() => setShowDone(!showDone)}
            >
              {showDone ? 'hide done' : 'show done'}
            </button>
          ) : null
        ) : (
          <span className="status-grow status-names">
            {running.map(([, d]) => d.label).join(', ')}
          </span>
        )}
      </StatusRow>
      {open ? listed.map(([id, d]) => agentRow(id, d, true)) : null}
    </div>
  );
}

/**
 * A slim pill directly above the composer, same width and corner radius as the
 * input, while any `patch_delegate` subagent of this chat is running. One agent
 * carries its own controls inline; several fold to a count that opens to one
 * row each. Controls: pause or resume, stop, and open as a chat of its own.
 */
function AgentRunningBar({ chatId }: { chatId: string }): JSX.Element | null {
  const navigate = useNavigate();
  const updates = useChatStore((s) => s.delegateUpdates[chatId] ?? NO_DELEGATES);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const live = Object.entries(updates).filter(
    ([, d]) => d.status === 'running' || d.status === 'awaiting-permission',
  );
  const anyLive = live.length > 0;
  useEffect(() => {
    if (!anyLive) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyLive]);
  if (live.length === 0) return null;
  // Running time and how long since it last did anything: a stuck child shows
  // a climbing "quiet" figure beside a running clock that keeps going.
  const timing = (d: DelegateUpdateInfo): JSX.Element | null => {
    if (d.paused) return null;
    const quiet = d.lastActivityAt === undefined ? null : Math.max(0, now - d.lastActivityAt);
    return (
      <span className="agent-running-bar-time" data-testid="agent-running-time">
        {formatElapsed(d.since, now)}
        {quiet === null
          ? ''
          : quiet < 10_000
            ? ' · active now'
            : ` · active ${formatElapsed(d.lastActivityAt as number, now)} ago`}
      </span>
    );
  };

  const control = async (
    id: string,
    action: 'pause' | 'resume' | 'stop' | 'spin-off',
  ): Promise<void> => {
    setBusy(id);
    setError(null);
    try {
      const res = await api.delegateControl(chatId, id, action);
      if (action === 'spin-off' && res.spunOffChatId) navigate(`/chats/${res.spunOffChatId}`);
    } catch (e) {
      setError(`Could not ${action.replace('-', ' ')}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const controls = (id: string, d: DelegateUpdateInfo): JSX.Element => {
    const btn = (
      action: 'pause' | 'resume' | 'stop' | 'spin-off',
      label: string,
      icon: JSX.Element,
    ): JSX.Element => (
      <button
        type="button"
        className="agent-running-bar-btn"
        data-testid={`agent-${action}`}
        aria-label={`${label} ${d.label}`}
        title={label}
        disabled={busy === id}
        onClick={() => void control(id, action)}
      >
        {icon}
      </button>
    );
    return (
      <span className="agent-running-bar-controls">
        {d.paused
          ? btn('resume', 'Resume', <Play size={14} aria-hidden />)
          : btn('pause', 'Pause', <Pause size={14} aria-hidden />)}
        {btn('stop', 'Stop', <Square size={14} aria-hidden />)}
        {btn('spin-off', 'Open as its own chat', <MessageSquareShare size={14} aria-hidden />)}
      </span>
    );
  };
  // Glowing orange agent icon; the glow stops while paused.
  const icon = (d: DelegateUpdateInfo): JSX.Element => (
    <Bot
      className={`agent-running-bar-icon${d.paused ? ' agent-running-bar-icon-paused' : ''}`}
      size={16}
      aria-hidden
    />
  );

  const [firstId, first] = live[0] as [string, DelegateUpdateInfo];
  const paused = live.filter(([, d]) => d.paused).length;
  const word = paused === live.length ? 'paused' : 'running';
  const text =
    live.length === 1
      ? `Agent ${word} · ${first.label}${first.model ? ` · ${compactModelLabel(first.model)}` : ''}`
      : `${live.length} agents ${word}${paused > 0 && paused < live.length ? ` (${paused} paused)` : ''}`;
  return (
    <div className="agent-running-bar-wrap" data-testid="agent-running-bar-wrap">
      <div className="agent-running-bar" data-testid="agent-running-bar" role="status">
        {open && live.length > 1
          ? live.map(([id, d]) => (
              <div className="agent-running-bar-row" key={id} data-testid="agent-running-row">
                {icon(d)}
                <span className="agent-running-bar-text">
                  {d.model ? `${d.label} · ${compactModelLabel(d.model)}` : d.label}
                </span>
                {timing(d)}
                {controls(id, d)}
              </div>
            ))
          : null}
        <div className="agent-running-bar-row">
          {open && live.length > 1 ? null : icon(first)}
          <span className="agent-running-bar-text">{text}</span>
          {live.length === 1 ? timing(first) : null}
          {live.length === 1 ? (
            controls(firstId, first)
          ) : (
            <button
              type="button"
              className="agent-running-bar-btn"
              data-testid="agent-running-bar-toggle"
              aria-label={open ? 'Hide agents' : 'Show agents'}
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              <ChevronDown size={14} aria-hidden className={open ? '' : 'agent-chevron-open'} />
            </button>
          )}
        </div>
        {error ? (
          <div className="agent-running-bar-error" data-testid="agent-running-bar-error">
            {error}
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface DelegateHistoryEvent {
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/**
 * The read-only transcript a Delegate tool row's "Open transcript" opens
 * (spec/14 § Main chat panel — Delegate tool row): the subagent's own
 * message exchange, no composer, no tool calls, no permission cards — a
 * transcript, not a second chat window. Polls while the subagent is still
 * going, the same way the Side threads panel polls a running branch, since
 * nothing broadcasts a subagent's own traffic to this surface.
 */
function DelegateTranscript({
  parentId,
  delegateId,
  status,
}: {
  parentId: string;
  delegateId: string;
  status: DelegateUpdateInfo['status'];
}): JSX.Element {
  const live = status === 'running' || status === 'awaiting-permission';
  const qc = useQueryClient();
  const queryKey = ['delegate-history', parentId, delegateId];
  const { data, isLoading, error } = useQuery({
    queryKey,
    // Each poll asks only for events after the last one held, and appends.
    queryFn: async () => {
      const held = qc.getQueryData<{ events: Array<Record<string, unknown>> }>(queryKey)?.events;
      const last = held?.length ? (held[held.length - 1] as { seq: number }).seq : undefined;
      try {
        const r =
          last === undefined
            ? await api.getDelegateHistory(parentId, delegateId)
            : await api.getDelegateHistory(parentId, delegateId, last + 1);
        return { events: [...(held ?? []), ...r.events] };
      } catch (err) {
        console.error('delegate transcript load failed', { parentId, delegateId }, err);
        throw err;
      }
    },
    refetchInterval: live ? 2000 : false,
    // A failed pull can already have sat out the server's 5s host timeout;
    // the app-wide retry would double that "Loading…" before the error shows.
    retry: false,
  });
  const events = (data?.events ?? []) as unknown as DelegateHistoryEvent[];

  return (
    <div className="delegate-transcript-stream" data-testid="delegate-transcript-stream">
      {isLoading ? <div className="delegate-transcript-loading">Loading…</div> : null}
      {error ? <div className="delegate-transcript-error">Couldn't load transcript.</div> : null}
      {events.map((e) => (
        <div key={e.seq} className={`msg msg-${e.role}`} data-testid="delegate-transcript-msg">
          <div className="content md">
            <Markdown content={e.content} />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * A `view_file` result, rendered where it happened. The page is served from
 * the artifact origin with `Content-Security-Policy: sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox`,
 * and mounted in a `sandbox`ed iframe on top of that — an agent-named file
 * cannot reach the SPA's credential from either side of the boundary.
 *
 * An image is shown at a readable size and expands; an HTML file gets a taller
 * frame, since a page needs room to be a page.
 */
function ViewFileCard({ view, chatId }: { view: ViewFileView; chatId: string }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const isImage = view.kind === 'image';
  const chatHostId = useChatStore((st) => st.chats[chatId]?.hostId ?? '');
  const chatFolder = useChatStore((st) => st.chats[chatId]?.folder ?? '');
  const bridge = getDesktopBridge();
  const localHostBridge = bridge?.localHost;
  const openPathBridge = bridge?.openPath;
  const [localHostId, setLocalHostId] = useState<string | null>(null);
  useEffect(() => {
    if (localHostBridge === undefined || openPathBridge === undefined) return;
    let live = true;
    localHostBridge.status().then(
      (st) => {
        if (live) setLocalHostId(st.hostId);
      },
      (err: unknown) => console.error('local host status failed', err),
    );
    return () => {
      live = false;
    };
  }, [localHostBridge, openPathBridge]);
  // Open file / open folder act on the disk the file was written to, so they
  // are offered only when this Mac's own host owns the chat.
  const canOpen =
    view.absPath !== undefined &&
    openPathBridge !== undefined &&
    localHostId !== null &&
    localHostId === chatHostId;
  const open = (mode: 'file' | 'folder'): void => {
    setOpenError(null);
    (openPathBridge as NonNullable<typeof openPathBridge>)(view.absPath as string, mode).catch(
      (err: unknown) => setOpenError(err instanceof Error ? err.message : String(err)),
    );
  };
  const revealButton = canOpen ? (
    <button
      type="button"
      className="view-file-download"
      data-testid="view-file-open-folder"
      aria-label={`Open folder containing ${view.name}`}
      title="Open folder"
      onClick={() => open('folder')}
    >
      <FolderOpen size={14} aria-hidden />
    </button>
  ) : null;
  const openErrorBox =
    openError !== null ? (
      <div className="view-file-error" data-testid="view-file-open-error" role="alert">
        {openError}
      </div>
    ) : null;
  if (view.kind === 'file') {
    // A file inside the chat's folder opens in a Patch tab (files are served
    // relative to that folder); anything outside keeps the card alone.
    const root = chatFolder.replace(/\/+$/, '');
    const tabPath =
      view.absPath !== undefined && root !== '' && view.absPath.startsWith(root + '/')
        ? view.absPath.slice(root.length + 1)
        : null;
    return (
      <div className="view-file view-file-file" data-testid="view-file" data-kind="file">
        <div className={`view-file-bar${view.previewUrl ? ' has-preview' : ''}`}>
          <FileText size={14} aria-hidden />
          <span className="view-file-name" data-testid="view-file-filename">
            {view.name}
          </span>
          {view.size !== undefined ? (
            <span className="view-file-size" data-testid="view-file-size">
              {formatBytes(view.size)}
            </span>
          ) : null}
          {tabPath !== null ? (
            <button
              type="button"
              className="view-file-download"
              data-testid="view-file-open-tab"
              aria-label={`Open ${view.name} in a tab`}
              title="Open in a tab"
              onClick={() =>
                useUiStore
                  .getState()
                  .openFileInBrowser(
                    { chatId, path: tabPath, name: view.name },
                    { placement: 'tab' },
                  )
              }
            >
              <FileText size={14} aria-hidden />
            </button>
          ) : null}
          {canOpen ? (
            <>
              <button
                type="button"
                className="view-file-download"
                data-testid="view-file-open-file"
                aria-label={`Open ${view.name}`}
                title="Open file"
                onClick={() => open('file')}
              >
                <ExternalLink size={14} aria-hidden />
              </button>
              {revealButton}
            </>
          ) : null}
          <a
            className="view-file-download"
            href={view.url}
            download={view.name}
            data-testid="view-file-download"
            aria-label={`Download ${view.name}`}
            title="Download"
          >
            <Download size={14} aria-hidden />
          </a>
        </div>
        {openErrorBox}
        {view.previewError !== undefined ? (
          <div className="view-file-error" data-testid="view-file-preview-error" role="alert">
            No preview: {view.previewError}
          </div>
        ) : null}
        {view.previewUrl !== undefined ? (
          <iframe
            className={`view-file-frame view-file-preview${expanded ? ' expanded' : ''}`}
            data-testid="view-file-preview"
            src={view.previewUrl}
            title={`Preview of ${view.name}`}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            loading="lazy"
          />
        ) : null}
        {view.previewUrl !== undefined ? (
          <button
            type="button"
            className="view-file-more"
            data-testid="view-file-preview-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        ) : null}
      </div>
    );
  }
  if (view.kind === 'audio') {
    return (
      <div className="view-file view-file-audio" data-testid="view-file" data-kind="audio">
        <div className="view-file-bar">
          <span className="view-file-name">{view.name}</span>
          {revealButton}
          <a
            className="view-file-download"
            href={view.url}
            download={view.name}
            data-testid="view-file-download"
            aria-label={`Download ${view.name}`}
            title="Download"
          >
            <Download size={14} aria-hidden />
          </a>
        </div>
        {openErrorBox}
        <audio
          className="view-file-audio-player"
          data-testid="view-file-audio"
          src={view.url}
          controls
          preload="metadata"
        />
      </div>
    );
  }
  return (
    <div
      className={`view-file view-file-${view.kind}${expanded ? ' expanded' : ''}`}
      data-testid="view-file"
      data-kind={view.kind}
      data-expanded={expanded}
    >
      <div className="view-file-bar">
        {isImage ? (
          <span className="view-file-name">{view.name}</span>
        ) : (
          <button
            type="button"
            className="view-file-name"
            data-testid="view-file-expand"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? 'Shrink' : 'Expand'}
          >
            {view.name}
          </button>
        )}
        {isImage ? (
          <CopyImageButton url={view.url} className="view-file-download view-file-copy" />
        ) : null}
        {revealButton}
        <a
          className="view-file-open"
          href={view.url}
          target="_blank"
          rel="noreferrer"
          data-testid="view-file-open"
        >
          <ExternalLink size={13} aria-hidden />
        </a>
      </div>
      {openErrorBox}
      {isImage ? (
        <button
          type="button"
          className="view-file-img-btn"
          data-testid="view-file-image"
          aria-label={`View ${view.name}`}
          onClick={() => setLightboxOpen(true)}
        >
          <img
            className="view-file-img"
            src={thumbUrl(view.url)}
            alt={view.name}
            loading="lazy"
            decoding="async"
            {...(view.width !== undefined ? { width: view.width } : {})}
            {...(view.height !== undefined ? { height: view.height } : {})}
          />
        </button>
      ) : view.kind === 'video' ? (
        <ChatVideo url={view.url} />
      ) : (
        <iframe
          className="view-file-frame"
          data-testid="view-file-frame"
          src={view.url}
          title={view.name}
          // A PDF is raw application/pdf, not agent-authored markup, and the
          // browser's PDF viewer will not start inside a sandboxed frame.
          {...(view.kind === 'pdf'
            ? {}
            : { sandbox: 'allow-scripts allow-popups allow-popups-to-escape-sandbox' })}
          loading="lazy"
        />
      )}
      {isImage && lightboxOpen ? (
        <ImageLightbox url={view.url} alt={view.name} onClose={() => setLightboxOpen(false)} />
      ) : null}
    </div>
  );
}

// Playback position per video url, so leaving a chat (which unmounts the
// player) pauses the video and coming back resumes from the same spot.
const videoPositions = new Map<string, number>();

function ChatVideo({ url }: { url: string }): JSX.Element {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return undefined;
    const saved = videoPositions.get(url);
    if (saved !== undefined && saved > 0) {
      const restore = (): void => {
        el.currentTime = saved;
      };
      if (el.readyState >= 1) restore();
      else el.addEventListener('loadedmetadata', restore, { once: true });
    }
    return () => {
      el.pause();
      videoPositions.set(url, el.currentTime);
    };
  }, [url]);
  return (
    <video
      ref={ref}
      className="view-file-video"
      data-testid="view-file-video"
      src={url}
      controls
      playsInline
      preload="metadata"
    />
  );
}

function formatFieldScalar(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return String(v);
  return JSON.stringify(v);
}

// File-edit tool-call row: a click-to-open-editor summary plus a chevron
// that toggles the inline diff preview, collapsed by default like every
// other tool call (spec/14 ## Main chat panel: "Tool calls: collapsed by
// default with one-line summary; click to expand"). The chevron and the
// summary are separate click targets — expanding the preview must not also
// open the Monaco editor, and vice versa.
function EditToolCall({
  chatId,
  filePath,
  oldStr,
  newStr,
  summary,
  time,
}: {
  chatId: string;
  filePath: string;
  oldStr: string;
  newStr: string;
  summary: string;
  time: string | undefined;
}): JSX.Element {
  return (
    <ToolDisclosure
      testid="tool-call"
      variant="tool-call-edit"
      state="done"
      summary={summary}
      source="Files"
      time={time}
      attrs={{ 'data-edit': 'true' }}
      detail={
        <>
          <button
            type="button"
            className="tool-call-open-diff link-btn"
            data-testid="tool-call-open-diff"
            onClick={() => {
              void openDiffForFile(chatId, filePath).catch((err) => {
                useUiStore
                  .getState()
                  .pushError(errorCopy.title('editorFailed'), { detail: (err as Error).message });
              });
            }}
          >
            Open diff in editor
          </button>
          <InlineDiff filePath={filePath} oldStr={oldStr} newStr={newStr} />
        </>
      }
    />
  );
}

// Inline read-only unified diff for a file-edit tool, computed from the
// old/new strings carried in the stream's tool-call args (spec/14 ## Main chat
// panel — "inline unified diff view for file-edit tools (read-only preview
// from the stream)"). This is the lightweight in-stream preview; the docked
// Monaco diff editor (opened by clicking the summary) is the full surface.
// Removed lines are prefixed `−`, added lines `+`, colour-coded via the
// existing .diff-del / .diff-add styles.
function InlineDiff({
  filePath,
  oldStr,
  newStr,
}: {
  filePath: string;
  oldStr: string;
  newStr: string;
}): JSX.Element {
  const oldLines = oldStr === '' ? [] : oldStr.replace(/\n$/, '').split('\n');
  const newLines = newStr === '' ? [] : newStr.replace(/\n$/, '').split('\n');
  return (
    <pre className="diff" data-testid="inline-diff" data-path={filePath}>
      <div className="diff-path">{filePath}</div>
      {oldLines.map((line, i) => (
        <div className="diff-line diff-del" data-testid="diff-del-line" key={`del-${i}`}>
          <span className="diff-sign" aria-hidden>
            −
          </span>
          {line}
        </div>
      ))}
      {newLines.map((line, i) => (
        <div className="diff-line diff-add" data-testid="diff-add-line" key={`add-${i}`}>
          <span className="diff-sign" aria-hidden>
            +
          </span>
          {line}
        </div>
      ))}
    </pre>
  );
}

function ToolResult({ entry }: { entry: ChatEventEntry }): JSX.Element {
  return (
    <ToolDisclosure
      testid="tool-result"
      state={entry.toolIsError ? 'failed' : 'done'}
      source={toolSource(entry.tool)}
      summary={toolCallSummary(entry.tool, undefined, chatNameOf, true)}
      detail={<ToolFields value={entry.toolResult} />}
    />
  );
}

// A file-edit call renders its own row with an inline diff, so it is never
// folded into a tool-run group (spec/14 ## Main chat panel — "File-edit calls
// and Monitor calls stay directly in the transcript").
function isEditToolCall(entry: ChatEventEntry): boolean {
  return typeof entry.tool === 'string' && isEditToolCallWire(entry.tool, entry.toolArgs);
}

/**
 * Can this entry be folded into a tool-run group? The call half of the rule is
 * `@patch/wire`'s, shared with mobile and with the host that summarises runs.
 */
function isGroupableToolEntry(entry: ChatEventEntry): boolean {
  if (entry.kind === 'tool_result') return true;
  if (entry.kind !== 'tool_call') return false;
  return isGroupableToolCall(entry.tool, entry.toolArgs);
}

/**
 * A call whose own row is the thing shown — a `view_file`, a notification, a
 * plan card — however the stream spelled the tool's name. Its result is drawn
 * inside that row, never as a second one.
 */
function isViewFileCall(entry: ChatEventEntry): boolean {
  return (
    entry.kind === 'tool_call' &&
    !!entry.tool &&
    (toolLabel(entry.tool) === 'view_file' ||
      toolLabel(entry.tool) === 'link_file' ||
      toolLabel(entry.tool) === 'patch_notify' ||
      toolLabel(entry.tool) === 'patch_agent' ||
      toolLabel(entry.tool) === 'patch_delegate' ||
      sendToCall(entry.tool, entry.toolArgs) !== null ||
      (toolLabel(entry.tool) === 'patch_ask_human' && parseAskHuman(entry.toolArgs) !== null) ||
      (entry.tool === 'TodoWrite' && todoCardItems(entry.toolArgs) !== null))
  );
}

// spec/14 ## Main chat panel — "Tool runs collapse to one row". A consecutive
// run of tool calls + results is one line saying what the batch did: once the
// run has closed, the host's AI summary of it ("Set up the project
// locally"); until then, or if that summary failed, a count of the work by kind ("Ran 3 commands, read 2 files"). Never every call and its target —
// that detail is a click away, not on screen before it's asked for; expanding
// mounts the very same rows the run would have rendered ungrouped. Memoised
// element-wise on its entries: the store keeps the identity of untouched
// entries, so a live turn appending to the tail re-renders only the group it
// lands in, not every group above it.
const ToolGroup = memo(
  function ToolGroup({ entries, chatId }: { entries: ChatEventEntry[]; chatId: string }) {
    const calls = entries.filter((e) => e.kind === 'tool_call');
    // A run that grew out of a call the user already opened starts open.
    const open = calls.some((c) => c.callId !== undefined && toolRowOpen.get(c.callId) === true);
    const ai = useChatStore((s) => {
      const first = calls[0]?.callId;
      return first === undefined ? undefined : s.toolRunSummaries[chatId]?.[first];
    });
    // The summary names the run it was written for; a run this surface cut
    // differently (a rule drift) gets the count, not a label for other calls.
    const matched = labelForRun(
      ai,
      calls.map((c) => c.callId),
    );
    const aiSummary = matched?.summary ?? null;
    const aiError = matched?.error;
    // No label yet (or it failed): the count of work by kind, from the tool
    // calls alone — never the agent's prose.
    const summary = aiSummary ?? toolRunNarrative(calls);
    // A collapsed run hides its calls, so the unreturned one's own spinner is
    // out of sight: surface the oldest still-open call on the run's row.
    const openCallIds = useChatStore((s) => s.chats[chatId]?.openCallIds);
    const turnSince = useChatStore((s) => turnStartOf(s.timelines[chatId]));
    const runningCall = calls.find(
      (c) =>
        c.callId !== undefined &&
        !isQuestionTool(c.tool) &&
        openCallIds?.includes(c.callId) &&
        !entries.some((e) => e.kind === 'tool_result' && e.callId === c.callId),
    );
    // The AI label is a guess written a few calls back and stays vague while a
    // run grows ("Investigating…"), so a chat mid-turn looked stuck. While the
    // run is live, the newest call's own line rides beside it so the row moves.
    const liveCall =
      matched?.live === true || runningCall !== undefined ? calls[calls.length - 1] : undefined;
    const sources = [...new Set(calls.map((c) => toolSource(c.tool)))].join(', ');
    const failedCall = entries.some((e) => e.kind === 'tool_result' && e.toolIsError === true);
    const state: ToolBoxState =
      runningCall !== undefined || matched?.live === true
        ? 'working'
        : aiError !== undefined || failedCall
          ? 'failed'
          : 'done';
    return (
      <ToolDisclosure
        testid="tool-group"
        variant="tool-group"
        defaultOpen={open}
        summary={summary}
        state={state}
        // While the run is live the newest call's own line rides under the
        // label so the row moves; once closed it names where the work came from.
        source={liveCall ? toolCallSummary(liveCall.tool, liveCall.toolArgs, chatNameOf) : sources}
        time={boxTime(calls[0]?.startedAt ?? calls[0]?.at)}
        {...(runningCall ? { runningSince: { at: runningCall.startedAt, turn: turnSince } } : {})}
        {...(runningCall?.tool === 'Bash' && runningCall.callId
          ? { onCancel: () => requestToolCancel(chatId, runningCall.callId!) }
          : {})}
        {...(aiError !== undefined ? { failedReason: aiError } : {})}
        attrs={{
          'data-count': calls.length,
          'data-summary': aiSummary !== null ? 'ai' : aiError !== undefined ? 'failed' : 'count',
        }}
        detail={
          <div className="tool-group-detail">
            {entries.map((e, i) => {
              // Same call+result folding as the ungrouped path: a result that
              // belongs to the call above it renders inside that call's row,
              // not as a second row (it is skipped when reached).
              if (e.kind === 'tool_call') {
                const paired = pairedResult(entries, i, entries.length);
                return (
                  <ToolCall
                    key={`${e.seq}-${i}`}
                    entry={e}
                    {...(paired ? { result: paired } : {})}
                    chatId={chatId}
                  />
                );
              }
              const prev = entries[i - 1];
              if (prev?.kind === 'tool_call' && prev.callId && prev.callId === e.callId)
                return null;
              return <ToolResult key={`${e.seq}-${i}`} entry={e} />;
            })}
          </div>
        }
      />
    );
  },
  (a, b) =>
    a.chatId === b.chatId &&
    a.entries.length === b.entries.length &&
    a.entries.every((e, i) => e === b.entries[i]),
);

/** When the current turn began: the latest user message that is not still queued. */
export function turnStartOf(timeline: readonly ChatEventEntry[] | undefined): number | undefined {
  if (timeline === undefined) return undefined;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]!;
    if (e.kind === 'message' && e.role === 'user' && e.queued !== true) return e.messageAt ?? e.at;
  }
  return undefined;
}

/** A question to the user (`AskUserQuestion` / `patch_ask_human`) waits on them; it is not a tool at work. */
function isQuestionTool(tool: string | undefined): boolean {
  return (
    tool === ASK_USER_QUESTION || (tool !== undefined && toolLabel(tool) === 'patch_ask_human')
  );
}

// spec/14 § Context compression — the compaction boundary as one quiet line.
// The summary text is the host's (spec/02 § Context compression), so every
// surface words it the same way; expanding shows the exact figures behind it.
// Counts the SDK never reported are absent from both, never shown as zero.
function CompactionLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const c = entry.compaction!;
  const rows: [string, string][] = [
    ['Trigger', c.trigger === 'auto' ? 'Automatic' : 'Manual'],
    ['Before', `${c.preTokens.toLocaleString('en-GB')} tokens`],
  ];
  if (c.postTokens !== undefined) {
    rows.push(['After', `${c.postTokens.toLocaleString('en-GB')} tokens`]);
  }
  if (c.durationMs !== undefined) rows.push(['Took', `${(c.durationMs / 1000).toFixed(1)}s`]);
  return (
    <ToolDisclosure
      testid="compaction"
      variant="compaction"
      summary={entry.content ?? ''}
      detail={
        <dl className="compaction-figures">
          {rows.map(([label, value]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
        </dl>
      }
    />
  );
}

// spec/04 § Resume — the chat's provider session is gone. The record stays
// readable and the next message starts a session that knows nothing of it;
// Start a linked chat drafts a new chat whose first message carries the
// context over, visibly, as a provider switch does. Offered only while the
// chat has not already been continued.
function SessionGoneLine({
  entry,
  chatId,
}: {
  entry: ChatEventEntry;
  chatId: string;
}): JSX.Element {
  const navigate = useNavigate();
  const pushError = useUiStore((s) => s.pushError);
  const continued = useChatStore((s) => s.chats[chatId]?.continuedIn !== undefined);
  const [drafting, setDrafting] = useState(false);
  return (
    <div className="mode-change" data-testid="session-gone">
      <span className="mode-change-label">
        {entry.content ?? ''}
        {continued ? null : (
          <>
            {' '}
            <button
              type="button"
              className="turn-error-action"
              data-testid="session-gone-linked-chat"
              disabled={drafting}
              onClick={() => {
                setDrafting(true);
                draftLinkedChat(chatId).then(
                  (path) => navigate(path),
                  (err: unknown) => {
                    setDrafting(false);
                    pushError(errorCopy.title('linkedChatFailed'), {
                      detail: linkedChatError(err),
                    });
                  },
                );
              }}
            >
              Start a linked chat
            </button>
          </>
        )}
      </span>
    </div>
  );
}

// The quiet row left behind when a chat was continued in a linked fresh chat.
function HandoffLinkLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  return (
    <div className="mode-change" data-testid="handoff-link">
      <Link className="mode-change-label" to={`/chats/${entry.linkedChatId ?? ''}`}>
        {entry.content ?? ''}
      </Link>
    </div>
  );
}

// spec/14 § Main chat panel — where the permission mode changed, as one rule
// across the stream. There is nothing behind it to expand: the line IS the
// whole fact, and the mode is named with the agent's own word for it, the same
// as every control that offers the choice.
/** Said in a call: an outline phone in the gutter beside the message, not inside it. */
function CallMark(): JSX.Element {
  return (
    <span className="msg-voice-mark" data-testid="msg-voice" title="Said in a call">
      <Phone size={14} strokeWidth={1.5} aria-label="said in a call" />
    </span>
  );
}

// spec/02 § Per-turn process — words Claude Code put in the agent's mouth. The
// placeholder it writes on resuming a turn that got no reply is named for what
// it means; anything else it injects is shown as itself.
const RESUME_PLACEHOLDER = 'No response requested.';

function SyntheticNoticeLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const text = entry.content ?? '';
  const quoted = `Claude Code inserted “${text}”`;
  return (
    <div className="synthetic-notice" data-testid="synthetic-notice">
      {text === RESUME_PLACEHOLDER ? (
        <>
          <span className="synthetic-notice-source">› Turn interrupted</span>
          <span>{quoted}</span>
        </>
      ) : (
        <span className="synthetic-notice-source">› {quoted}</span>
      )}
    </div>
  );
}

function PermissionModeLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  return (
    <div className="mode-change" data-testid="permission-mode-change">
      <span className="mode-change-label">{entry.content ?? ''}</span>
    </div>
  );
}

// spec/14 § Automations, spec/08 § Action — the trigger prompt/payload that
// spawned this job-linked chat, as one quiet furniture line (same treatment
// as `CompactionLine`) instead of a full user bubble, so a raw webhook
// payload or mustached prompt never reads as if the user typed it. Expanding
// shows the exact text the job service sent.
function JobTriggerLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const summary = systemMessageSummary(
    entry.content ?? '',
    entry.origin === 'machine' ? 'machine' : 'job',
  );
  return (
    <ToolDisclosure
      testid="job-trigger"
      variant="trigger"
      summary={summary}
      detail={<code>{entry.content ?? ''}</code>}
    />
  );
}

// A background agent's result: muted one-liner naming the agent, expanding to
// its reply. `data-agent-id` ties it to the spawn row (same id as its ack).
function AgentReturnLine({ agentReturn }: { agentReturn: AgentReturn }): JSX.Element {
  return (
    <div data-agent-id={agentReturn.id}>
      <ToolDisclosure
        testid="agent-return"
        variant="trigger"
        summary={`Agent returned: ${agentReturn.title}`}
        detail={
          <>
            <button
              type="button"
              data-testid="agent-return-jump"
              onClick={() =>
                document
                  .querySelector(`[data-agent-spawn-id="${agentReturn.id}"]`)
                  ?.scrollIntoView({ block: 'center' })
              }
            >
              Show agent
            </button>
            <div className="content md">
              <Markdown content={agentReturn.reply} />
            </div>
          </>
        }
      />
    </div>
  );
}

// A `patch_send_to` this chat made: "Sent to <chat>" with the message.
function SentToCard({
  chatId,
  parentChatId,
  message,
  failed,
  extraTargets,
}: {
  chatId: string;
  parentChatId: string;
  message: string;
  failed?: boolean;
  extraTargets?: { chatId: string; failed: boolean }[];
}): JSX.Element {
  const name = useChatName(chatId, undefined, parentChatId);
  return (
    <AgentMessageCard
      direction="sent"
      name={name}
      chatId={chatId}
      parentChatId={parentChatId}
      text={message}
      {...(failed ? { status: 'Not sent' } : {})}
      {...(extraTargets ? { extraTargets } : {})}
    />
  );
}

// spec/07 § Send to chat — another chat's answer to what a call sent it.
function CallReplyCard({ reply }: { reply: CallReply }): JSX.Element {
  return reply.chatId === null ? (
    <CallReplyCardBody reply={reply} name={reply.title} />
  ) : (
    <CallReplyNamed reply={reply} chatId={reply.chatId} />
  );
}

function CallReplyNamed({ reply, chatId }: { reply: CallReply; chatId: string }): JSX.Element {
  const name = useChatName(chatId, reply.title);
  return <CallReplyCardBody reply={reply} name={name} chatId={chatId} />;
}

function CallReplyCardBody({
  reply,
  name,
  chatId,
}: {
  reply: CallReply;
  name: string;
  chatId?: string;
}): JSX.Element {
  return (
    <AgentMessageCard
      direction="from"
      name={name}
      {...(chatId ? { chatId } : {})}
      text={reply.text}
      {...(reply.failed ? { status: 'Failed' } : {})}
      testid="call-reply"
    />
  );
}

// Another chat's `patch_send_to` that landed here, tagged with its sender.
function FromChatCard({ send }: { send: ChatSend }): JSX.Element {
  const name = useChatName(send.chatId, send.title);
  return <AgentMessageCard direction="from" name={name} chatId={send.chatId} text={send.message} />;
}

/** A voice turn's `[voice … • …] ` tag is plumbing, not part of what was said. */
function stripVoiceTag(content: string): string {
  return content.replace(/^\[voice[^\]]*\]\s*/, '');
}

// spec/20-hooks.md § On the agent's response, spec/14 § Agent-response
// hooks — a `block` resubmit, named by the hook(s) that forced it; expanding
// shows the exact text (the hook's own analysis/suggestion) the agent
// received, since that IS this turn's content.
function HookTriggerLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const hooks = entry.hookTrigger?.hooks ?? [];
  const names = hooks.map((h) => h.hookName).join(', ');
  return (
    <ToolDisclosure
      testid="hook-trigger"
      variant="trigger"
      summary={names.length > 0 ? `Hook blocked — ${names}` : 'Hook blocked'}
      detail={<code>{entry.content ?? ''}</code>}
    />
  );
}

// spec/04 § Goals — a `not_met` resubmit, the SAME collapsed-furniture
// treatment as a hook's `block` (it is one, functionally): the summary names
// the full reason; expanding shows the exact text, since that IS this
// turn's content (the evaluator's reason, verbatim).
function GoalTriggerLine({ entry }: { entry: ChatEventEntry }): JSX.Element {
  const reason = entry.goalTrigger?.reason ?? '';
  return (
    <ToolDisclosure
      testid="goal-trigger"
      variant="trigger"
      summary={reason.length > 0 ? `Goal not met — ${reason}` : 'Goal not met'}
      detail={<code>{entry.content ?? ''}</code>}
    />
  );
}

// spec/04 § Goals — a goal resolving met/impossible: no turn to attach to (the
// host never resubmits either of these), so this is the plain system-role
// row's own render, collapsed the same way as every other quiet furniture
// line, expanding to the evaluator's full final reason.
function GoalOutcomeLine({ outcome }: { outcome: GoalOutcomeNotice }): JSX.Element {
  const label = outcome.outcome === 'met' ? 'Goal met' : 'Goal impossible';
  return (
    <ToolDisclosure
      testid="goal-outcome"
      variant="trigger"
      summary={label}
      detail={<code>{outcome.reason}</code>}
    />
  );
}

// The agent disputing a goal ruling, and the judge's answer: quiet rows that
// expand to the argument or the judge's reason.
function GoalAppealLine({ appeal }: { appeal: GoalAppealNotice }): JSX.Element {
  const label =
    appeal.result === 'appealed'
      ? 'Goal ruling appealed'
      : appeal.result === 'accepted'
        ? 'Appeal accepted'
        : 'Appeal rejected';
  return (
    <ToolDisclosure
      testid="goal-appeal"
      variant="trigger"
      summary={label}
      detail={<code>{appeal.reason}</code>}
    />
  );
}

/** The shell command a Bash-style permission request is asking to run. */
function permissionCommand(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const command = (args as { command?: unknown }).command;
  return typeof command === 'string' && command.length > 0 ? command : undefined;
}

// Read-only unified diff for a file-edit tool, computed from the old/new
// strings in the tool args (the stream's preview — the real Monaco diff editor
// rail lands separately). Each changed line is prefixed +/− and colour-coded.
/**
 * Where an approved request's tool call has got to. The permission entry carries
 * no call id, so the call is the first later one for the same tool with the same
 * arguments. `null` until that call has arrived.
 */
export function approvedRunState(
  timeline: readonly ChatEventEntry[],
  perm: ChatEventEntry,
): 'running' | 'done' | 'failed' | null {
  const args = JSON.stringify(perm.toolArgs);
  const call = timeline.find(
    (e) =>
      e.kind === 'tool_call' &&
      e.seq > perm.seq &&
      e.tool === perm.tool &&
      JSON.stringify(e.toolArgs) === args,
  );
  if (!call) return null;
  const result = timeline.find((e) => e.kind === 'tool_result' && e.callId === call.callId);
  if (!result) return 'running';
  return result.toolIsError === true ? 'failed' : 'done';
}

function PermissionCard({
  entry,
  chatId,
  onPermission,
  onApproveAll,
}: {
  entry: ChatEventEntry;
  chatId: string;
  onPermission(
    requestId: string,
    approve: boolean,
    answers?: Record<string, string>,
    sessionAllow?: boolean,
    reason?: string,
  ): void;
  onApproveAll(): void;
}): JSX.Element {
  // spec/02 § Permission mode — Plan Mode gates every tool call, including
  // ordinary ones that would never otherwise reach here, because the SDK
  // itself entered it (the agent's own `EnterPlanMode` tool, not something
  // the user chose from the dropdown). The chat exits it on its own once the
  // agent calls `ExitPlanMode`, but that can be a while — this is the
  // impatient-user escape hatch: approve this one AND drop the chat back to
  // bypass for what comes after, in one click instead of two.
  const permissionMode = useChatStore((s) => s.chats[chatId]?.permissionMode);
  const showBypassEscape = permissionMode === 'plan';
  // Under bypass every tool call is already allowed, so a card is only raised
  // for a safety check (e.g. a delete) that a session-wide allow rule does not
  // silence. "Allow all <tool>" would promise something it cannot deliver.
  // Computer use is stored for the host, not the session, so it stays.
  const offerSessionAllow = entry.tool === 'Computer use' || permissionMode !== 'bypassPermissions';
  function approveAndResumeBypass(requestId: string): void {
    onPermission(requestId, true);
    getActiveWs()?.send({ type: 'chat.settings', chatId, permissionMode: 'bypassPermissions' });
  }
  // 1 / 2 / 3 are component-local: only fire while the card is focused so the
  // same keys don't leak into other unrelated UI. `1` approves this request,
  // `2` approves ALL currently-outstanding requests in the chat, `3` denies
  // (spec/14). `2` stays live even when this is the only outstanding request —
  // it then does exactly what `1` does — but the button is only drawn when
  // there is genuinely more than one to sweep (spec/14 § Permission prompts).
  const resolved = entry.permissionResolved;
  // After approval the card is the only thing on screen for this command until
  // it finishes, so it follows the matching tool call: running, then done or failed.
  const runState = useChatStore((s) =>
    resolved === 'approve' && !entry.permissionCancelled
      ? approvedRunState(s.timelines[chatId] ?? EMPTY_TIMELINE, entry)
      : null,
  );
  const pendingApprovalCount = useContext(PendingApprovalCountContext);
  const cardRef = useRef<HTMLDivElement>(null);
  // Auto-focus the card the moment a permission is shown so the documented
  // `1` / `2` / `3` chords (spec/14 ## Keyboard shortcuts → "Permission shown")
  // fire immediately — the user shouldn't have to click into the card first.
  // Mirrors Claude Code's behaviour. Re-focus is keyed on the requestId so a
  // fresh request re-grabs focus; once resolved we release it.
  useEffect(() => {
    if (!resolved && entry.requestId) {
      cardRef.current?.focus();
    }
  }, [resolved, entry.requestId]);
  const [denying, setDenying] = useState(false);
  const [denyReason, setDenyReason] = useState('');
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (!entry.requestId || resolved) return;
    // Typing a reason must not fire the 1/2/3/s shortcuts.
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === '1') {
      e.preventDefault();
      onPermission(entry.requestId, true);
      return;
    }
    if (e.key === '2') {
      e.preventDefault();
      onApproveAll();
      return;
    }
    if (e.key === '3') {
      e.preventDefault();
      setDenying(true);
      return;
    }
    if (e.key === 's' && offerSessionAllow && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      onPermission(entry.requestId, true, undefined, true);
      return;
    }
    if (e.key === '4' && showBypassEscape) {
      e.preventDefault();
      approveAndResumeBypass(entry.requestId);
    }
  }
  return (
    <div
      ref={cardRef}
      className={`permission${resolved ? ` resolved resolved-${resolved}` : ''}`}
      data-testid="permission"
      data-resolved={resolved ?? undefined}
      tabIndex={resolved ? -1 : 0}
      onKeyDown={onKeyDown}
      role="group"
      aria-label="permission request"
    >
      <p>
        <strong>{entry.tool}</strong>
        {entry.permissionDescription ? ` — ${entry.permissionDescription}` : ''}
      </p>
      {permissionCommand(entry.toolArgs) !== undefined ? (
        <pre className="permission-command" data-testid="permission-command">
          {permissionCommand(entry.toolArgs)}
        </pre>
      ) : null}
      {entry.requestId && !resolved && denying ? (
        <form
          className="permission-reason"
          data-testid="permission-reason-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (entry.requestId)
              onPermission(entry.requestId, false, undefined, undefined, denyReason.trim());
          }}
        >
          <input
            type="text"
            autoFocus
            data-testid="permission-reason-input"
            placeholder="Tell Claude why (optional)"
            value={denyReason}
            onChange={(e) => setDenyReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setDenying(false);
              }
            }}
          />
          <button type="submit" data-testid="permission-deny-confirm">
            Deny
          </button>
          <button type="button" onClick={() => setDenying(false)}>
            Cancel
          </button>
        </form>
      ) : null}
      {entry.requestId && !resolved && !denying ? (
        <div className="permission-buttons">
          <button
            type="button"
            onClick={() => entry.requestId && onPermission(entry.requestId, true)}
          >
            Approve <span className="kbd-hint">1</span>
          </button>
          {pendingApprovalCount > 1 ? (
            <button
              type="button"
              data-testid="permission-approve-all"
              onClick={() => onApproveAll()}
            >
              Approve all outstanding <span className="kbd-hint">2</span>
            </button>
          ) : null}
          {offerSessionAllow ? (
            <button
              type="button"
              data-testid="permission-approve-session"
              onClick={() =>
                entry.requestId && onPermission(entry.requestId, true, undefined, true)
              }
            >
              {/* 'Computer use' is COMPUTER_USE_TOOL in the daemon's chatRunner.ts: its
                third option is stored for the host, not the session. */}
              {entry.tool === 'Computer use'
                ? 'Always allow'
                : `Yes, allow all ${entry.tool ?? 'tools'} during this session`}{' '}
              <span className="kbd-hint">s</span>
            </button>
          ) : null}
          <button type="button" data-testid="permission-deny" onClick={() => setDenying(true)}>
            Deny <span className="kbd-hint">3</span>
          </button>
          {showBypassEscape ? (
            <button
              type="button"
              className="permission-bypass-escape"
              data-testid="permission-approve-resume-bypass"
              onClick={() => entry.requestId && approveAndResumeBypass(entry.requestId)}
            >
              Approve &amp; resume bypass <span className="kbd-hint">4</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {resolved ? (
        <p className="permission-outcome" data-testid="permission-outcome">
          {resolved === 'approve'
            ? entry.permissionCancelled
              ? 'Not run: the turn was stopped before your approval arrived'
              : runState === 'running'
                ? 'Approved · running'
                : runState === 'done'
                  ? 'Approved · done'
                  : runState === 'failed'
                    ? 'Approved · failed'
                    : 'Approved'
            : 'Denied'}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The limit notice, as a message in the conversation.
 *
 * It used to be a strip above the transcript reading "Extra usage limit on
 * Default, resuming at 15:40 (in 1 h)", with two explanatory sentences stacked
 * under it. Everything about that was wrong to read. It named the OVERFLOW pool
 * as the limit, which is not a thing anyone spends. It gave a clock time and a
 * unit symbol rather than how long the wait is. And it put three lines of
 * explanation in the chrome, where they sit permanently, instead of one
 * sentence where the reply would have been.
 *
 * So: a bubble under the last message saying which limit you reached and how
 * long it is, counting down, in words. The two things you can DO about it are
 * controls, not prose — turn extra usage on, and choose whether it picks itself
 * back up.
 */
/**
 * The turn is held because its host is in a dark wake (lid shut, waking
 * briefly for maintenance). Not an error: it runs as soon as the host is
 * fully awake, and the notice goes when it does.
 */
function WakeHoldBubble({
  row,
}: {
  row: import('../stores/types.js').ChatRow;
}): JSX.Element | null {
  const host = usePresenceStore((st) =>
    (st.hosts[row.hostId]?.host?.hostName ?? row.hostId).trim(),
  );
  const since = row.waitingForWakeSince ?? null;
  if (since === null) return null;
  return (
    <div className="msg msg-system rate-limit-bubble" data-testid="wake-hold-bar">
      <div className="content">
        <p className="rate-limit-headline">
          Waiting for <strong>{host}</strong> to wake. This turn runs as soon as it does.
        </p>
      </div>
    </div>
  );
}

// The failed-turn line: "Turn failed." plus the reason in words, the retry
// button (withheld's label changes when an unchanged retry cannot work), and
// the host's original text behind a disclosure for diagnosis.
function TurnFailedStatus({
  entry,
  onRetryTurn,
  onContinueTurn,
}: {
  entry: ChatEventEntry;
  onRetryTurn: ((entry: ChatEventEntry) => void) | undefined;
  onContinueTurn: (() => void) | undefined;
}): JSX.Element {
  const detail =
    entry.turnErrorMessage === undefined ? undefined : presentFailure(entry.turnErrorMessage);
  const summary = classifyTurnFailure(entry.turnErrorMessage);
  return (
    <div
      className="delivery-status failed turn-failed"
      data-testid="turn-failed"
      data-failure-kind={summary?.kind}
    >
      <div className="turn-failed-row">
        <span>Turn failed.</span>
        {onRetryTurn ? (
          <button
            type="button"
            className="delivery-retry"
            data-testid="turn-retry"
            onClick={() => onRetryTurn(entry)}
          >
            {summary?.permanent ? 'Retry anyway' : 'Tap to retry'}
          </button>
        ) : null}
        {onContinueTurn && !summary?.permanent ? (
          <button
            type="button"
            className="delivery-retry"
            data-testid="turn-failed-continue"
            onClick={() => onContinueTurn()}
          >
            Continue
          </button>
        ) : null}
      </div>
      {summary !== undefined && summary.kind !== 'unknown' ? (
        <div className="turn-failed-reason" data-testid="turn-failed-reason">
          {summary.headline}
        </div>
      ) : null}
      {detail !== undefined ? (
        <details className="turn-failed-detail" data-testid="turn-failed-detail">
          <summary>Details</summary>
          <pre>{detail}</pre>
        </details>
      ) : null}
    </div>
  );
}

/**
 * The top of a transcript whose older entries are still on the server (spec/05
 * § Loading): coming into view asks for the page before what is shown.
 */
function LoadEarlier({ chatId }: { chatId: string }): JSX.Element | null {
  const more = useChatStore((s) => s.historyMore[chatId] === true);
  const loading = useChatStore((s) => s.historyLoadingEarlier[chatId] === true);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!more || !el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((seen) => {
      if (seen.some((e) => e.isIntersecting)) getActiveWs()?.loadEarlier(chatId);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [chatId, more]);
  if (!more) return null;
  return (
    <div className="load-earlier" data-testid="load-earlier" ref={ref}>
      {loading ? (
        'Loading earlier messages…'
      ) : (
        <button type="button" onClick={() => getActiveWs()?.loadEarlier(chatId)}>
          Load earlier messages
        </button>
      )}
    </div>
  );
}
