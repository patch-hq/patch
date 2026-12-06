// chatStore — chats list, per-chat transcripts and the live event reducer.
// Seeded by `GET /api/chats` (`hydrate`) and kept current by WS events (`applyEvents`).

import { create } from 'zustand';
import { formatReset } from '../lib/usage.js';
import type {
  ChatBranch,
  ReminderEvery,
  StoppedBy,
  SystemContextItem,
  TurnEndCause,
  WireEvent,
} from '@patch/wire';
import { headCodePoints, isHostAway, isTransientChatError, turnEndLine } from '@patch/wire';
import {
  deriveBadge,
  statusOf,
  type ChatRow,
  type DisplayBadge,
  type GoalPlan,
  type FolderRosterEntry,
  type PendingPermission,
  type SectionCounts,
} from './types.js';
import { refreshArtifact } from '../lib/artifactRefresh.js';
import { saveResolution } from '../lib/transcriptCache.js';
import { loadReadState, resetReadWatermark, saveReadWatermark } from '../lib/readState.js';
import { clearComposerDraft } from './composerDraftStore.js';
import { optimisticActions, type OptimisticActions } from './chat/optimistic.js';
import {
  emptyRow,
  isSettled,
  mergeRow,
  mergeSnapshotRow,
  reuseUnchangedRows,
  stateRowFields,
  type RowInput,
} from './chat/rows.js';
import type {
  ChatEventEntry,
  DelegateUpdateInfo,
  ToolRunSummary,
  TurnEndMark,
  VoiceHandoffView,
} from './chat/types.js';

export type {
  ChatEventEntry,
  DelegateUpdateInfo,
  LocalAttachment,
  ToolRunSummary,
  TurnAttempt,
  TurnEndMark,
  VoiceHandoffView,
} from './chat/types.js';

/** Strip the host's `[voice • …]` tag from spoken user turns so the persisted copy reconciles with the clean optimistic echo. */
function stripVoicePrefix(s: string): string {
  return s.replace(/^\[voice(?: hand-off)? • [^\]]+\]\s*/, '');
}

/** Words spoken in a call (tagged `[voice • …]`), as opposed to a hand-off's request. */
function isSpokenInCall(s: string): boolean {
  return /^\[voice • [^\]]+\]/.test(s);
}

/** The voice agent's hand-off to the chat's agent (spec/07). */
function isVoiceHandoff(s: string): boolean {
  return /^\[voice hand-off • [^\]]+\]/.test(s);
}

interface ChatState extends OptimisticActions {
  chats: Record<string, ChatRow>;
  /** True once a `GET /api/chats` snapshot has landed: a missing chat is then an answer, not "still loading". */
  hydrated: boolean;
  /** The rows shown are the device's copy of the list, not yet replaced by the server's. Cleared by `hydrate`. */
  deviceCopy: boolean;
  /** Each chat's track graph from `chat.branches` (spec/04 § Branching); absent until seen. */
  branchGraphs: Record<string, { activeBranchId: string; branches: ChatBranch[] }>;
  /** A side thread's own permission request, keyed `${chatId}::${branchId}`; the main transcript draws only the active track. */
  sideThreadPermissions: Record<string, PendingPermission[]>;
  activeChatId: string | null;
  /** Per-chat event timeline for the main panel. */
  timelines: Record<string, ChatEventEntry[]>;
  /** Where each stopped or interrupted turn ended, by chat then `turnId`; the cause is the server's. */
  turnEnds: Record<string, TurnEndMark[]>;
  /** The latest queue control the server refused; `nonce` makes a repeat a new event. */
  queueRefusal: {
    chatId: string;
    localId: string;
    action: 'unqueue' | 'promote' | 'edit';
    reason: 'delivered' | 'unknown';
    nonce: number;
  } | null;
  /** AI summaries of closed tool runs, keyed by the run's first call id. */
  toolRunSummaries: Record<string, Record<string, ToolRunSummary>>;
  /** Voice hand-off state, keyed by the hand-off's message seq under its chat. */
  voiceHandoffs: Record<string, Record<number, VoiceHandoffView>>;
  /** `patch_delegate` subagent state, keyed by subagent chatId under the parent chat. */
  delegateUpdates: Record<string, Record<string, DelegateUpdateInfo>>;
  /** Every folder with a non-deleted chat, archived included (`GET /api/chats/folders`). */
  folderRoster: FolderRosterEntry[];
  /** Collapsed-section sizes; `null` until the fetch lands, because 0 is a real count. */
  sectionCounts: SectionCounts | null;

  setFolderRoster(roster: FolderRosterEntry[]): void;
  setSectionCounts(counts: SectionCounts): void;
  /** Show the device's copy of the chat list until the server's arrives. No-op once the server has spoken. */
  seedFromDeviceCopy(rows: readonly ChatRow[]): void;
  /** Replace the active roster from a `GET /api/chats` snapshot, keeping local-only state and rows outside the snapshot. */
  hydrate(rows: RowInput[]): void;
  /** Fold rows in without dropping chats already present (archived section, search). */
  mergeChats(rows: RowInput[]): void;
  applyEvent(event: WireEvent): void;
  /** Apply a run of events in order as a single commit. */
  applyEvents(events: WireEvent[]): void;
  /** Locally resolve a pending permission; `answers` is only for `AskUserQuestion`. */
  resolvePermission(
    chatId: string,
    requestId: string,
    decision: 'approve' | 'deny',
    answers?: Record<string, string>,
    /** Set when replaying the device's own cache: do not write it back. */
    opts?: { fromCache?: boolean },
  ): void;
  resolveSideThreadPermission(chatId: string, branchId: string, requestId: string): void;
  /** Move a question card's countdown to the host's reset deadline. */
  updatePermissionExpiry(
    chatId: string,
    requestId: string,
    expiry: { at: number; windowMs: number },
  ): void;
  /** Drop pending permissions before a history read: the replay is the authoritative resync. */
  clearPendingPermissions(chatId: string): void;
  setActiveChat(chatId: string | null): void;
  /** Seed an optimistic row for a chat with no first message yet. No-op if it exists. */
  ensureChat(chatId: string, folder: string): void;
  markRead(chatId: string): void;
  /** Step the read watermark back below the latest seq so the chat reads as unread. */
  markUnread(chatId: string): void;
  /** Optimistic local update of a row; the caller POSTs and reverts on failure. */
  patchRow(chatId: string, patch: Partial<ChatRow>): void;
  setPinned(chatId: string, pinned: boolean): void;
  /** A new goal starts its progress fresh; `null` clears it. */
  setGoal(chatId: string, goal: string | null, plan?: GoalPlan): void;
  /** Clearing the reminder clears its cadence too. */
  setReminder(chatId: string, reminder: string | null, every?: ReminderEvery | null): void;
  /** Drop a chat's transcript because the track changed; the host's replay is the authority. */
  clearTimeline(chatId: string): void;
  /** Chats whose transcript has been asked for and not yet fully delivered. */
  replaying: Record<string, true>;
  setReplaying(chatId: string, on: boolean): void;
  /** Older entries remain on the server above what this chat shows. */
  historyMore: Record<string, boolean>;
  setHistoryMore(chatId: string, more: boolean): void;
  /** Turn ends a history page states, each drawn after the entry at its `seq`; ones already held are kept. */
  noteHistoryTurnEnds(
    chatId: string,
    ends: ReadonlyArray<{
      turnId: string;
      cause: TurnEndCause;
      stoppedBy?: StoppedBy;
      seq: number;
    }>,
  ): void;
  /** An older page is on its way for this chat. */
  historyLoadingEarlier: Record<string, true>;
  setHistoryLoadingEarlier(chatId: string, on: boolean): void;
  /** Nothing in flight any more: the socket that carried the asks is gone. */
  clearReplaying(): void;
  /** Drop a chat row and its timeline (post-DELETE). */
  removeChat(chatId: string): void;
  /** Drop a chat that never came into existence (a refused spawn) and ignore later events naming it. */
  retractChat(chatId: string): void;
  /** Reset (used in tests). */
  _reset(): void;
}

/** Spawns the server refused: later events naming one are ignored (the host's `chat.error` can trail the POST's 400). */
const retractedChatIds = new Set<string>();
/** Chats confirmed by the REST roster or a live chat.spawned event. */
const rosteredChatIds = new Set<string>();
/** `${chatId}::${localId}` of turns whose persisted echo has landed, so a late `chat.queued` is ignored. */
const settledLocalIds = new Set<string>();
const TOMBSTONE_LIMIT = 200;

/** Add to a tombstone set, evicting the oldest entry once full. */
function addBounded(set: Set<string>, key: string): void {
  if (set.size >= TOMBSTONE_LIMIT) {
    const oldest = set.values().next();
    if (!oldest.done) set.delete(oldest.value);
  }
  set.add(key);
}

/** True once a turn's persisted echo has landed (the optimistic entry then loses its `localId`). */
export function isLocalIdSettled(chatId: string, localId: string): boolean {
  return settledLocalIds.has(`${chatId}::${localId}`);
}

/** A turn's move to another account, with when the spent one comes back. */
export function accountSwitchLine(sw: { from: string; to: string; until?: number }): string {
  const back = sw.until !== undefined ? ` until ${formatReset(sw.until)}` : ' of credit';
  return `Switched from ${sw.from} to ${sw.to} — ${sw.from} is out${back}`;
}

/**
 * How many tool calls the running turn had made when a message landed in it:
 * the tool calls since the last user message that started a turn.
 */
function stepsInCurrentTurn(
  list: readonly ChatEventEntry[] | undefined,
  ignoreIndex?: number,
): number {
  if (!list) return 0;
  let steps = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if (i === ignoreIndex) continue;
    const e = list[i]!;
    if (e.kind === 'message' && e.role === 'user' && e.midTurn !== true && e.queued !== true) break;
    if (e.kind === 'tool_call') steps++;
  }
  return steps;
}

/** Chats whose last failure the host reported it is retrying (outlives one applyEvent). */
const retryingChats = new Set<string>();

export const useChatStore = create<ChatState>((set, get) => ({
  ...optimisticActions(set, get),
  chats: {},
  hydrated: false,
  deviceCopy: false,
  branchGraphs: {},
  replaying: {},
  historyMore: {},
  historyLoadingEarlier: {},
  sideThreadPermissions: {},
  activeChatId: null,
  timelines: {},
  turnEnds: {},
  queueRefusal: null,
  toolRunSummaries: {},
  voiceHandoffs: {},
  delegateUpdates: {},
  folderRoster: [],
  sectionCounts: null,

  setFolderRoster(roster) {
    set({ folderRoster: roster });
  },

  setSectionCounts(counts) {
    set({ sectionCounts: counts });
  },

  seedFromDeviceCopy(rows) {
    const state = get();
    if (state.hydrated) return;
    // A row a live frame already delivered is newer than the copy: keep it.
    const next: Record<string, ChatRow> = {};
    for (const r of rows) next[r.chatId] = r;
    set({ chats: { ...next, ...state.chats }, deviceCopy: true });
  },

  hydrate(rows) {
    // Runs on every `GET /api/chats` (cold start and refetches), so it keeps the
    // local-only state a snapshot does not carry: read watermark, live seq, pending permissions.
    const prev = get().chats;
    rosteredChatIds.clear();
    for (const row of rows) rosteredChatIds.add(row.chatId);
    const persistedRead = loadReadState();
    const next: Record<string, ChatRow> = {};
    for (const r of rows) {
      const existing = prev[r.chatId];
      const merged = mergeSnapshotRow(existing, r, persistedRead[r.chatId]);
      if (existing) {
        // A snapshot older than the row holds must not roll live activity or status back.
        if (r.lastUpdated < existing.lastUpdated) {
          merged.lastUpdated = existing.lastUpdated;
          if (existing.chatStatus) merged.chatStatus = existing.chatStatus;
        } else if (isSettled(r.chatStatus?.state)) merged.openCallIds = [];
      }
      next[r.chatId] = merged;
    }
    // The snapshot leaves out archived, deleted, hidden and snoozed chats (they load by
    // section), so keep those; an active row missing from it really is gone.
    const now = Date.now();
    for (const [id, existing] of Object.entries(prev)) {
      if (next[id]) continue;
      const outsideSnapshot =
        existing.status === 'archived' ||
        existing.status === 'deleted' ||
        existing.hidden === true ||
        (existing.snoozedUntil !== null && existing.snoozedUntil > now);
      if (outsideSnapshot) next[id] = existing;
    }
    set({ chats: next, hydrated: true, deviceCopy: false });
  },

  mergeChats(rows) {
    const prev = get().chats;
    const persistedRead = loadReadState();
    const next: Record<string, ChatRow> = { ...prev };
    for (const r of rows)
      next[r.chatId] = mergeSnapshotRow(prev[r.chatId], r, persistedRead[r.chatId]);
    set({ chats: next });
  },

  applyEvent(event) {
    get().applyEvents([event]);
  },

  applyEvents(events) {
    if (events.length === 0) return;
    const state = get();
    const chats = { ...state.chats };
    const timelines = { ...state.timelines };
    // spec/04 § Branching — reassigned only by `chat.branches`, so an ordinary
    // event hands zustand the SAME container and never invalidates a subscriber.
    let branchGraphs = state.branchGraphs;
    // Reassigned only by a turn end / queue refusal, for the same reason.
    let turnEnds = state.turnEnds;
    let queueRefusal = state.queueRefusal;
    // Note how a turn ended, once per `turnId`, anchored to the transcript as it
    // stands (the last settled entry). Replays and re-sent statuses add nothing.
    const noteTurnEnd = (
      chatId: string,
      turnId: string,
      end: { cause: TurnEndCause; stoppedBy?: StoppedBy },
    ): void => {
      if (turnEndLine(end) === null) return;
      if (turnEnds[chatId]?.some((m) => m.turnId === turnId)) return;
      const tl = timelines[chatId] ?? [];
      let anchor: TurnEndMark['anchor'] = null;
      for (let i = tl.length - 1; i >= 0; i--) {
        const e = tl[i]!;
        if (e.queued) continue;
        anchor = { seq: e.seq, ...(e.localId !== undefined ? { localId: e.localId } : {}) };
        break;
      }
      turnEnds = {
        ...turnEnds,
        [chatId]: [
          ...(turnEnds[chatId] ?? []),
          {
            turnId,
            cause: end.cause,
            ...(end.stoppedBy !== undefined ? { stoppedBy: end.stoppedBy } : {}),
            anchor,
          },
        ],
      };
    };
    // Reassigned only by a side-thread-tagged `chat.permission_request`, for
    // the same reason.
    let sideThreadPermissions = state.sideThreadPermissions;
    // Reassigned only by `chat.tool_run_summary`, for the same reason.
    let toolRunSummaries = state.toolRunSummaries;
    // Reassigned only by `chat.voice_handoff`, for the same reason.
    let voiceHandoffs = state.voiceHandoffs;
    // Reassigned only by `chat.delegate_update`, for the same reason.
    let delegateUpdates = state.delegateUpdates;
    // Whether the batch changed the store: a batch of unhandled events must not commit.
    let changed = false;
    // Timelines already copied in this batch, so a long replay appends in place instead of going quadratic.
    const copied = new Set<string>();

    function ensureRow(chatId: string, folder?: string): ChatRow {
      const existing = chats[chatId];
      if (existing) return existing;
      const created = emptyRow(chatId, folder ?? '');
      chats[chatId] = created;
      return created;
    }

    /** This batch's private, mutable copy of a chat's timeline. */
    function ownTimeline(chatId: string): ChatEventEntry[] {
      if (!copied.has(chatId)) {
        timelines[chatId] = timelines[chatId] ? [...timelines[chatId]] : [];
        copied.add(chatId);
      }
      return timelines[chatId]!;
    }

    // Insert a live entry just before the trailing queued (type-ahead) messages, which stay below the live transcript.
    /**
     * An entry's place is its seq, the number it was given when it happened:
     * it goes ahead of the first entry with a later seq, whenever it arrives.
     * With none later it goes at the end, ahead of any queued messages.
     */
    function insertLive(list: ChatEventEntry[], entry: ChatEventEntry): void {
      let at = list.length;
      while (at > 0 && list[at - 1]?.queued) at--;
      if (entry.seq >= 0) {
        // Only committed entries have a place by seq: a message still being
        // sent (`localId`) or streamed sits at the end until it is committed.
        const later = list.findIndex(
          (e) => e.seq > entry.seq && e.localId === undefined && e.streaming !== true,
        );
        if (later >= 0) at = later;
      }
      list.splice(at, 0, entry);
    }

    function pushTimeline(chatId: string, entry: ChatEventEntry): void {
      insertLive(ownTimeline(chatId), entry);
    }

    /**
     * Drop the chat's TRANSIENT error entries (`isTransientChatError` —
     * currently only `daemon_unavailable`).
     *
     * Called when the host speaks for this chat again with a non-`errored`
     * activity: the link is back and the turn has resumed or finished, so the
     * "Connection to the host was lost" card is describing a condition that
     * is over. Leaving it made a two-second blip look like a permanent failure
     * in the transcript (spec/04 § Activity).
     *
     * NOT a fallback: only the code that the server itself invents out-of-band
     * for a link drop is removable. A real turn failure (`sdk_error`,
     * `claude_oauth_missing`, …) is an outcome and stays put forever.
     */
    function clearTransientErrors(chatId: string, alsoRetried = false): void {
      // `alsoRetried`: the host said this failure was being retried, and the
      // retry is now running — a standalone `sdk_error` card that could not be
      // attached to a bubble is just as over as a lost-link card.
      const removable = (e: ChatEventEntry): boolean =>
        e.kind === 'error' &&
        (isTransientChatError(e.errorCode) || (alsoRetried && e.errorCode === 'sdk_error'));
      const held = timelines[chatId];
      if (!held?.some(removable)) return;
      const list = ownTimeline(chatId);
      let last: ChatEventEntry | undefined;
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i]!;
        if (removable(e)) {
          last ??= e;
          list.splice(i, 1);
        }
      }
      // Filed on that attempt's record so the `< >` pager can still reach it (spec/12).
      if (last === undefined) return;
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i]!;
        // A type-ahead message parked BELOW the live transcript never ran, so
        // it is not what failed — the failed turn is the last one that did.
        if (e.kind !== 'message' || e.role !== 'user' || e.queued === true) continue;
        const prior = e.attempts ?? [{ seq: e.seq }];
        const tail = prior[prior.length - 1]!;
        // Already filed (a second `chat.state` for the same recovery) — an
        // attempt has ONE outcome and the first one recorded is the real one.
        if (tail.error !== undefined) return;
        list[i] = {
          ...e,
          attempts: [
            ...prior.slice(0, -1),
            {
              ...tail,
              error: last.content,
              ...(last.errorCode !== undefined ? { errorCode: last.errorCode } : {}),
            },
          ],
        };
        return;
      }
    }

    /**
     * Fold a host RE-SEND of a turn onto the bubble that turn already has
     * (spec/12 § A turn is owed until it settles).
     *
     * The host re-sends an owed turn itself — on restart (`resumeInterruptedTurns`)
     * and on every rung of the SDK-error ladder — and each re-send is a real,
     * separately-persisted user message with its own seq. Rendered naively that
     * is the same sentence on screen once per attempt, which is what the user
     * photographed: one question, three identical bubbles, a red card between
     * the first two. So the copy folds in as an ATTEMPT of the turn already
     * drawn rather than as a message of its own.
     *
     * Folding is also what makes the failure TEMPORARY. The turn is running
     * again, so the marks that said it had failed come off — and the transient
     * card that stood for the attempt that died moves onto that attempt's own
     * record, where the `< >` pager can still reach it. Nothing is hidden; it
     * stops being the headline.
     *
     * The re-send's own captured `<system-reminder>` blocks (spec/02 §
     * System-reminder disclosure) join the bubble's disclosures in the same
     * step. A restart re-send carries the restart notice, and folding the
     * attempt without it hid exactly the block that disclosure exists for.
     *
     * Returns false when there is no bubble to fold onto (the original scrolled
     * out of a trimmed timeline). The caller then appends the message normally —
     * A persisted user turn is never swallowed.
     */
    function foldRetryAttempt(
      chatId: string,
      seq: number,
      retryOfSeq: number,
      systemContext: SystemContextItem[] | undefined,
    ): boolean {
      const isAnchor = (e: ChatEventEntry): boolean =>
        e.kind === 'message' &&
        e.role === 'user' &&
        (e.seq === retryOfSeq || (e.attempts?.some((a) => a.seq === retryOfSeq) ?? false));
      if (!timelines[chatId]?.some(isAnchor)) return false;
      const anchorIdx = timelines[chatId]!.findIndex(isAnchor);
      const anchor = timelines[chatId]![anchorIdx]!;
      const prior = anchor.attempts ?? [{ seq: anchor.seq }];
      // Idempotent: a replay hands the same re-send back, and an attempt must
      // not be counted twice (that is how "Retried twice" becomes a lie).
      if (prior.some((a) => a.seq === seq)) return true;
      // The user's own Retry opened a placeholder attempt; this is its echo.
      const lastPrior = prior[prior.length - 1]!;
      const withoutPending = lastPrior.pending ? prior.slice(0, -1) : prior;
      // A generic `sdk_error` is marked on the bubble itself; it belongs to the previous attempt.
      const settled = withoutPending.map((a, i) =>
        i !== withoutPending.length - 1 ||
        a.error !== undefined ||
        anchor.turnFailed !== true ||
        anchor.turnErrorMessage === undefined
          ? a
          : { ...a, error: anchor.turnErrorMessage, errorCode: 'sdk_error' },
      );
      const updated = ownTimeline(chatId);
      updated[updated.findIndex(isAnchor)] = {
        ...anchor,
        attempts: [...settled, { seq }],
        // The turn is in flight again, so every mark that said it had stopped
        // is describing a condition that is over.
        turnFailed: false,
        turnErrorMessage: undefined,
        turnFailedSeq: undefined,
        deliveryPending: false,
        deliveryFailed: false,
        ...(systemContext && systemContext.length > 0
          ? { systemContext: [...(anchor.systemContext ?? []), ...systemContext] }
          : {}),
      };
      return true;
    }

    for (const event of events) {
      // A retracted chat never existed: its late `chat.error` must not rebuild the row.
      if (
        'chatId' in event &&
        typeof event.chatId === 'string' &&
        retractedChatIds.has(event.chatId)
      ) {
        continue;
      }
      // Host refusals addressed to `pending-spawn` become a toast, not a chat.
      if (event.type === 'chat.error' && event.chatId === 'pending-spawn') continue;
      // Once the roster is known, a bare state frame cannot create a chat (stale host replays recreated phantom rows).
      if (
        event.type === 'chat.state' &&
        state.hydrated &&
        !rosteredChatIds.has(event.chatId) &&
        chats[event.chatId] === undefined
      ) {
        // A chat-index entry (with feed position) naming the chat is the account's word that it is listed; a host replay carries none.
        if (event.feedPos === undefined || event.status !== 'active') continue;
        rosteredChatIds.add(event.chatId);
      }
      // Chat-scoped frames are evidence about an existing chat; only `chat.spawned` creates one.
      if (
        event.type !== 'chat.spawned' &&
        'chatId' in event &&
        typeof event.chatId === 'string' &&
        state.hydrated &&
        !rosteredChatIds.has(event.chatId) &&
        chats[event.chatId] === undefined
      ) {
        continue;
      }
      // An error is the outcome of a turn in an existing chat and must not manufacture a row.
      if (
        event.type === 'chat.error' &&
        state.hydrated &&
        !rosteredChatIds.has(event.chatId) &&
        chats[event.chatId] === undefined
      ) {
        continue;
      }
      // A replayed invalid-session error for a chat no longer in the roster is discarded rather than drawn as a phantom row.
      if (
        event.type === 'chat.error' &&
        event.error.code === 'claude_session_invalid' &&
        !rosteredChatIds.has(event.chatId)
      ) {
        delete chats[event.chatId];
        delete timelines[event.chatId];
        continue;
      }
      switch (event.type) {
        case 'chat.spawned': {
          rosteredChatIds.add(event.chatId);
          // A chat this surface has never seen may be one of the archived or
          // hidden chats a reconnecting host re-announces; its status is only
          // known once its `chat.state` lands, which can be a batch later.
          const unseen = chats[event.chatId] === undefined;
          const row = ensureRow(event.chatId, event.folder);
          chats[event.chatId] = {
            ...row,
            ...(unseen ? { awaitingState: true } : {}),
            hostId: event.hostId,
            folder: event.folder,
            // Set once at spawn; absent means no job.
            jobId: event.jobId ?? row.jobId ?? null,
            ...(event.parentChatId !== undefined ? { parentChatId: event.parentChatId } : {}),
            ...(event.parentChatName !== undefined ? { parentChatName: event.parentChatName } : {}),
            // Set once at spawn; absent means unknown.
            model: event.model ?? null,
          };
          break;
        }
        case 'chat.state': {
          const row = ensureRow(event.chatId, event.folder);
          // `lastUpdated` is host-owned and only ever set from state frames,
          // so an older one is a replay/race, not news.
          if (event.lastUpdated < row.lastUpdated) break;
          // The chat's status is the server's (spec/05 § Chat status): stored
          // as sent, never worked out or overridden here.
          const state = event.chatStatus?.state ?? row.chatStatus?.state;
          chats[event.chatId] = mergeRow(row, {
            ...stateRowFields(event),
            ...(event.lastMessageSeq !== undefined
              ? { lastMessageSeq: Math.max(row.lastMessageSeq ?? -1, event.lastMessageSeq) }
              : {}),
            awaitingState: false,
            // A settled chat has no call in flight; a result that never arrived would keep one spinning.
            openCallIds: isSettled(state) ? [] : (row.openCallIds ?? []),
            // Both are `chat.state` frames' own, so the host's `chatStatus` is stored as sent.
            chatStatus: event.chatStatus ?? row.chatStatus,
          });
          // The status states how the last turn ended; a stop or interruption is
          // noted once, by its turn, however many times the status is re-sent.
          if (event.chatStatus?.lastEnd) {
            noteTurnEnd(event.chatId, event.chatStatus.lastEnd.turnId, event.chatStatus.lastEnd);
          }
          // The host speaking again with anything but `errored` resolves the server's host-link-lost notice; nothing else clears it.
          if (!isHostAway(event.chatStatus ?? row.chatStatus)) {
            clearTransientErrors(event.chatId, retryingChats.has(event.chatId));
          }
          if (event.turnRetrying === true) retryingChats.add(event.chatId);
          else retryingChats.delete(event.chatId);
          // The host reporting `running` again means a turn marked failed is back in flight; only the newest user message can be that turn.
          if (state === 'running') {
            const held = timelines[event.chatId];
            if (held) {
              let newest = -1;
              for (let i = held.length - 1; i >= 0; i--) {
                const e = held[i]!;
                if (e.kind === 'message' && e.role === 'user' && !e.queued) {
                  newest = i;
                  break;
                }
              }
              if (newest >= 0 && held[newest]!.turnFailed === true) {
                const list = ownTimeline(event.chatId);
                const failed = list[newest]!;
                list[newest] = {
                  ...failed,
                  turnFailed: false,
                  turnErrorMessage: undefined,
                  turnFailedSeq: undefined,
                };
                // The failure is history, not noise: keep it as its own row so
                // an automatic continue cannot make the error vanish unseen.
                if (failed.turnFailedSeq !== undefined && failed.turnErrorMessage !== undefined) {
                  list.push({
                    seq: failed.turnFailedSeq,
                    kind: 'error',
                    errorCode: 'sdk_error',
                    content: failed.turnErrorMessage,
                    at: Date.now(),
                  });
                }
              }
            }
          }
          // A chat that is not running cannot be holding anything behind a turn
          // (the server's QueueTracker applies the same rule). `chat.dequeued`
          // is live-only, so a missed one would leave the message QUEUED for good.
          if (state === 'idle') {
            const held = timelines[event.chatId];
            if (held?.some((e) => e.queued === true)) {
              timelines[event.chatId] = held.map((e) =>
                e.queued === true ? { ...e, queued: false } : e,
              );
            }
          }
          break;
        }
        case 'chat.message_delta': {
          // Accumulate live text into one in-flight streaming entry, matched by the `streaming` flag, not seq: replayed seqs can collide with the canonical `messageSeq`.
          const row = ensureRow(event.chatId);
          chats[event.chatId] = {
            ...row,
            lastSeq: Math.max(row.lastSeq, event.messageSeq),
          };
          const existingList = timelines[event.chatId];
          const list = existingList ? [...existingList] : [];
          const idx = list.findIndex(
            (e) => e.kind === 'message' && e.role === 'assistant' && e.streaming === true,
          );
          if (idx >= 0) {
            const prev = list[idx]!;
            const content = (prev.content ?? '') + event.delta;
            list[idx] = { ...prev, content, seq: event.messageSeq, streaming: true };
            // Do not touch `preview`: it is the durable first-user-message label.
          } else {
            insertLive(list, {
              seq: event.messageSeq,
              kind: 'message',
              role: 'assistant',
              content: event.delta,
              streaming: true,
              at: Date.now(),
            });
            // Preview is left untouched here too — see the note above.
          }
          timelines[event.chatId] = list;
          break;
        }
        case 'chat.message': {
          const heldRow = ensureRow(event.chatId);
          // Only a real agent message makes a chat unread: not your own message,
          // a system line (call summary, mode change), a note or a failure card.
          const row =
            event.role === 'assistant' && !event.error && event.content.trim() !== ''
              ? { ...heldRow, lastMessageSeq: Math.max(heldRow.lastMessageSeq ?? -1, event.seq) }
              : heldRow;
          // A failure the host raised (a failed turn, a damaged transcript) is
          // an error card, never a plain paragraph that reads as the model
          // talking. (seq, kind) is its identity so a repeated replay draws it once.
          if (event.error) {
            chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
            const held = timelines[event.chatId];
            if (held?.some((e) => e.kind === 'error' && e.seq === event.seq)) break;
            pushTimeline(event.chatId, {
              seq: event.seq,
              kind: 'error',
              content: event.content,
              at: Date.now(),
            });
            break;
          }
          // A boundary or mode change is transcript furniture, identified by (seq, kind); never streamed or reconciled.
          if (event.permissionModeChange !== undefined) {
            chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
            const list = timelines[event.chatId];
            if (list?.some((e) => e.kind === 'permission_mode' && e.seq === event.seq)) break;
            pushTimeline(event.chatId, {
              seq: event.seq,
              kind: 'permission_mode',
              content: event.content,
              permissionMode: event.permissionModeChange,
              ...(event.permissionModeChangeAutomatic
                ? { permissionModeChangeAutomatic: true }
                : {}),
              at: Date.now(),
            });
            break;
          }
          // spec/04 § Resume — the provider session is gone: a divider saying the
          // model's memory of the chat ends here, with Start a linked chat.
          if (event.role === 'system' && event.sessionGone === true) {
            chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
            const list = timelines[event.chatId];
            if (list?.some((e) => e.kind === 'session_gone' && e.seq === event.seq)) break;
            pushTimeline(event.chatId, {
              seq: event.seq,
              kind: 'session_gone',
              content: event.content,
              at: Date.now(),
            });
            break;
          }
          // Provider-switch divider and continued-in row: furniture identified by (seq, kind).
          if (
            event.role === 'system' &&
            (event.sessionChange?.handoff !== undefined || event.handoffLink !== undefined)
          ) {
            chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
            const kind = event.handoffLink ? 'handoff_link' : 'handoff';
            const list = timelines[event.chatId];
            if (list?.some((e) => e.kind === kind && e.seq === event.seq)) break;
            pushTimeline(event.chatId, {
              seq: event.seq,
              kind,
              content: event.content,
              ...(event.handoffLink ? { linkedChatId: event.handoffLink.chatId } : {}),
              at: Date.now(),
            });
            break;
          }
          if (event.compaction) {
            chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
            const list = timelines[event.chatId];
            if (list?.some((e) => e.kind === 'compaction' && e.seq === event.seq)) break;
            pushTimeline(event.chatId, {
              seq: event.seq,
              kind: 'compaction',
              content: event.content,
              compaction: event.compaction,
              at: Date.now(),
            });
            break;
          }
          // Voice turns carry the host's `[voice • …]` tag — strip it for both
          // display and reconcile (the optimistic echo is the clean transcript).
          const content =
            event.role === 'user' || event.role === 'assistant'
              ? stripVoicePrefix(event.content)
              : event.content;
          // Said in a call: the user's own words, or the fast voice's reply (the
          // host tags both). A hand-off request is not spoken words.
          const spoken = isSpokenInCall(event.content);
          // Finalise the in-flight streaming entry in place rather than appending a duplicate.
          if (event.role === 'assistant') {
            const existing = timelines[event.chatId];
            const sidx = existing
              ? existing.findIndex(
                  (e) => e.kind === 'message' && e.role === 'assistant' && e.streaming === true,
                )
              : -1;
            // Only a reply at or past the streaming one finishes it; an earlier re-read is a different message.
            if (sidx >= 0 && existing && event.seq >= existing[sidx]!.seq) {
              const updated = [...existing];
              updated[sidx] = {
                ...updated[sidx]!,
                content,
                seq: event.seq,
                streaming: false,
                ...(spoken ? { voice: true } : {}),
                ...(spoken && event.unspoken ? { unspoken: event.unspoken } : {}),
                ...(event.createdAt !== undefined ? { messageAt: event.createdAt } : {}),
              };
              timelines[event.chatId] = updated;
              chats[event.chatId] = {
                ...row,
                // Preview stays the durable first-user-message label — an
                // assistant reply must never overwrite it (see chat.message_delta).
                lastSeq: Math.max(row.lastSeq, event.seq),
              };
              break;
            }
          }
          // Do not touch `lastUpdated`: the host owns it, and a history read would reset it to now.
          chats[event.chatId] = {
            ...row,
            // Durable first-user-message label: seed it ONCE from the first user
            // message and never let a later message (user or assistant) overwrite
            // it, so the sidebar row preview stays stable instead of flipping.
            preview:
              row.preview ?? (event.role === 'user' ? headCodePoints(content, 140) : row.preview),
            lastSeq: Math.max(row.lastSeq, event.seq),
            // A user message after a call means that call is over: a cancelled
            // call never gets a tool_result, so a replay would otherwise
            // reopen it and its row would tick forever.
            ...(event.role === 'user' && event.retryOfSeq === undefined ? { openCallIds: [] } : {}),
          };
          // The host is re-sending a turn already drawn: fold it onto that bubble as another attempt (spec/12).
          if (event.role === 'user' && event.retryOfSeq !== undefined) {
            if (foldRetryAttempt(event.chatId, event.seq, event.retryOfSeq, event.systemContext))
              break;
            // The named bubble is not here: render it as its own message rather than hide a persisted one.
          }
          // Already held: a transcript can be delivered twice (open plus connect, both from `fromSeq: -1`). The (seq, role, content) triple is the identity; content is part of the key because replayed seqs can collide with live ones.
          {
            const list = timelines[event.chatId];
            const held = list
              ? list.findIndex(
                  (e) =>
                    e.kind === 'message' &&
                    e.seq === event.seq &&
                    e.role === event.role &&
                    // Replies and in-call words match by seq; a typed user turn must also match on text.
                    (event.role === 'assistant' || spoken || e.content === content) &&
                    e.localId === undefined &&
                    e.streaming !== true,
                )
              : -1;
            if (held >= 0 && list) {
              // The same message at the same seq, as last written: a spoken
              // reply is changed in place (more words, a cut, a correction).
              const updated = [...list];
              updated[held] = {
                ...updated[held]!,
                // A typed message keeps what was typed; a reply, and words spoken
                // in a call, are as last written.
                ...(event.role === 'assistant' || spoken ? { content } : {}),
                ...(spoken ? { voice: true } : {}),
                ...(spoken ? { unspoken: event.unspoken } : {}),
                ...(event.createdAt !== undefined ? { messageAt: event.createdAt } : {}),
                ...(event.attachments && event.attachments.length > 0
                  ? { attachments: event.attachments }
                  : {}),
              };
              timelines[event.chatId] = updated;
              break;
            }
          }
          // Reconcile an optimistic outgoing message with its persisted echo and promote it to the real seq.
          if (event.role === 'user') {
            const list = timelines[event.chatId];
            // `localId` is the turn's identity: match it first, content only for an echo that carries none (other surface, older host).
            const byLocalId =
              event.localId === undefined || !list
                ? -1
                : list.findIndex((e) => e.kind === 'message' && e.localId === event.localId);
            const idx =
              byLocalId >= 0
                ? byLocalId
                : // An echo that names a localId is a different turn from any
                  // pending one (a replayed earlier same-text message, another
                  // surface): folding it in moved the pending bubble up the
                  // transcript, and the real echo then re-added it at the tail.
                  list && event.localId === undefined
                  ? list.findIndex(
                      (e) =>
                        e.localId !== undefined &&
                        e.kind === 'message' &&
                        e.role === 'user' &&
                        e.content === content &&
                        // A turn still uploading has not been sent, so no
                        // persisted copy can be its echo — a same-text turn
                        // from another surface must not swallow it.
                        e.upload === undefined,
                    )
                  : -1;
            // A voice note's empty "Transcribing…" placeholder cannot match by content: fold the echo into it (at most one is in flight per chat).
            const transcribingIdx =
              idx >= 0 || !list
                ? -1
                : list.findIndex(
                    (e) => e.kind === 'message' && e.role === 'user' && e.transcribing === true,
                  );
            const finalIdx = idx >= 0 ? idx : transcribingIdx;
            const prev = finalIdx >= 0 && list ? list[finalIdx] : undefined;
            if (prev && list) {
              const updated = [...list];
              // The persisted echo confirms delivery — drop any delivery marks.
              // Remember the turn has settled: a `chat.queued` for it can still
              // arrive after this echo and must not draw a second QUEUED bubble.
              if (prev.localId !== undefined)
                addBounded(settledLocalIds, `${event.chatId}::${prev.localId}`);
              updated[finalIdx] = {
                ...prev,
                content,
                seq: event.seq,
                localId: undefined,
                transcribing: false,
                deliveryPending: false,
                deliveryFailed: false,
                // The persisted copy only exists once the turn has left the queue.
                // `chat.dequeued` is live-only, so a surface that missed it would
                // otherwise keep showing a delivered message as queued.
                queued: false,
                ...(event.midTurn
                  ? { midTurn: true, midTurnStep: stepsInCurrentTurn(list, finalIdx) }
                  : {}),
                ...(spoken ? { voice: true } : {}),
                ...(event.createdAt !== undefined ? { messageAt: event.createdAt } : {}),
                ...(event.systemContext && event.systemContext.length > 0
                  ? { systemContext: event.systemContext }
                  : {}),
                ...(event.jobTrigger ? { jobTrigger: true } : {}),
                ...(event.origin === 'machine' ? { origin: 'machine' as const } : {}),
                ...(event.hookTrigger ? { hookTrigger: event.hookTrigger } : {}),
                ...(event.goalTrigger ? { goalTrigger: event.goalTrigger } : {}),
              };
              timelines[event.chatId] = updated;
              break;
            }
          }
          pushTimeline(event.chatId, {
            seq: event.seq,
            kind: 'message',
            role: event.role,
            // spec/10 § Backend credentials — a turn that moved to another
            // account because the last ran out. The host's line carries no
            // time; the reset is shown here, in the reader's own zone.
            content: event.accountSwitch ? accountSwitchLine(event.accountSwitch) : content,
            ...(event.attachments && event.attachments.length > 0
              ? { attachments: event.attachments }
              : {}),
            ...(event.midTurn
              ? { midTurn: true, midTurnStep: stepsInCurrentTurn(timelines[event.chatId]) }
              : {}),
            ...(event.createdAt !== undefined ? { messageAt: event.createdAt } : {}),
            ...(event.systemContext && event.systemContext.length > 0
              ? { systemContext: event.systemContext }
              : {}),
            ...(event.jobTrigger ? { jobTrigger: true } : {}),
            ...(event.origin === 'machine' ? { origin: 'machine' as const } : {}),
            ...(event.hookTrigger ? { hookTrigger: event.hookTrigger } : {}),
            ...(event.goalTrigger ? { goalTrigger: event.goalTrigger } : {}),
            ...(event.synthetic ? { synthetic: true } : {}),
            ...(event.hostOffline ? { hostOffline: event.hostOffline } : {}),
            ...(event.accountSwitch ? { accountSwitch: true } : {}),
            ...(event.branchSendBack ? { branchSendBack: event.branchSendBack } : {}),
            ...(event.role === 'user' && isVoiceHandoff(event.content)
              ? { voiceHandoff: true }
              : {}),
            ...(spoken ? { voice: true } : {}),
            ...(spoken && event.unspoken ? { unspoken: event.unspoken } : {}),
            at: Date.now(),
          });
          break;
        }
        case 'chat.error': {
          // A failed turn is an outcome, not a non-event. Out-of-band errors share a sentinel seq, so identity is (seq, code, message).
          const row = ensureRow(event.chatId);
          chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
          const cur = timelines[event.chatId] ?? [];
          // The server's host-link error can trail a state frame proving the chat recovered; do not put the card back.
          if (
            isTransientChatError(event.error.code) &&
            (statusOf(row) === 'running' || statusOf(row) === 'waiting_for_user')
          )
            break;
          // An unclassified agent failure attaches to the message that failed, with the same tap-to-retry as an undelivered input (spec/12).
          if (event.error.code === 'sdk_error') {
            const alreadyApplied = cur.some(
              (e) => e.kind === 'message' && e.turnFailedSeq === event.seq,
            );
            if (alreadyApplied) break;
            // Matched by the message's own seq, not its localId (already cleared), through its attempt list for folded turns.
            let targetIdx =
              event.causeSeq !== undefined
                ? cur.findIndex(
                    (e) =>
                      e.kind === 'message' &&
                      (e.seq === event.causeSeq ||
                        (e.attempts?.some((a) => a.seq === event.causeSeq) ?? false)),
                  )
                : -1;
            if (targetIdx < 0) {
              // Older host (no causeSeq on the event yet) — the failed turn's
              // own message is the newest user entry not already marked failed.
              for (let i = cur.length - 1; i >= 0; i--) {
                const e = cur[i]!;
                if (e.kind === 'message' && e.role === 'user' && !e.turnFailed) {
                  targetIdx = i;
                  break;
                }
              }
            }
            if (targetIdx >= 0) {
              const updated = [...cur];
              updated[targetIdx] = {
                ...updated[targetIdx]!,
                turnFailed: true,
                turnErrorMessage: event.error.message,
                turnFailedSeq: event.seq,
              };
              timelines[event.chatId] = updated;
              break;
            }
            // A failure that cannot be attached falls through to a generic error row, never hidden.
          }
          const already = cur.some(
            (e) =>
              e.kind === 'error' &&
              e.seq === event.seq &&
              e.errorCode === event.error.code &&
              e.content === event.error.message,
          );
          if (already) break;
          pushTimeline(event.chatId, {
            seq: event.seq,
            kind: 'error',
            errorCode: event.error.code,
            content: event.error.message,
            at: Date.now(),
          });
          break;
        }
        case 'chat.queued': {
          // spec/04 ## Message queueing: a user turn parked behind the running
          // turn. Flag the sender's optimistic message (matched by localId) as
          // queued; if it came from another surface, append it as a pending turn.
          ensureRow(event.chatId);
          const list = timelines[event.chatId] ? [...timelines[event.chatId]!] : [];
          const idx = list.findIndex((e) => e.localId === event.localId && e.kind === 'message');
          if (idx >= 0 && list[idx]!.queued === true) {
            // Already queued: this is the host re-announcing it after its
            // text was edited (spec/04 ## Message queueing § Edit). Update the
            // text IN PLACE — the turn keeps its place in the queue.
            list[idx] = {
              ...list[idx]!,
              content: event.message,
              ...(event.ownTurn ? { queuedOwnTurn: true } : {}),
              ...(event.delivery ? { delivery: event.delivery } : {}),
            };
          } else if (idx >= 0) {
            // `chat.queued` is a positive delivery signal: clear delivery-pending and move the turn to the tail, below the live transcript.
            const [msg] = list.splice(idx, 1);
            list.push({
              ...msg!,
              queued: true,
              ...(event.ownTurn ? { queuedOwnTurn: true } : {}),
              ...(event.delivery ? { delivery: event.delivery } : {}),
              deliveryPending: false,
              deliveryFailed: false,
            });
          } else if (settledLocalIds.has(`${event.chatId}::${event.localId}`)) {
            // Late announcement for a turn whose persisted echo already landed.
            break;
          } else {
            list.push({
              // Local-timestamp seq sorts after real stream seqs (see addLocalMessage).
              seq: Date.now(),
              kind: 'message',
              role: 'user',
              content: event.message,
              localId: event.localId,
              queued: true,
              ...(event.ownTurn ? { queuedOwnTurn: true } : {}),
              ...(event.delivery ? { delivery: event.delivery } : {}),
              at: Date.now(),
            });
          }
          timelines[event.chatId] = list;
          break;
        }
        case 'chat.stopped': {
          // spec/14 § Running-turn controls — the turn ended by a person's act.
          // The host states which turn and why; this settles what was in flight
          // and notes the end by `turnId` so the line is drawn where it happened.
          const stoppedRow = chats[event.chatId];
          if (stoppedRow?.openCallIds?.length) {
            chats[event.chatId] = { ...stoppedRow, openCallIds: [] };
          }
          const cur = timelines[event.chatId];
          if (cur) {
            const list = [...cur];
            // The reply stopped mid-stream: settle it so the caret goes away.
            for (let i = list.length - 1; i >= 0; i--) {
              const e = list[i]!;
              if (e.kind === 'message' && e.role === 'assistant' && e.streaming) {
                list[i] = { ...e, streaming: false };
                break;
              }
            }
            timelines[event.chatId] = list;
          }
          if (event.turnId !== undefined && event.cause !== undefined) {
            noteTurnEnd(event.chatId, event.turnId, {
              cause: event.cause,
              ...(event.stoppedBy !== undefined ? { stoppedBy: event.stoppedBy } : {}),
            });
          }
          break;
        }
        case 'chat.queue_refused': {
          // The server refused a queue control; nothing changed locally, so the
          // message stays where it was. The route says why (and restores an edit).
          queueRefusal = {
            chatId: event.chatId,
            localId: event.localId,
            action: event.action,
            reason: event.reason,
            nonce: (state.queueRefusal?.nonce ?? 0) + 1,
          };
          break;
        }
        case 'chat.dequeued': {
          // The queued turn left the queue: 'running' → it's now live (clear the
          // queued flag so it renders as a normal turn); 'cancelled' → drop it.
          const cur = timelines[event.chatId];
          if (cur) {
            const idx = cur.findIndex((e) => e.localId === event.localId && e.kind === 'message');
            if (idx >= 0) {
              const list = [...cur];
              if (event.reason === 'cancelled') {
                list.splice(idx, 1);
              } else {
                list[idx] = { ...list[idx]!, queued: false };
              }
              timelines[event.chatId] = list;
            }
          }
          break;
        }
        case 'chat.branches': {
          // spec/04 § Branching — the chat's track graph. Not a transcript event:
          // it describes the chat, so it touches no timeline entry.
          ensureRow(event.chatId);
          branchGraphs = {
            ...branchGraphs,
            [event.chatId]: {
              activeBranchId: event.activeBranchId,
              branches: event.branches,
            },
          };
          break;
        }
        case 'chat.tool_run_summary': {
          const row = ensureRow(event.chatId);
          chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
          const first = event.callIds[0];
          if (first === undefined) break;
          toolRunSummaries = {
            ...toolRunSummaries,
            [event.chatId]: {
              ...toolRunSummaries[event.chatId],
              [first]: {
                callIds: event.callIds,
                summary: event.summary,
                ...(event.error !== undefined ? { error: event.error } : {}),
                ...(event.live === true ? { live: true } : {}),
              },
            },
          };
          break;
        }
        case 'chat.voice_handoff': {
          const row = ensureRow(event.chatId);
          chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
          const held = voiceHandoffs[event.chatId]?.[event.rowSeq];
          // A replayed older state never overwrites a newer one.
          if (held && held.seq > event.seq) break;
          const { type: _t, chatId: _c, branchId: _b, ...view } = event;
          voiceHandoffs = {
            ...voiceHandoffs,
            [event.chatId]: { ...voiceHandoffs[event.chatId], [event.rowSeq]: view },
          };
          break;
        }
        case 'chat.artifact': {
          const row = ensureRow(event.chatId);
          chats[event.chatId] = {
            ...row,
            lastSeq: Math.max(row.lastSeq, event.seq),
          };
          // Republish = same artifactId: replace the existing card in place
          // (spec/14 § Artifacts) rather than adding a near-identical second one.
          const cur = timelines[event.chatId];
          const existing = cur
            ? cur.findIndex((e) => e.kind === 'artifact' && e.artifactId === event.artifactId)
            : -1;
          const entry: ChatEventEntry = {
            seq: event.seq,
            kind: 'artifact',
            artifactId: event.artifactId,
            artifactTitle: event.title,
            artifactUrl: event.url,
            artifactPath: event.path,
            at: Date.now(),
          };
          if (cur && existing >= 0) {
            const list = [...cur];
            list[existing] = entry;
            timelines[event.chatId] = list;
            // The agent edited a page it already published: refresh it if the
            // artifact tab is showing it.
            refreshArtifact(event.url);
          } else {
            pushTimeline(event.chatId, entry);
          }
          break;
        }
        case 'chat.tool_call': {
          const row = ensureRow(event.chatId);
          chats[event.chatId] = {
            ...row,
            lastSeq: Math.max(row.lastSeq, event.seq),
          };
          // Already held: the callId is a call's identity, so a re-delivered call at another seq is not a second row.
          const cur = timelines[event.chatId] ?? [];
          const already = cur.some((e) => e.kind === 'tool_call' && e.callId === event.callId);
          if (already) break;
          chats[event.chatId] = {
            ...chats[event.chatId]!,
            openCallIds: (row.openCallIds ?? []).includes(event.callId)
              ? row.openCallIds!
              : [...(row.openCallIds ?? []), event.callId],
          };
          pushTimeline(event.chatId, {
            seq: event.seq,
            kind: 'tool_call',
            tool: event.tool,
            toolArgs: event.args,
            callId: event.callId,
            at: Date.now(),
            ...(event.startedAt !== undefined ? { startedAt: event.startedAt } : {}),
          });
          break;
        }
        case 'chat.tool_result': {
          const row = ensureRow(event.chatId);
          chats[event.chatId] = {
            ...row,
            lastSeq: Math.max(row.lastSeq, event.seq),
          };
          // Same re-delivered-replay guard as chat.tool_call above.
          const cur = timelines[event.chatId] ?? [];
          const already = cur.some(
            (e) => e.kind === 'tool_result' && e.seq === event.seq && e.callId === event.callId,
          );
          if (already) break;
          chats[event.chatId] = {
            ...chats[event.chatId]!,
            openCallIds: (row.openCallIds ?? []).filter((id) => id !== event.callId),
          };
          pushTimeline(event.chatId, {
            seq: event.seq,
            kind: 'tool_result',
            tool: event.tool,
            toolResult: event.result,
            ...(event.isError === true ? { toolIsError: true } : {}),
            callId: event.callId,
            at: Date.now(),
          });
          break;
        }
        case 'chat.note': {
          // spec/04 § Notes to the agent — its own entry, exactly what the
          // model was sent, identified by (seq, kind) so a replay draws it once.
          const row = ensureRow(event.chatId);
          chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
          const list = timelines[event.chatId];
          if (list?.some((e) => e.kind === 'note' && e.seq === event.seq)) break;
          pushTimeline(event.chatId, {
            seq: event.seq,
            kind: 'note',
            noteLabel: event.label,
            content: event.text,
            at: event.createdAt ?? Date.now(),
          });
          break;
        }
        case 'chat.provider_context': {
          // One row per `providerType`: upsert to the latest, count repeats, keep the first seq as position and the latest as the replay guard.
          const row = ensureRow(event.chatId);
          const existingEntry = row.providerContext?.[event.providerType];
          // A history read can re-deliver an event already applied (opening a
          // chat re-asks from fromSeq: -1, same as chat.tool_call/tool_result
          // above) — without this guard every reopen would double-count.
          if (existingEntry && event.seq <= existingEntry.lastSeq) {
            chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
            break;
          }
          chats[event.chatId] = {
            ...row,
            lastSeq: Math.max(row.lastSeq, event.seq),
            providerContext: {
              ...row.providerContext,
              [event.providerType]: {
                label: event.label,
                text: event.text,
                count: (existingEntry?.count ?? 0) + 1,
                firstSeq: existingEntry?.firstSeq ?? event.seq,
                lastSeq: event.seq,
              },
            },
          };
          break;
        }
        case 'chat.delegate_update': {
          const row = ensureRow(event.chatId);
          chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
          delegateUpdates = {
            ...delegateUpdates,
            [event.chatId]: {
              ...delegateUpdates[event.chatId],
              [event.delegateId]: {
                label: event.label,
                status: event.status,
                ...(event.outOfCredit ? { outOfCredit: event.outOfCredit } : {}),
                since:
                  event.runStartedAt ??
                  delegateUpdates[event.chatId]?.[event.delegateId]?.since ??
                  Date.now(),
                ...(event.lastActivityAt !== undefined
                  ? { lastActivityAt: event.lastActivityAt }
                  : {}),
                ...(event.followUp ? { followUp: true } : {}),
                ...(event.paused ? { paused: true } : {}),
                ...(event.model !== undefined ? { model: event.model } : {}),
              },
            },
          };
          break;
        }
        case 'chat.permission_request': {
          // A side branch's own question goes to the panel's map, not the main transcript.
          const activeBranchId = branchGraphs[event.chatId]?.activeBranchId;
          if (event.branchId !== undefined && event.branchId !== activeBranchId) {
            const key = `${event.chatId}::${event.branchId}`;
            const existing = sideThreadPermissions[key] ?? [];
            if (existing.some((p) => p.requestId === event.requestId)) break;
            sideThreadPermissions = {
              ...sideThreadPermissions,
              [key]: [
                ...existing,
                {
                  requestId: event.requestId,
                  tool: event.request.tool,
                  description: event.request.description,
                  args: event.request.args,
                  ...(event.expiry !== undefined ? { expiry: event.expiry } : {}),
                },
              ],
            };
            break;
          }
          const row = ensureRow(event.chatId);
          // Already held: the server re-emits still-pending permission requests on every replay. `requestId` is the identity; dedup both the timeline entry and `pendingPermissions`.
          const curPerm = timelines[event.chatId] ?? [];
          const alreadyHeld =
            curPerm.some((e) => e.kind === 'permission' && e.requestId === event.requestId) ||
            row.pendingPermissions.some((p) => p.requestId === event.requestId);
          if (alreadyHeld) {
            // Still advance the cursor: the re-delivery is a real, in-order event,
            // and dropping its seq would leave the chat re-asking for history it
            // already holds.
            chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
            break;
          }
          const perm: PendingPermission = {
            requestId: event.requestId,
            tool: event.request.tool,
            description: event.request.description,
            args: event.request.args,
            // Carried on the row too so the sidebar badge ring drains with the card's countdown.
            ...(event.expiry !== undefined ? { expiry: event.expiry } : {}),
          };
          chats[event.chatId] = {
            ...row,
            pendingPermissions: [...row.pendingPermissions, perm],
            lastSeq: Math.max(row.lastSeq, event.seq),
          };
          pushTimeline(event.chatId, {
            seq: event.seq,
            kind: 'permission',
            tool: event.request.tool,
            requestId: event.requestId,
            permissionDescription: event.request.description,
            // The card needs the tool's own arguments, not just its name: an
            // `AskUserQuestion` renders the questions and options from here
            // (spec/14 § Main chat panel — Question prompts).
            toolArgs: event.request.args,
            ...(event.expiry !== undefined ? { permissionExpiry: event.expiry } : {}),
            at: Date.now(),
          });
          break;
        }
        default:
          continue; // unhandled event type — no state change
      }
      // Reached only when a case above broke out of the switch; the `default`
      // arm and the retracted-chat guard both `continue` past it. So this marks
      // exactly "some event in this batch was handled".
      changed = true;
      // spec/04 § Forking — the entry carries a provider id, so an edit or side
      // thread can fork at it (`canEditAt` / `canSideAt`). Kept on the entry
      // so the device copy remembers it.
      if ((event as { branchable?: unknown }).branchable === true && 'chatId' in event) {
        const seq = (event as { seq?: unknown }).seq;
        const chatId = (event as { chatId?: unknown }).chatId;
        if (typeof seq === 'number' && typeof chatId === 'string' && timelines[chatId]) {
          const list = ownTimeline(chatId);
          for (let i = list.length - 1; i >= 0; i -= 1) {
            if (list[i]!.seq !== seq) continue;
            if (list[i]!.branchable !== true) list[i] = { ...list[i]!, branchable: true };
            break;
          }
        }
      }
    }

    if (!changed) return;

    // The chat being viewed is read: pin its watermark to `lastSeq`, but only while the tab is visible, or a finished turn would skip its `done` dot.
    const activeId = state.activeChatId;
    const activeTabVisible = typeof document === 'undefined' || !document.hidden;
    if (activeTabVisible && activeId && chats[activeId]) {
      const arow = chats[activeId];
      if (arow.lastReadSeq < arow.lastSeq) {
        chats[activeId] = { ...arow, lastReadSeq: arow.lastSeq };
        // Persist so the read state survives a reload (the active chat is, by
        // definition, read up to its latest seq).
        saveReadWatermark(activeId, arow.lastSeq);
      }
    }

    set({
      chats: reuseUnchangedRows(state.chats, chats),
      timelines,
      turnEnds,
      queueRefusal,
      branchGraphs,
      sideThreadPermissions,
      toolRunSummaries,
      voiceHandoffs,
      delegateUpdates,
    });
  },

  resolvePermission(chatId, requestId, decision, answers, opts) {
    // The host's `chat.permission_response` carries no seq, so the transcript
    // cache cannot hold it as an event; keep the answer beside the cached
    // request or a restart redraws the card open and blank.
    if (opts?.fromCache !== true) void saveResolution(chatId, requestId, decision, answers);
    const state = get();
    const row = state.chats[chatId];
    if (!row) return;
    const remaining = row.pendingPermissions.filter((p) => p.requestId !== requestId);
    const chats = {
      ...state.chats,
      [chatId]: {
        ...row,
        pendingPermissions: remaining,
      },
    };
    const existing = state.timelines[chatId];
    const timelines = existing
      ? {
          ...state.timelines,
          [chatId]: existing.map((e) =>
            e.kind === 'permission' && e.requestId === requestId
              ? e.permissionResolved === 'approve' && decision === 'deny'
                ? { ...e, permissionCancelled: true }
                : {
                    ...e,
                    permissionResolved: decision,
                    ...(answers !== undefined ? { permissionAnswers: answers } : {}),
                  }
              : e,
          ),
        }
      : state.timelines;
    set({ chats, timelines });
  },

  resolveSideThreadPermission(chatId, branchId, requestId) {
    const key = `${chatId}::${branchId}`;
    const state = get();
    const existing = state.sideThreadPermissions[key];
    if (!existing) return;
    set({
      sideThreadPermissions: {
        ...state.sideThreadPermissions,
        [key]: existing.filter((p) => p.requestId !== requestId),
      },
    });
  },

  updatePermissionExpiry(chatId, requestId, expiry) {
    const state = get();
    const existing = state.timelines[chatId];
    if (!existing) return;
    const timelines = {
      ...state.timelines,
      [chatId]: existing.map((e) =>
        e.kind === 'permission' && e.requestId === requestId && !e.permissionResolved
          ? { ...e, permissionExpiry: expiry }
          : e,
      ),
    };
    set({ timelines });
  },

  clearPendingPermissions(chatId) {
    const state = get();
    const row = state.chats[chatId];
    if (!row || row.pendingPermissions.length === 0) return;
    set({
      chats: {
        ...state.chats,
        [chatId]: {
          ...row,
          pendingPermissions: [],
        },
      },
    });
  },

  setActiveChat(chatId) {
    set({ activeChatId: chatId });
    if (chatId !== null) get().markRead(chatId);
  },

  ensureChat(chatId, folder) {
    const state = get();
    if (state.chats[chatId]) return;
    set({ chats: { ...state.chats, [chatId]: emptyRow(chatId, folder) } });
  },

  markRead(chatId) {
    const row = get().chats[chatId];
    if (!row) return;
    // Advance the read watermark to whatever seq we've seen so far. New activity
    // (seq > this) re-marks the chat unread; a history read of older seqs does
    // not. Never lower the watermark — guards against an out-of-order call.
    const nextRead = Math.max(row.lastReadSeq, row.lastSeq);
    if (nextRead === row.lastReadSeq) return;
    set({
      chats: {
        ...get().chats,
        [chatId]: { ...row, lastReadSeq: nextRead },
      },
    });
    // Persist the watermark so the visit→read transition survives a reload.
    saveReadWatermark(chatId, nextRead);
  },

  markUnread(chatId) {
    const row = get().chats[chatId];
    if (!row || row.lastSeq < 0) return;
    const nextRead = (row.lastMessageSeq ?? row.lastSeq) - 1;
    if (row.lastReadSeq === nextRead) return;
    set({ chats: { ...get().chats, [chatId]: { ...row, lastReadSeq: nextRead } } });
    resetReadWatermark(chatId, nextRead);
  },

  patchRow(chatId, patch) {
    const row = get().chats[chatId];
    if (!row) return;
    set({ chats: { ...get().chats, [chatId]: { ...row, ...patch } } });
  },

  setPinned(chatId, pinned) {
    get().patchRow(chatId, { pinned, pinnedAt: pinned ? Date.now() : null });
  },

  setGoal(chatId, goal, plan = {}) {
    const row = get().chats[chatId];
    if (!row) return;
    // Optimistic reset of the live counters too (mirrors the host's own
    // `setGoal`): a NEW goal starts the bar fresh rather than showing the
    // previous goal's turns/tokens until the server's chat.state confirms it.
    const goalProgress: ChatRow['goalProgress'] =
      goal === null
        ? null
        : {
            startedAt: Date.now(),
            turnsEvaluated: 0,
            tokensSpent: 0,
            lastVerdict: null,
            lastReason: null,
          };
    set({
      chats: {
        ...get().chats,
        [chatId]: {
          ...row,
          goal,
          goalProgress,
          goalQueue: goal === null ? [] : (plan.then ?? []),
          goalReminderEvery: goal === null ? null : (plan.remindEvery ?? null),
          goalCheckInEvery: goal === null ? null : (plan.checkInEvery ?? null),
        },
      },
    });
  },

  setReminder(chatId, reminder, every = null) {
    const row = get().chats[chatId];
    if (!row) return;
    set({
      chats: {
        ...get().chats,
        [chatId]: { ...row, reminder, reminderEvery: reminder === null ? null : every },
      },
    });
  },

  removeChat(chatId) {
    // Only a hard removal drops the unsent draft; an archived chat keeps its text.
    clearComposerDraft(chatId);
    const { [chatId]: _row, ...restChats } = get().chats;
    const { [chatId]: _tl, ...restTimelines } = get().timelines;
    const next: Partial<ChatState> = { chats: restChats, timelines: restTimelines };
    if (get().activeChatId === chatId) next.activeChatId = null;
    set(next as ChatState);
  },

  retractChat(chatId) {
    addBounded(retractedChatIds, chatId);
    get().removeChat(chatId);
  },

  clearTimeline(chatId) {
    set((s) => ({ timelines: { ...s.timelines, [chatId]: [] } }));
  },

  noteHistoryTurnEnds(chatId, ends) {
    const held = get().turnEnds[chatId] ?? [];
    const fresh = ends.filter(
      (e) => turnEndLine(e) !== null && !held.some((m) => m.turnId === e.turnId),
    );
    if (fresh.length === 0) return;
    set((st) => ({
      turnEnds: {
        ...st.turnEnds,
        [chatId]: [
          ...held,
          ...fresh.map((e) => ({
            turnId: e.turnId,
            cause: e.cause,
            ...(e.stoppedBy !== undefined ? { stoppedBy: e.stoppedBy } : {}),
            anchor: { seq: e.seq },
          })),
        ],
      },
    }));
  },

  setHistoryMore(chatId, more) {
    set((st) => {
      if ((st.historyMore[chatId] ?? false) === more) return st;
      return { historyMore: { ...st.historyMore, [chatId]: more } };
    });
  },
  setHistoryLoadingEarlier(chatId, on) {
    set((st) => {
      if ((st.historyLoadingEarlier[chatId] === true) === on) return st;
      const next = { ...st.historyLoadingEarlier };
      if (on) next[chatId] = true;
      else delete next[chatId];
      return { historyLoadingEarlier: next };
    });
  },
  setReplaying(chatId, on) {
    set((s) => {
      if ((s.replaying[chatId] === true) === on) return s;
      const next = { ...s.replaying };
      if (on) next[chatId] = true;
      else delete next[chatId];
      return { replaying: next };
    });
  },

  clearReplaying() {
    set((s) => (Object.keys(s.replaying).length === 0 ? s : { replaying: {} }));
  },

  _reset() {
    retryingChats.clear();
    retractedChatIds.clear();
    rosteredChatIds.clear();
    settledLocalIds.clear();
    set({
      chats: {},
      hydrated: false,
      deviceCopy: false,
      branchGraphs: {},
      replaying: {},
      historyMore: {},
      historyLoadingEarlier: {},
      sideThreadPermissions: {},
      activeChatId: null,
      timelines: {},
      turnEnds: {},
      queueRefusal: null,
      toolRunSummaries: {},
      voiceHandoffs: {},
      delegateUpdates: {},
      folderRoster: [],
      sectionCounts: null,
    });
  },
}));

export type { ChatRow, DisplayBadge };
export { deriveBadge };
