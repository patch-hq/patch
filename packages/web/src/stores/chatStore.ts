// chatStore — chats list, per-chat transcripts and the live event reducer.
// Seeded by `GET /api/chats` (`hydrate`) and kept current by WS events (`applyEvents`).

import { create } from 'zustand';
import type { ChatBranch, ReminderEvery, WireEvent } from '@patch/wire';
import {
  deriveBadge,
  type ChatRow,
  type DisplayBadge,
  type GoalPlan,
  type FolderRosterEntry,
  type PendingPermission,
  type SectionCounts,
} from './types.js';
import { refreshArtifact } from '../lib/artifactRefresh.js';
import { loadReadState, resetReadWatermark, saveReadWatermark } from '../lib/readState.js';
import { clearComposerDraft } from './composerDraftStore.js';
import { optimisticActions, type OptimisticActions } from './chat/optimistic.js';
import { emptyHistory, historyActions, type HistoryState } from './chat/history.js';
import { permissionActions, type PermissionActions } from './chat/permissions.js';
import {
  createDraft,
  emptyLedger,
  ledgerAdd,
  type Ledger,
  type QueueRefusal,
} from './chat/draft.js';
import { reduceEvents } from './chat/reduce.js';
import { accountSwitchLine } from './chat/reduceMessage.js';
import {
  emptyRow,
  isSettled,
  mergeSnapshotRow,
  reuseUnchangedRows,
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

interface ChatState extends OptimisticActions, PermissionActions, HistoryState {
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
  /** Chat ids the reducer remembers across batches (retracted spawns, rostered chats, settled turns). */
  ledger: Ledger;
  /** Per-chat event timeline for the main panel. */
  timelines: Record<string, ChatEventEntry[]>;
  /** Where each stopped or interrupted turn ended, by chat then `turnId`; the cause is the server's. */
  turnEnds: Record<string, TurnEndMark[]>;
  /** The latest queue control the server refused; `nonce` makes a repeat a new event. */
  queueRefusal: QueueRefusal | null;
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
  /** Drop a chat row and its timeline (post-DELETE). */
  removeChat(chatId: string): void;
  /** Drop a chat that never came into existence (a refused spawn) and ignore later events naming it. */
  retractChat(chatId: string): void;
  /** Reset (used in tests). */
  _reset(): void;
}

/** True once a turn's persisted echo has landed (the optimistic entry then loses its `localId`). */
export function isLocalIdSettled(chatId: string, localId: string): boolean {
  return useChatStore.getState().ledger.settled.has(`${chatId}::${localId}`);
}

export { accountSwitchLine };

export const useChatStore = create<ChatState>((set, get) => ({
  ...optimisticActions(set, get),
  ...permissionActions(set, get),
  ...historyActions(set, get),
  ...emptyHistory(),
  chats: {},
  hydrated: false,
  deviceCopy: false,
  ledger: emptyLedger(),
  branchGraphs: {},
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
    set((st) => ({
      chats: next,
      hydrated: true,
      deviceCopy: false,
      ledger: { ...st.ledger, rostered: new Set(rows.map((r) => r.chatId)) },
    }));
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
    const state = get();
    const d = reduceEvents(state, events);
    if (!d) return;
    // The chat being viewed is read, but only while the tab is visible, or a finished turn would skip its `done` dot.
    const active = state.activeChatId !== null ? d.chats[state.activeChatId] : undefined;
    if (
      active &&
      active.lastReadSeq < active.lastSeq &&
      (typeof document === 'undefined' || !document.hidden)
    ) {
      d.chats[active.chatId] = { ...active, lastReadSeq: active.lastSeq };
      saveReadWatermark(active.chatId, active.lastSeq);
    }
    set({
      chats: reuseUnchangedRows(state.chats, d.chats),
      timelines: d.timelines,
      turnEnds: d.turnEnds,
      queueRefusal: d.queueRefusal,
      branchGraphs: d.branchGraphs,
      sideThreadPermissions: d.sideThreadPermissions,
      toolRunSummaries: d.toolRunSummaries,
      voiceHandoffs: d.voiceHandoffs,
      delegateUpdates: d.delegateUpdates,
      ledger: d.ledger,
    });
    for (const url of d.republished) refreshArtifact(url);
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
    const draft = createDraft(get(), 0);
    ledgerAdd(draft, 'retracted', chatId);
    set({ ledger: draft.ledger });
    get().removeChat(chatId);
  },

  _reset() {
    set({
      chats: {},
      hydrated: false,
      deviceCopy: false,
      ledger: emptyLedger(),
      branchGraphs: {},
      ...emptyHistory(),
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
