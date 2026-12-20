// The chat store: the chat roster, each chat's transcript in memory, and the live event reducer.
// Seeded by `GET /api/chats` (`hydrate`) and kept current by the chat stream (`applyEvents`).

import { create } from 'zustand';
import { rowsStateOf } from '@patch/wire/rows';
import type { ChatBranch, ReminderEvery, WireEvent } from '@patch/wire';
import { createSignal } from '../connection/signal.js';
import { emptyHistory, historyActions, type HistoryState } from './history.js';
import { optimisticActions, type OptimisticActions } from './optimistic.js';
import { permissionActions, type PermissionActions } from './permissions.js';
import { whenConfigured } from '../platform.js';
import { chatPlatform, savedList } from './persistence.js';
import { createDraft, emptyLedger, ledgerAdd, type Ledger, type QueueRefusal } from './draft.js';
import { reduceEvents } from './reduce.js';
import { emptyRow, mergeSnapshotRow, sameRow, type RowInput } from './rows.js';
import { resetChatWindows } from './window.js';
import type { ChatRow, PendingPermission, ProviderContextEntry } from './row.js';
import type { ChatEventEntry, RunningChat, ToolRunSummary } from './types.js';

/** How many chats keep a transcript in memory besides the ones on screen: the most recently shown. */
export const RESIDENT_CHATS = 30;

/** Ids of the chats whose rows a commit changed, with the roster they are in. */
export const rowsMoved = createSignal<{ ids: string[]; rows: Readonly<Record<string, ChatRow>> }>();
/** A chat taken out of the roster for good. */
export const chatRemoved = createSignal<string>();

/** Everything the store holds for one chat, taken by `removeChat` so a refused delete can put it all back. */
interface ChatSnapshot {
  chatId: string;
  row: ChatRow | undefined;
  timeline: ChatEventEntry[] | undefined;
  providerContext: Record<string, ProviderContextEntry> | undefined;
  toolRunSummaries: Record<string, ToolRunSummary> | undefined;
  running: RunningChat | undefined;
  branchGraph: ChatState['branchGraphs'][string] | undefined;
  sideThreadPermissions: Record<string, PendingPermission[]>;
}

export interface ChatState extends OptimisticActions, PermissionActions, HistoryState {
  /** The roster, committed in place: a changed row is a new object, the container is not. Select a row (`useChatRow`, `useChatRowsOf`) or the list (`useChatList`). */
  chats: Record<string, ChatRow>;
  /** Moves whenever any row does. */
  rowsVersion: number;
  /** Bumped by every `hydrate`: a section that merged rows the roster leaves out fetches them again. */
  rosterGeneration: number;
  /** True once a `GET /api/chats` snapshot has landed: a missing chat is then an answer, not "still loading". */
  hydrated: boolean;
  branchGraphs: Record<string, { activeBranchId: string; branches: ChatBranch[] }>;
  /** A side thread's own permission request, keyed `${chatId}::${branchId}`; the main transcript draws only the active track. */
  sideThreadPermissions: Record<string, PendingPermission[]>;
  /** Chat ids the reducer remembers across batches (retracted spawns, rostered chats). */
  ledger: Ledger;
  /** Per-chat event timeline, for the chats this surface holds in memory. */
  timelines: Record<string, ChatEventEntry[]>;
  queueRefusal: QueueRefusal | null;
  toolRunSummaries: Record<string, Record<string, ToolRunSummary>>;
  running: Record<string, RunningChat>;
  /** Claude Code's own provider-level context per chat, one entry per `providerType`. */
  providerContext: Record<string, Record<string, ProviderContextEntry>>;

  /** Show the device's copy of the chat list until the server's arrives. No-op once the server has spoken. */
  seedFromDeviceCopy(rows: readonly ChatRow[]): void;
  /** Replace the roster from a `GET /api/chats` snapshot, keeping local-only state and rows outside the snapshot. */
  hydrate(rows: RowInput[]): void;
  /** Fold rows in without dropping chats already present (archived section, search). */
  mergeChats(rows: RowInput[]): void;
  applyEvent(event: WireEvent): void;
  /** Apply a run of events in order as a single commit. Returns, per chat the window cut, the highest seq it dropped. */
  applyEvents(events: readonly WireEvent[]): ReadonlyMap<string, number>;
  /** The chat is on screen: keep its transcript in memory. */
  show(chatId: string): void;
  /** The surface is about to show a chat that may have no row yet: hold its transcript, and seed the row if there is none. */
  ensureChat(chatId: string, folder: string): void;
  /** Optimistic local update of a row; the caller sends and reverts on failure. */
  patchRow(chatId: string, patch: Partial<ChatRow>): void;
  /** `pinnedAt` puts back the time a refused unpin took away; omitted, a pin is stamped now. */
  setPinned(chatId: string, pinned: boolean, pinnedAt?: number | null): void;
  /** Clearing the reminder clears its cadence too. */
  setReminder(chatId: string, reminder: string | null, every?: ReminderEvery | null): void;
  /** Moves past the roster held, so a stale one cannot undo it; the host's own bump is at least as high. */
  setSnoozed(chatId: string, snoozedUntil: number | null): void;
  setHidden(chatId: string, hidden: boolean): void;
  /** Drop a chat and everything held for it; returns what was held, to `restoreChat` if the delete is refused. */
  removeChat(chatId: string): ChatSnapshot | null;
  restoreChat(snapshot: ChatSnapshot): void;
  /** Drop a chat that never came into existence (a refused spawn) and ignore later events naming it. */
  retractChat(chatId: string): void;
  _reset(): void;
}

const NO_CUTS: ReadonlyMap<string, number> = new Map();
const NO_ROWS: Record<string, ChatRow | null> = {};

/** The chats last shown, newest first. */
let recent: string[] = [];

export function isResident(chatId: string): boolean {
  return chatPlatform().isShown(chatId) || recent.includes(chatId);
}

/** True once a turn's persisted echo has landed (the optimistic entry then loses its `localId`). */
export function isLocalIdSettled(chatId: string, localId: string): boolean {
  const timeline = useChatStore.getState().timelines[chatId];
  const sent = timeline && rowsStateOf(timeline).held.byKey.get(localId);
  return sent !== undefined && sent.localId === undefined;
}

/** A row as the device copy keeps it: what the roster says, not what is waiting on this session, and no transcript text. */
function forDevice({
  pendingPermissions: _p,
  openCallIds: _o,
  awaitingState: _a,
  lastReply: _r,
  ...row
}: ChatRow) {
  return { ...row, pendingPermissions: [] };
}

/**
 * Whether a streamed change to a row alters what a cold start paints from the device copy. Streaming rewrites
 * rows constantly (every token moves `lastSeq`), and writing the whole list for each is O(chats) per event. Loose
 * on purpose: the roster omits an unset snooze where a state frame says `null`.
 */
function paintsAtStart(prev: ChatRow | undefined, next: ChatRow | null): boolean {
  if (prev === undefined || next === null) return true;
  return (
    Boolean(prev.hidden) !== Boolean(next.hidden) ||
    (prev.snoozedUntil ?? null) !== (next.snoozedUntil ?? null) ||
    Boolean(prev.snoozeShown) !== Boolean(next.snoozeShown)
  );
}

export const useChatStore = create<ChatState>((set, get) => {
  /**
   * Lay `changes` over the roster (`null` removes a chat) together with `extra`. A row equal to the
   * one it replaces is left alone, so a commit costs the rows it names and subscribers hear of it once.
   * The device copy is rewritten when a moved row `saves` (by default any).
   */
  function commitRows(
    changes: Record<string, ChatRow | null>,
    extra: Partial<ChatState> = {},
    saves: (prev: ChatRow | undefined, next: ChatRow | null) => boolean = () => true,
  ): void {
    const chats = get().chats;
    const moved = Object.keys(changes).filter((id) => {
      const next = changes[id]!;
      return next === null ? chats[id] !== undefined : !sameRow(chats[id], next);
    });
    if (moved.length === 0 && Object.keys(extra).length === 0) return;
    const save = moved.some((id) => saves(chats[id], changes[id]!));
    for (const id of moved) {
      const next = changes[id]!;
      if (next === null) delete chats[id];
      else chats[id] = next;
    }
    set(moved.length > 0 ? { ...extra, chats, rowsVersion: get().rowsVersion + 1 } : extra);
    if (moved.length === 0) return;
    rowsMoved.emit({ ids: moved, rows: chats });
    if (save && get().hydrated)
      chatPlatform().persistence.saveList(() => Object.values(get().chats).map(forDevice));
  }

  /** Keep memory to the chats on screen and the most recently shown: the rest live on the device copy. */
  function settle(timelines: Record<string, ChatEventEntry[]>): Record<string, ChatEventEntry[]> {
    const { isShown } = chatPlatform();
    for (const id of Object.keys(timelines)) {
      if (isShown(id) && recent[0] !== id) recent = [id, ...recent.filter((r) => r !== id)];
    }
    recent = recent.slice(0, chatPlatform().recentChats ?? RESIDENT_CHATS);
    const evicted = Object.keys(timelines).filter((id) => !isResident(id));
    if (evicted.length === 0) return timelines;
    const kept = { ...timelines };
    for (const id of evicted) delete kept[id];
    return kept;
  }

  return {
    ...optimisticActions(set, get, commitRows),
    ...permissionActions(set, get, commitRows),
    ...historyActions(set, get),
    ...emptyHistory(),
    chats: {},
    rowsVersion: 0,
    rosterGeneration: 0,
    hydrated: false,
    ledger: emptyLedger(),
    branchGraphs: {},
    sideThreadPermissions: {},
    timelines: {},
    queueRefusal: null,
    toolRunSummaries: {},
    running: {},
    providerContext: {},

    seedFromDeviceCopy(saved) {
      if (get().hydrated) return;
      // A row a live frame already delivered is newer than the copy: keep it.
      const held = get().chats;
      commitRows(
        Object.fromEntries(
          saved
            .filter((r) => held[r.chatId] === undefined)
            .map((r) => [r.chatId, { ...emptyRow(r.chatId, r.folder), ...r }]),
        ),
      );
    },

    hydrate(snapshot) {
      // Runs on every `GET /api/chats` (cold start and refetches), so it keeps the
      // local-only state a snapshot does not carry: live seq, pending permissions.
      const prev = get().chats;
      const next: Record<string, ChatRow | null> = {};
      for (const r of snapshot) next[r.chatId] = mergeSnapshotRow(prev[r.chatId], r);
      const now = Date.now();
      const { isShown } = chatPlatform();
      const kept = new Set<string>();
      // The snapshot leaves out archived, deleted, hidden and snoozed chats (they load by section),
      // so keep those, and the chat on screen, which outlives a roster that leaves it out. An active
      // row missing from the snapshot really is gone.
      for (const [id, existing] of Object.entries(prev)) {
        if (next[id]) continue;
        const outsideSnapshot =
          existing.status === 'archived' ||
          existing.status === 'deleted' ||
          existing.hidden === true ||
          (existing.snoozedUntil !== null && existing.snoozedUntil > now);
        if (outsideSnapshot || isShown(id)) kept.add(id);
        else next[id] = null;
      }
      const listed = new Set(snapshot.map((r) => r.chatId));
      chatPlatform().persistence.pruneTranscripts(
        new Set([...listed, ...kept, ...Object.keys(get().timelines)]),
      );
      commitRows(next, {
        hydrated: true,
        rosterGeneration: get().rosterGeneration + 1,
        ledger: { ...get().ledger, rostered: listed },
      });
    },

    mergeChats(snapshot) {
      const held = get().chats;
      commitRows(
        Object.fromEntries(snapshot.map((r) => [r.chatId, mergeSnapshotRow(held[r.chatId], r)])),
      );
    },

    applyEvent(event) {
      get().applyEvents([event]);
    },

    applyEvents(events) {
      const state = get();
      const d = reduceEvents(state, events, isResident);
      if (!d) return NO_CUTS;
      const changes: Record<string, ChatRow | null> = { ...NO_ROWS };
      for (const id of Object.keys(d.chats)) changes[id] = d.chats[id]!;
      for (const id of d.removed) changes[id] = null;
      commitRows(
        changes,
        {
          timelines: settle(d.timelines),
          queueRefusal: d.queueRefusal,
          branchGraphs: d.branchGraphs,
          sideThreadPermissions: d.sideThreadPermissions,
          toolRunSummaries: d.toolRunSummaries,
          running: d.running,
          providerContext: d.providerContext,
          ledger: d.ledger,
        },
        paintsAtStart,
      );
      for (const url of d.republished) chatPlatform().artifactRepublished(url);
      return d.cuts;
    },

    show(chatId) {
      recent = [chatId, ...recent.filter((r) => r !== chatId)];
      set({ timelines: settle(get().timelines) });
    },

    ensureChat(chatId, folder) {
      get().show(chatId);
      if (get().chats[chatId]) return;
      commitRows({ [chatId]: emptyRow(chatId, folder) });
    },

    patchRow(chatId, patch) {
      const row = get().chats[chatId];
      if (row) commitRows({ [chatId]: { ...row, ...patch } });
    },

    setPinned(chatId, pinned, pinnedAt) {
      get().patchRow(chatId, { pinned, pinnedAt: pinned ? (pinnedAt ?? Date.now()) : null });
    },

    setReminder(chatId, reminder, every = null) {
      get().patchRow(chatId, { reminder, reminderEvery: reminder === null ? null : every });
    },

    setSnoozed(chatId, snoozedUntil) {
      const row = get().chats[chatId];
      if (row) get().patchRow(chatId, { snoozedUntil, lastUpdated: row.lastUpdated + 1 });
    },

    setHidden(chatId, hidden) {
      const row = get().chats[chatId];
      if (row) get().patchRow(chatId, { hidden, lastUpdated: row.lastUpdated + 1 });
    },

    removeChat(chatId) {
      const s = get();
      const snapshot: ChatSnapshot | null = s.chats[chatId]
        ? {
            chatId,
            row: s.chats[chatId],
            timeline: s.timelines[chatId],
            providerContext: s.providerContext[chatId],
            toolRunSummaries: s.toolRunSummaries[chatId],
            running: s.running[chatId],
            branchGraph: s.branchGraphs[chatId],
            sideThreadPermissions: Object.fromEntries(
              Object.entries(s.sideThreadPermissions).filter(([k]) => k.startsWith(`${chatId}::`)),
            ),
          }
        : null;
      const without = <T>(held: Record<string, T>): Record<string, T> => {
        const { [chatId]: _gone, ...rest } = held;
        return rest;
      };
      commitRows(
        { [chatId]: null },
        {
          timelines: without(s.timelines),
          providerContext: without(s.providerContext),
          toolRunSummaries: without(s.toolRunSummaries),
          running: without(s.running),
          branchGraphs: without(s.branchGraphs),
          sideThreadPermissions: Object.fromEntries(
            Object.entries(s.sideThreadPermissions).filter(([k]) => !k.startsWith(`${chatId}::`)),
          ),
        },
      );
      chatRemoved.emit(chatId);
      return snapshot;
    },

    restoreChat(snap) {
      const s = get();
      const put = <T>(held: Record<string, T>, value: T | undefined): Record<string, T> =>
        value === undefined ? held : { ...held, [snap.chatId]: value };
      commitRows(snap.row === undefined ? NO_ROWS : { [snap.chatId]: snap.row }, {
        timelines: put(s.timelines, snap.timeline),
        providerContext: put(s.providerContext, snap.providerContext),
        toolRunSummaries: put(s.toolRunSummaries, snap.toolRunSummaries),
        running: put(s.running, snap.running),
        branchGraphs: put(s.branchGraphs, snap.branchGraph),
        sideThreadPermissions: { ...s.sideThreadPermissions, ...snap.sideThreadPermissions },
      });
    },

    retractChat(chatId) {
      const draft = createDraft(get());
      ledgerAdd(draft, 'retracted', chatId);
      set({ ledger: draft.ledger });
      get().removeChat(chatId);
    },

    _reset() {
      recent = [];
      resetChatWindows();
      const gone = Object.keys(get().chats);
      for (const id of gone) delete get().chats[id];
      if (gone.length > 0) rowsMoved.emit({ ids: gone, rows: get().chats });
      set({
        rowsVersion: 0,
        rosterGeneration: 0,
        hydrated: false,
        ledger: emptyLedger(),
        branchGraphs: {},
        ...emptyHistory(),
        sideThreadPermissions: {},
        timelines: {},
        queueRefusal: null,
        toolRunSummaries: {},
        running: {},
        providerContext: {},
      });
    },
  };
});

whenConfigured(() => {
  const seed = (rows: readonly ChatRow[]) => useChatStore.getState().seedFromDeviceCopy(rows);
  seed(savedList(seed));
});
