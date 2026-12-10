// Mobile chatStore — same model as the web one (chats keyed by id, per-chat
// timeline). Ported with React Native idioms (no document/visibility).

import { AppState } from 'react-native';
import React from 'react';
import { create } from 'zustand';
import type {
  AttachmentRef,
  ChatBranch,
  ReminderEvery,
  TodoItem,
  StoppedBy,
  TurnEndCause,
  WireEvent,
} from '@patch/wire';
import { OUT_OF_BAND_SEQ, headCodePoints } from '@patch/wire';
import {
  applyEvents,
  cutToWindow,
  editEntry,
  editTimeline,
  entriesOf,
  factsOf,
  noteTurnEnds,
  parkLocal,
  rowsStateOf,
  stripVoicePrefix,
  type Entry,
  type FlatEntry,
  type RowsState,
  type VoiceHandoffView,
} from '@patch/wire/rows';
import {
  deriveBadge,
  type ChatListRow,
  type ChatRow,
  type DisplayBadge,
  type GoalPlan,
  type PendingPermission,
  type ProviderContextEntry,
} from './types';
import type { RunningState } from './running';
import { apiUrl } from '../config';
import { accountSwitchLine } from '../lib/usage';
import { refreshArtifactViewer } from '../components/ArtifactViewer';
import { pruneTranscripts, saveResolution } from '../lib/transcriptCache';
import { CHAT_WINDOW_SLACK, chatWindowOf, resetChatWindows } from '../lib/chatWindow';
import { loadCachedChatList, saveCachedChatList, scheduleChatListSave } from '../lib/chatListCache';
import { loadVisited, saveVisited } from '../lib/visitedChats';
import { followRows, patch, useRosterVersion } from './rosterIndex';

/** A closed tool run's AI summary (spec/14 § Tool runs), or why there is none. */
export interface ToolRunSummary {
  callIds: string[];
  /** Null exactly when generation failed; `error` then says why. */
  summary: string | null;
  error?: string;
  /** The run is still open and `summary` narrates it as it happens; the closed label replaces it. */
  live?: boolean;
}

/** An entry of a chat's flat timeline: the shared facts, plus what only this phone knows of a send. */
export type ChatEventEntry = FlatEntry & {
  /** spec/20-hooks.md § On the user's message: hooks that advised on this SENT message, this session only. */
  hookAdvise?: { hookId: string; hookName: string; analysis?: string }[];
  /** The files an outgoing turn was sent with, as the local copies the user picked, so it shows before any upload lands. */
  localAttachments?: LocalAttachment[];
};

/** Everything the store holds for one chat, taken by `removeChat` so a refused delete can put it all back. */
export interface ChatSnapshot {
  chatId: string;
  row: ChatRow | undefined;
  timeline: ChatEventEntry[] | undefined;
  providerContext: ChatState['providerContext'][string] | undefined;
  toolRunSummaries: ChatState['toolRunSummaries'][string] | undefined;
  running: ChatState['running'][string] | undefined;
  branchGraph: ChatState['branchGraphs'][string] | undefined;
  sideThreadPermissions: Record<string, PendingPermission[]>;
  visitedAt: number | undefined;
}

export type { VoiceHandoffView };

interface ChatState {
  chats: Record<string, ChatRow>;
  activeChatId: string | null;
  timelines: Record<string, ChatEventEntry[]>;
  /** The latest queue control the server refused; the chat screen says why. `nonce` makes a repeat a new event. */
  queueRefusal: {
    chatId: string;
    localId: string;
    action: 'unqueue' | 'promote' | 'edit';
    reason: 'delivered' | 'unknown';
    nonce: number;
  } | null;
  /**
   * Claude Code's own provider-level context per chat (spec/02 § Provider-level
   * context), keyed by chatId then `providerType`: one entry per category,
   * upserted with a running count. Held beside the rows rather than on them
   * because `hydrate` rebuilds rows wholesale from the roster, which knows
   * nothing of this event-sourced state.
   */
  providerContext: Record<string, Record<string, ProviderContextEntry>>;
  /**
   * spec/14 § Tool runs — each chat's AI summaries of its closed tool runs,
   * keyed by the run's FIRST call id (mirrors web's store). Not timeline
   * entries: a row of its own would split the run it labels.
   */
  toolRunSummaries: Record<string, Record<string, ToolRunSummary>>;
  /** Everything running in each chat, replaced whole by `chat.running`. */
  running: Record<string, RunningState>;
  /**
   * spec/04 § Branching — each chat's track graph, as published by
   * `chat.branches`. Mirrors web's store of the same name. Absent for a chat
   * whose graph hasn't been seen yet.
   */
  branchGraphs: Record<string, { activeBranchId: string; branches: ChatBranch[] }>;
  /**
   * spec/15 § Side threads screen — a side branch's own `chat.permission_request`
   * (tagged with a non-active branchId) kept out of the chat's own
   * `pendingPermissions`/timeline, keyed by `${chatId}::${branchId}`. Mirrors
   * web's `sideThreadPermissions`.
   */
  sideThreadPermissions: Record<string, PendingPermission[]>;

  /**
   * Replace the whole roster with the server's answer, and mirror it to the
   * on-device cache for the next launch's first paint (spec/15 § Instant open).
   * Wholesale replacement is the point: a chat deleted or renamed elsewhere is
   * simply absent from `rows` and so cannot survive from the cache.
   */
  hydrate(rows: ChatListRow[]): void;
  /**
   * Bumped by every `hydrate`. A section that lazily merged rows the roster
   * does not carry (Archived, via `mergeRows`) watches it: the wholesale
   * replacement drops those rows, so the section fetches them again.
   */
  rosterGeneration: number;
  /**
   * Add or refresh rows the cold-start roster deliberately leaves out — the
   * Archived section's lazily-fetched list (spec/15 ## Chats tab §7). Unlike
   * `hydrate` it touches only the rows given, keeping each existing row's local
   * fields (preview, read state), and it is NOT mirrored to the on-device cache:
   * the cache holds the cold-start roster and nothing else.
   */
  mergeRows(rows: ChatListRow[]): void;
  applyEvent(event: WireEvent): void;
  /**
   * Apply a whole burst of events as ONE store commit. A history page hands a
   * surface many entries at once — 500+ events inside half a second
   * for a long-running chat — and applying them one at a time meant one
   * `set()`, one full re-render and one whole-timeline `groupToolRuns` pass per
   * event, plus an array copy per append. That is quadratic in the transcript
   * length and it is what made opening a busy chat on the phone lock the JS
   * thread for seconds. Batching makes a replay one commit: the timeline array
   * is copied once per chat per batch and appended to in place.
   */
  /** Folds a batch in. Returns, per chat the window cut, the highest seq it dropped. */
  applyEvents(events: WireEvent[]): ReadonlyMap<string, number>;
  /**
   * Locally resolve a pending permission once the user has answered (the WS
   * `chat.permission_response` is fired separately by the chat screen). Clears
   * the request from the row's pending list, marks the timeline card resolved,
   * when nothing is left outstanding. Mirrors web's store action of the same name.
   */
  resolvePermission(
    chatId: string,
    requestId: string,
    decision: 'approve' | 'deny',
    answers?: Record<string, string>,
    /** Set when replaying the phone's own cache: do not write it back. */
    opts?: { fromCache?: boolean },
  ): void;
  /** spec/15 § Side threads screen — drop a side branch's own permission card
   * once answered (local removal only; mirrors web's action of the same name). */
  resolveSideThreadPermission(chatId: string, branchId: string, requestId: string): void;
  setActiveChat(chatId: string | null): void;
  markRead(chatId: string): void;
  /**
   * A background fetch brought this chat's transcript onto the phone without
   * showing it (spec/12 § Offline reading), so the live stream never told the
   * list row about it. Move the row's head — preview and `lastSeq`, hence the
   * unread dot — to what was fetched. Only for a chat this phone has opened
   * before: for any other the whole history would read as unread.
   */
  noteTranscriptHead(chatId: string, events: readonly unknown[]): void;
  setArchived(chatId: string, archived: boolean): void;
  /** `pinnedAt` puts back the time a refused unpin took away; omitted, a pin is stamped now. */
  setPinned(chatId: string, pinned: boolean, pinnedAt?: number | null): void;
  /** Local optimistic update for snooze / unsnooze (spec/04 § Snooze). */
  setSnoozed(chatId: string, snoozedUntil: number | null): void;
  /** Optimistic rename; null clears back to the derived label. */
  setName(chatId: string, name: string | null): void;
  /** Local optimistic update for hide / Show (spec/04 § Hidden). */
  setHidden(chatId: string, hidden: boolean): void;
  /** Optimistic goal write (goal bar); reverted by the caller on failure. */
  setGoal(chatId: string, goal: string | null, plan?: GoalPlan): void;
  /** Optimistic reminder write (reminder bar). */
  setReminder(chatId: string, reminder: string | null, every?: ReminderEvery | null): void;
  /** Optimistic task-list write (task bar) — always the WHOLE list. */
  setTodos(chatId: string, todos: TodoItem[]): void;
  /** Optimistic disable/enable of a special thread (spec/06 § Disabled). */
  setDisabled(chatId: string, disabled: boolean): void;
  /**
   * Seed an optimistic row for a freshly-created chat that has no first message
   * yet (spec/15 § New chat flow). Mirrors web's `ensureChat`.
   *
   * The new-chat flow navigates to `/chats/<id>` the instant `POST /api/chats`
   * returns its 202 — well before the host's `chat.spawned` lands — so
   * without this the chat is not a key of `chats` at all for that window. Two
   * things break, and the second is what "New chat locked up on mobile" is:
   *
   *  1. The detail screen renders with `row === undefined`: title "Chat"
   *     instead of "New chat", folder crumb "—", and `Composer folder=
   *     undefined`, which silently disables `/` skill autocomplete.
   *  2. A connect handler that catches up only chats it finds by iterating
   *     `Object.keys(chats)` skips a row-less chat, so no history request is
   *     ever sent for it — and that request is what adds the
   *     chat to the server's per-connection `watchedChats`, which gates every
   *     `chat.message` / `chat.tool_call` / `chat.tool_result` /
   *     `chat.permission_request` (`DETAIL_LEVEL_EVENT_TYPES` in
   *     `packages/server/src/ws-hub.ts`). The chat then receives no reply ever.
   *     The phone hits this where the desktop does not, because it reconnects
   *     on every backgrounding and network change, and because on a cold start
   *     the detail screen's own mount-time `requestHistory` no-ops silently
   *     (the socket isn't open yet).
   *
   * No-op if the row already exists, so `chat.spawned`/`chat.state` reconcile
   * ONTO this row (`ensureRow` in `applyEvents` finds it) rather than racing a
   * second one into existence. This is NOT a fallback: it seeds only the two
   * facts the client genuinely knows (the id it was just given and the folder
   * the user picked); `hostId` stays empty because the host is genuinely
   * unknown until the host names it, and a spawn that FAILS still arrives as
   * `chat.error` and renders as the red `turn-error` row in the transcript
   * (`chat.error` is deliberately not detail-gated, so it lands regardless).
   */
  ensureChat(chatId: string, folder: string): void;
  /** Drop a chat and everything held for it; returns what was held, to `restoreChat` if the delete is refused. */
  removeChat(chatId: string): ChatSnapshot | null;
  /** Put back what `removeChat` returned. */
  restoreChat(snapshot: ChatSnapshot): void;
  appendLocalUserMessage(
    chatId: string,
    content: string,
    localId: string,
    attachments?: AttachmentRef[],
    opts?: { dedupeAgainstPersisted?: boolean; localAttachments?: LocalAttachment[] },
  ): void;
  /** Patch an outgoing turn (matched by `localId`) — upload progress, refs. */
  patchLocalMessage(chatId: string, localId: string, patch: Partial<ChatEventEntry>): void;
  /** Drop an outgoing turn the user discarded (× on a `Not uploaded` turn). */
  /** Empty a chat's timeline, so it can be rebuilt from the host (spec/15 § Instant open — a cached track the host disagrees with). */
  clearTimeline(chatId: string): void;
  /** Chats whose transcript has been asked for and not yet fully delivered. */
  replaying: Record<string, true>;
  setReplaying(chatId: string, on: boolean): void;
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
  /** Nothing in flight any more — the socket that carried the asks is gone. */
  clearReplaying(): void;
  removeLocalMessage(chatId: string, localId: string): void;
  /**
   * spec/12 § Guaranteed input delivery — delivery state machine for an
   * optimistic outgoing user turn, keyed by `localId`. See the web chatStore
   * for the full contract (observed → clear, exhausted → fail, retry → pending).
   */
  clearDelivery(chatId: string, localId: string): void;
  failDelivery(chatId: string, localId: string): void;
  retryDelivery(chatId: string, localId: string): void;
  _reset(): void;
}

/** A file an outgoing turn carries, as the local copy on this phone. */
export interface LocalAttachment {
  uri: string;
  name: string;
  mimeType: string;
  kind: 'image' | 'file';
}

/**
 * The row with `requestId` dropped from its pending set. The paused flags clear
 * only when nothing else is outstanding — a turn can pause on several approvals
 * at once, and the activity itself settles for real on the host's follow-up
 * `chat.state`. Shared by the tap path (`resolvePermission`) and the host's
 * `chat.permission_response` echo so both leave the row in the same shape.
 */
function rowWithPermissionResolved(row: ChatRow, requestId: string): ChatRow {
  const remaining = row.pendingPermissions.filter((p) => p.requestId !== requestId);
  return {
    ...row,
    pendingPermissions: remaining,
  };
}

/** Where the last `applyEvents` spent its time: building the next state, then `set` (every subscriber runs inside it). */
export let lastCommitTiming = { foldMs: 0, setMs: 0 };

/** When each chat was last opened on this phone; persisted (lib/visitedChats.ts). */
const visited: Record<string, number> = loadVisited();

function emptyRow(chatId: string, folder: string): ChatRow {
  return {
    chatId,
    name: null,
    // Unknown until `chat.spawned` names it.
    hostId: '',
    folder,
    // The floor of the resolution chain (spec/02 § Permission mode) — replaced
    // by the host's resolved value on the first `chat.state`.
    permissionMode: 'auto',
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    lastUserActivity: 0,
    lastReadSeq: visited[chatId] ?? -1,
    preview: null,
    pendingPermissions: [],
    lastSeq: 0,
    pendingWake: null,
    snoozedUntil: null,
    hidden: false,
    backgroundTasks: null,
    runningAgents: null,
    context: null,
    // Unknown until the roster or `chat.spawned` names it.
    model: null,
    // A chat is a person's until the roster or `chat.spawned` names a job.
    jobId: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    goal: null,
    goalQueue: [],
    goalReminderEvery: null,
    goalCheckInEvery: null,
    reminder: null,
    reminderEvery: null,
    todos: [],
    disabled: false,
  };
}

/**
 * A roster row laid over what the store already holds for that chat. A field
 * the row OMITS (an older server, or a cache written before the field existed)
 * keeps the known value rather than being wiped — the same "omitted is
 * unchanged" rule `chat.state` follows.
 */
function mergeListRow(prior: ChatRow | undefined, rosterRow: ChatListRow): ChatRow {
  const { lastMessagePreview, lastSeq: rosterSeq, ...r } = rosterRow;
  const base = prior ?? emptyRow(r.chatId, r.folder);
  return {
    ...base,
    ...r,
    // The roster knows the latest message, which the live stream tells only for
    // chats this phone has subscribed to. Take it unless the row already holds
    // something newer (a message that beat this answer).
    lastSeq: Math.max(base.lastSeq, rosterSeq ?? 0),
    preview:
      lastMessagePreview != null && (rosterSeq ?? 0) >= base.lastSeq
        ? lastMessagePreview
        : base.preview,
    awaitingState: false,
    model: r.model !== undefined ? r.model : (prior?.model ?? null),
    jobId: r.jobId !== undefined ? r.jobId : base.jobId,
    statusSummary: r.statusSummary !== undefined ? r.statusSummary : base.statusSummary,
    statusKind: r.statusKind !== undefined ? r.statusKind : base.statusKind,
    statusDeclared: r.statusDeclared !== undefined ? r.statusDeclared : base.statusDeclared,
    goal: r.goal !== undefined ? r.goal : base.goal,
    goalQueue: r.goalQueue !== undefined ? r.goalQueue : base.goalQueue,
    goalReminderEvery:
      r.goalReminderEvery !== undefined ? r.goalReminderEvery : base.goalReminderEvery,
    goalCheckInEvery: r.goalCheckInEvery !== undefined ? r.goalCheckInEvery : base.goalCheckInEvery,
    reminder: r.reminder !== undefined ? r.reminder : base.reminder,
    reminderEvery: r.reminderEvery !== undefined ? r.reminderEvery : base.reminderEvery,
    todos: r.todos !== undefined ? r.todos : base.todos,
    disabled: r.disabled !== undefined ? r.disabled : base.disabled,
    pendingWake: r.pendingWake !== undefined ? r.pendingWake : base.pendingWake,
    snoozedUntil: r.snoozedUntil !== undefined ? r.snoozedUntil : base.snoozedUntil,
    snoozeRecords: r.snoozeRecords !== undefined ? r.snoozeRecords : base.snoozeRecords,
    snoozeShown: r.snoozeShown !== undefined ? r.snoozeShown : base.snoozeShown,
    runningSince: r.runningSince !== undefined ? r.runningSince : base.runningSince,
    hidden: r.hidden !== undefined ? r.hidden : base.hidden,
    // `null` is the server's "not measured" (cold registry), not zero — it must
    // not wipe a live count the chat's own state events already delivered, or
    // the running list vanishes while tasks are still running.
    backgroundTasks: r.backgroundTasks ?? base.backgroundTasks,
    runningAgents: r.runningAgents !== undefined ? r.runningAgents : base.runningAgents,
    ...((r.chatStatus ?? base.chatStatus) ? { chatStatus: r.chatStatus ?? base.chatStatus } : {}),
    context: r.context !== undefined ? r.context : base.context,
  };
}

/**
 * Roster rows expanded into full store rows, keyed by id. A roster row that
 * does not carry `model` (an older server) keeps the model `existing` already
 * knows from the live stream rather than wiping it to unknown.
 */
/**
 * Chats the account roster (or a `chat.spawned`) has named. The cold-start roster
 * leaves archived chats out, so a frame about a chat that is in neither this set
 * nor the store is about a chat the Chats list must not show — never a
 * chat-creation event. Mirrors web's `rosteredChatIds`.
 */
const rosteredChatIds = new Set<string>();
const NO_CUTS: ReadonlyMap<string, number> = new Map();
/** False until the first roster lands; frames that beat it still create rows. */
let rosterLanded = false;

function rowsToRecord(
  rows: ChatListRow[],
  existing: Record<string, ChatRow> = {},
): Record<string, ChatRow> {
  const next: Record<string, ChatRow> = {};
  for (const r of rows) {
    // The roster's own fields are laid over a FRESH row; `existing` is consulted
    // only for what the roster does not carry (see `ChatListRow`) — the live
    // stream may have landed before this answer did (bootstrap opens the socket
    // first), and a refresh must not wipe it.
    const prior = existing[r.chatId];
    const fresh = emptyRow(r.chatId, r.folder);
    // A roster snapshot older than the last `chat.state` is a race, not news
    // (the same rule `chat.state` applies to itself): keep the live state.
    const live = prior !== undefined && prior.lastUpdated > r.lastUpdated;
    const answered =
      prior !== undefined &&
      r.lastUpdated > prior.lastUpdated &&
      r.chatStatus?.state !== 'waiting_for_user';
    next[r.chatId] = mergeListRow(
      prior
        ? {
            ...fresh,
            model: prior.model,
            context: prior.context,
            jobId: prior.jobId,
            statusSummary: prior.statusSummary,
            statusKind: prior.statusKind,
            statusDeclared: prior.statusDeclared,
            goal: prior.goal,
            goalQueue: prior.goalQueue,
            goalReminderEvery: prior.goalReminderEvery,
            goalCheckInEvery: prior.goalCheckInEvery,
            reminder: prior.reminder,
            reminderEvery: prior.reminderEvery,
            todos: prior.todos,
            disabled: prior.disabled,
            backgroundTasks: prior.backgroundTasks,
            preview: prior.preview,
            lastReadSeq: Math.max(fresh.lastReadSeq, prior.lastReadSeq),
            // A newer roster that no longer says awaiting-permission means the
            // request was answered (maybe elsewhere): holding the old flag
            // leaves "waiting on you" up on a running turn.
            pendingPermissions: answered ? [] : prior.pendingPermissions,
            lastSeq: prior.lastSeq,
          }
        : undefined,
      live
        ? {
            ...r,
            // An older roster must not roll the server's status back.
            ...(prior.chatStatus ? { chatStatus: prior.chatStatus } : {}),
            permissionMode: prior.permissionMode,
            lastUpdated: prior.lastUpdated,
            lastUserActivity: prior.lastUserActivity,
            // Hide / snooze bump `lastUpdated`, so a newer row holds the newer
            // answer to these too.
            hidden: prior.hidden,
            snoozedUntil: prior.snoozedUntil,
            snoozeRecords: prior.snoozeRecords,
            snoozeShown: prior.snoozeShown,
          }
        : r,
    );
  }
  return next;
}

/** The roster half of a full store row — what the cache round-trips. */
function toListRow(row: ChatRow): ChatListRow {
  return {
    chatId: row.chatId,
    name: row.name,
    hostId: row.hostId,
    folder: row.folder,
    permissionMode: row.permissionMode,
    status: row.status,
    pinned: row.pinned,
    pinnedAt: row.pinnedAt,
    lastUpdated: row.lastUpdated,
    lastUserActivity: row.lastUserActivity,
    pendingWake: row.pendingWake,
    snoozedUntil: row.snoozedUntil,
    ...(row.snoozeRecords !== undefined ? { snoozeRecords: row.snoozeRecords } : {}),
    ...(row.snoozeShown !== undefined ? { snoozeShown: row.snoozeShown } : {}),
    ...(row.runningSince !== undefined ? { runningSince: row.runningSince } : {}),
    hidden: row.hidden,
    backgroundTasks: row.backgroundTasks,
    runningAgents: row.runningAgents,
    ...(row.chatStatus ? { chatStatus: row.chatStatus } : {}),
    context: row.context,
    model: row.model,
    jobId: row.jobId,
    statusSummary: row.statusSummary,
    statusKind: row.statusKind,
    statusDeclared: row.statusDeclared,
    goal: row.goal,
    goalQueue: row.goalQueue,
    goalReminderEvery: row.goalReminderEvery,
    goalCheckInEvery: row.goalCheckInEvery,
    reminder: row.reminder,
    reminderEvery: row.reminderEvery,
    todos: row.todos,
    disabled: row.disabled,
    ...(row.continuedFrom !== undefined ? { continuedFrom: row.continuedFrom } : {}),
    ...(row.continuedIn !== undefined ? { continuedIn: row.continuedIn } : {}),
  };
}

/**
 * True once a turn's persisted echo has landed. The optimistic entry loses its
 * `localId` when that happens, so a lookup by `localId` cannot tell "sent" from
 * "removed" — this can.
 */
export function isLocalIdSettled(chatId: string, localId: string): boolean {
  const timeline = useChatStore.getState().timelines[chatId];
  const sent = timeline && rowsStateOf(timeline).held.byKey.get(localId);
  return sent !== undefined && sent.localId === undefined;
}

/** Edit one chat's transcript and publish it; nothing is published for a chat with none. */
function editChat(chatId: string, edit: (state: RowsState) => RowsState): void {
  const held = useChatStore.getState().timelines[chatId];
  const next = held && editTimeline(held, edit);
  if (next && next !== held) {
    useChatStore.setState((s) => ({ timelines: { ...s.timelines, [chatId]: next } }));
  }
}

/** A record that is copied the first time it is written, so a commit that never writes it hands back the map it was given. */
class Cow<T> {
  private copy: Record<string, T> | null = null;
  constructor(private readonly held: Readonly<Record<string, T>>) {}
  get value(): Record<string, T> {
    return this.copy ?? (this.held as Record<string, T>);
  }
  set(key: string, entry: T): void {
    (this.copy ??= { ...this.held })[key] = entry;
  }
}

function sameRow(a: ChatRow | undefined, b: ChatRow): boolean {
  if (a === undefined) return false;
  const keys = Object.keys(b) as (keyof ChatRow)[];
  return keys.length === Object.keys(a).length && keys.every((k) => a[k] === b[k]);
}

/**
 * Lay `changes` over the roster (`null` removes a chat) together with `extra`.
 * The roster is the one object every commit writes to in place, so a commit costs
 * the rows it names, not the account: a row equal to the one it replaces is left
 * alone, the index is patched for the rest, and the store's subscribers hear of it
 * once. Whoever reads `chats` reads it live; whoever needs to know that rows moved
 * listens to the index or selects the row.
 */
function commitRows(changes: Record<string, ChatRow | null>, extra: Partial<ChatState> = {}): void {
  const chats = useChatStore.getState().chats;
  const moved = Object.keys(changes).filter((id) => {
    const next = changes[id]!;
    return next === null ? chats[id] !== undefined : !sameRow(chats[id], next);
  });
  if (moved.length === 0 && Object.keys(extra).length === 0) return;
  for (const id of moved) {
    const next = changes[id]!;
    if (next === null) delete chats[id];
    else chats[id] = next;
  }
  patch(moved, chats);
  useChatStore.setState({ ...extra, chats });
}

/** Replace one chat's row with `change(row)`; nothing for a chat the store does not hold. */
function updateRow(chatId: string, change: (row: ChatRow) => ChatRow): void {
  const row = useChatStore.getState().chats[chatId];
  if (row) commitRows({ [chatId]: change(row) });
}

export const useChatStore = create<ChatState>((set, get) => ({
  // Painted from the on-device cache SYNCHRONOUSLY, at store construction —
  // before the first render, let alone the first network call (spec/15 §
  // Instant open (read cache)). The roster fetch in `bootstrap()` overwrites it
  // moments later.
  chats: rowsToRecord(loadCachedChatList()),
  activeChatId: null,
  timelines: {},
  queueRefusal: null,
  providerContext: {},
  toolRunSummaries: {},
  running: {},
  branchGraphs: {},
  replaying: {},
  sideThreadPermissions: {},
  rosterGeneration: 0,

  hydrate(rows) {
    saveCachedChatList(rows);
    rosterLanded = true;
    rosteredChatIds.clear();
    for (const r of rows) rosteredChatIds.add(r.chatId);
    // The device copy holds the chats in this list (spec/05 § Loading): drop
    // the transcripts of the rest, keeping any chat the phone has open.
    const keep = new Set(rosteredChatIds);
    const { timelines, activeChatId } = get();
    for (const chatId of Object.keys(timelines)) {
      if ((timelines[chatId]?.length ?? 0) > 0) keep.add(chatId);
    }
    if (activeChatId !== null) keep.add(activeChatId);
    pruneTranscripts(keep);
    const next = rowsToRecord(rows, get().chats);
    const gone = Object.keys(get().chats).filter((id) => next[id] === undefined);
    commitRows(
      { ...next, ...Object.fromEntries(gone.map((id) => [id, null])) },
      { rosterGeneration: get().rosterGeneration + 1 },
    );
  },

  mergeRows(rows) {
    if (rows.length === 0) return;
    const held = get().chats;
    commitRows(Object.fromEntries(rows.map((r) => [r.chatId, mergeListRow(held[r.chatId], r)])));
  },

  applyEvent(event) {
    get().applyEvents([event]);
  },

  applyEvents(events) {
    if (events.length === 0) return NO_CUTS;
    const foldStart = Date.now();
    const state = get();
    // The rows this batch wrote; read them through `rowOf`.
    const chats: Record<string, ChatRow> = {};
    const rowOf = (chatId: string): ChatRow | undefined => chats[chatId] ?? state.chats[chatId];
    const timelines = new Cow(state.timelines);
    const providerContext = new Cow(state.providerContext);
    const toolRunSummaries = new Cow(state.toolRunSummaries);
    const running = new Cow(state.running);
    const branchGraphs = new Cow(state.branchGraphs);
    const sideThreadPermissions = new Cow(state.sideThreadPermissions);
    let queueRefusal = state.queueRefusal;
    // Whether anything in this batch actually changed the store. A batch of
    // purely unhandled event types must not commit — an unconditional `set()`
    // hands every subscriber fresh `chats`/`timelines` identities and re-renders
    // the whole sidebar for nothing.
    let changed = false;
    // Whether the cached chat list must be rewritten after this batch.
    let listCacheDirty = false;
    // The events each chat's transcript is built from, in the order they came.
    const transcripts = new Map<string, WireEvent[]>();

    function ensureRow(chatId: string, folder?: string): ChatRow {
      const existing = rowOf(chatId);
      if (existing) return existing;
      const created = emptyRow(chatId, folder ?? '');
      chats[chatId] = created;
      return created;
    }

    for (const event of events) {
      // An entry of the server's chat index — it carries its feed position —
      // naming the chat active is the account's word that the chat is in the
      // list: one unarchived on another device comes back this way (spec/03 §
      // Account feed).
      if (event.type === 'chat.state' && event.feedPos !== undefined && event.status === 'active') {
        rosteredChatIds.add(event.chatId);
      }
      // Once the roster has landed, only `chat.spawned` and the server's index
      // create a chat. Any other chat-scoped frame for a chat neither rostered
      // nor already held (an archived chat that woke, a replay after a host
      // restart) would go through `ensureRow` and appear as a new ACTIVE row in
      // the Chats list.
      if (
        rosterLanded &&
        event.type !== 'chat.spawned' &&
        'chatId' in event &&
        typeof event.chatId === 'string' &&
        !rosteredChatIds.has(event.chatId) &&
        rowOf(event.chatId) === undefined
      ) {
        continue;
      }
      if ('chatId' in event && typeof event.chatId === 'string') {
        const list = transcripts.get(event.chatId);
        if (list) list.push(event);
        else transcripts.set(event.chatId, [event]);
      }
      switch (event.type) {
        case 'chat.spawned': {
          rosteredChatIds.add(event.chatId);
          // Possibly an archived or hidden chat a reconnecting host is
          // re-announcing: not listed until its `chat.state` says (as web).
          const unseen = rowOf(event.chatId) === undefined;
          const row = ensureRow(event.chatId, event.folder);
          // Keep the host: a chat row with no hostId cannot answer "is this
          // host's Claude connected?" or "whose disk is this folder on?".
          chats[event.chatId] = {
            ...row,
            ...(unseen ? { awaitingState: true } : {}),
            hostId: event.hostId,
            folder: event.folder,
            // Absent on a host with no model catalogue (or an older host):
            // "unchanged, don't guess" — the same rule as `chat.state` below.
            model: event.model !== undefined ? event.model : row.model,
            // Set once at spawn by the server; a frame without it (a user's
            // chat, or an older server) never clears one already known.
            jobId: event.jobId ?? row.jobId,
            ...(event.parentChatId !== undefined ? { parentChatId: event.parentChatId } : {}),
            ...(event.parentChatName !== undefined ? { parentChatName: event.parentChatName } : {}),
          };
          break;
        }
        case 'chat.state': {
          const row = ensureRow(event.chatId, event.folder);
          // `lastUpdated` is host-owned and only ever set from state frames, so an
          // older one is a replay/race, not news: applying it rolls `activity`
          // back (a tick on a working chat, orange on a finished one). As web.
          if (event.lastUpdated < row.lastUpdated) break;
          // The chat's status is the server's (spec/05 § Chat status): stored
          // as sent, never worked out or overridden here.
          chats[event.chatId] = {
            ...row,
            awaitingState: false,
            // The mode the host RESOLVED for the next turn (spec/02 § Permission
            // mode) — this is the only place a surface learns it, so a change made
            // on another surface lands here too.
            permissionMode: event.permissionMode,
            // spec/04 § Effort — omitted is unchanged, `null` clears to Default.
            effort: event.effort !== undefined ? event.effort : row.effort,
            status: event.status ?? row.status,
            pinned: event.pinned ?? row.pinned,
            pinnedAt: event.pinnedAt ?? row.pinnedAt,
            name: event.name ?? row.name,
            folder: event.folder ?? row.folder,
            lastUpdated: event.lastUpdated,
            // The host's high-water seq for the chat. A chat that finished while
            // this phone was away is only knowable as unread from here: the roster
            // carries no seq, and a chat not open gets no replay. Without it
            // `lastSeq` stays 0 and a visited chat reads as grey instead of `done`.
            lastSeq: Math.max(row.lastSeq, event.lastSeq ?? 0),
            // What was said last. Only when this frame reaches at least as far
            // as the row already does: a live message that landed first is newer.
            preview:
              event.lastMessagePreview != null && (event.lastSeq ?? 0) >= row.lastSeq
                ? event.lastMessagePreview
                : row.preview,
            // spec/14 § Sidebar ordering — an older host never sends the
            // field, so keep what is known rather than losing the sort key.
            lastUserActivity: event.lastUserActivity ?? row.lastUserActivity,
            // Server-owned links (spec/04 § Provider switches); an absent field keeps what is known.
            ...((event.continuedFrom ?? row.continuedFrom) !== undefined
              ? { continuedFrom: event.continuedFrom ?? row.continuedFrom }
              : {}),
            ...((event.continuedIn ?? row.continuedIn) !== undefined
              ? { continuedIn: event.continuedIn ?? row.continuedIn }
              : {}),
            // Incoming value wins whenever the host sends one (including an
            // explicit `null` clearing a fired/cancelled wake); an omitted field
            // (older host, or a `chat.state` not about the wake) preserves
            // what the row already had — matches the web chatStore.
            pendingWake: event.pendingWake !== undefined ? event.pendingWake : row.pendingWake,
            // Same rule as `pendingWake`: an explicit `null` is the host WAKING
            // the chat (spec/04 § Snooze), so it must land; an omitted field is a
            // `chat.state` about something else and preserves the known wake time.
            snoozedUntil: event.snoozedUntil !== undefined ? event.snoozedUntil : row.snoozedUntil,
            // What each snooze was and did (spec/04 § Snooze → Back); omitted by
            // an older host, which keeps what is known.
            snoozeRecords:
              event.snoozeRecords !== undefined ? event.snoozeRecords : row.snoozeRecords,
            snoozeShown: event.snoozeShown !== undefined ? event.snoozeShown : row.snoozeShown,
            runningSince: event.runningSince !== undefined ? event.runningSince : row.runningSince,
            // spec/04 § Hidden — same "omitted is unchanged" rule: an explicit
            // `false` is the chat leaving Hidden and must land.
            hidden: event.hidden !== undefined ? event.hidden : row.hidden,
            // spec/02 § Background task completions — same rule again: `0` is
            // the positive claim that nothing is running and must land; an
            // omitted field (a host too old to track them) preserves what
            // the row already had rather than reading as "none running".
            backgroundTasks:
              event.backgroundTasks !== undefined
                ? event.backgroundTasks
                : (row.backgroundTasks ?? null),
            runningAgents:
              event.runningAgents !== undefined ? event.runningAgents : (row.runningAgents ?? null),
            ...((event.chatStatus ?? row.chatStatus)
              ? { chatStatus: event.chatStatus ?? row.chatStatus }
              : {}),
            context: event.context !== undefined ? event.context : (row.context ?? null),
            // spec/04 § Model — the model the next turn runs on. Also the
            // acknowledgement of a `chat.model_request` from ANY surface. An
            // omitted field is "unchanged", never "no model".
            model: event.model !== undefined ? event.model : row.model,
            // spec/10 § Backend credentials — the account the latest turn ran
            // on. Absent until this host has run one; keep what is known.
            account: event.account !== undefined ? event.account : (row.account ?? null),
            // The status the Manager's Chats tab ranks by — same "omitted is
            // unchanged, explicit null clears" rule as web's chatStore.
            statusSummary:
              event.statusSummary !== undefined ? event.statusSummary : row.statusSummary,
            statusKind: event.statusKind !== undefined ? event.statusKind : row.statusKind,
            statusDeclared:
              event.statusDeclared !== undefined ? event.statusDeclared : row.statusDeclared,
            // Goal / reminder / task list / disabled: same "omitted is
            // unchanged" rule — an explicit `null` (or `[]`) clears, an absent
            // field is a `chat.state` about something else. Mirrors web.
            goal: event.goal !== undefined ? event.goal : row.goal,
            goalQueue: event.goalQueue !== undefined ? event.goalQueue : row.goalQueue,
            goalReminderEvery:
              event.goalReminderEvery !== undefined
                ? event.goalReminderEvery
                : row.goalReminderEvery,
            goalCheckInEvery:
              event.goalCheckInEvery !== undefined ? event.goalCheckInEvery : row.goalCheckInEvery,
            reminder: event.reminder !== undefined ? event.reminder : row.reminder,
            reminderEvery:
              event.reminderEvery !== undefined ? event.reminderEvery : row.reminderEvery,
            todos: event.todos !== undefined ? event.todos : row.todos,
            disabled: event.disabled !== undefined ? event.disabled : row.disabled,
          };
          // Hide / snooze are what a cold start paints from the cache, so keep the
          // cache in step or the next launch shows the old section until the roster lands.
          // Compared loosely: the roster omits an unset snooze where a state frame
          // sends `null`, and treating those as a change rewrote the whole cached
          // list once per chat on every catch-up — O(chats²) on the JS thread.
          // Saved once after the batch, not per event.
          if (
            Boolean(chats[event.chatId]!.hidden) !== Boolean(row.hidden) ||
            (chats[event.chatId]!.snoozedUntil ?? null) !== (row.snoozedUntil ?? null) ||
            Boolean(chats[event.chatId]!.snoozeShown) !== Boolean(row.snoozeShown)
          ) {
            listCacheDirty = true;
          }
          break;
        }
        case 'chat.message_delta': {
          const row = ensureRow(event.chatId);
          chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.messageSeq) };
          break;
        }
        case 'chat.message': {
          const row = ensureRow(event.chatId);
          // What was said is the chat's preview; the quiet lines (a failure, a divider, a notice
          // the host wrote itself) are not what anyone said.
          const quiet =
            event.error ||
            event.permissionModeChange !== undefined ||
            event.hostOffline ||
            event.recovery ||
            event.synthetic ||
            event.compaction ||
            (event.role === 'system' &&
              (event.sessionGone === true ||
                event.sessionChange?.handoff !== undefined ||
                event.handoffLink !== undefined));
          const said =
            event.role === 'system' && event.accountSwitch
              ? accountSwitchLine(event.accountSwitch)
              : stripVoicePrefix(event.content);
          chats[event.chatId] = {
            ...row,
            ...(quiet ? {} : { preview: headCodePoints(said, 140) }),
            // `lastUpdated` is the host's (`chat.state`), not this frame's arrival
            // time: a history read re-delivers entries, and stamping
            // "now" on each message would turn every read chat unread (as web).
            lastSeq: Math.max(row.lastSeq, event.seq),
          };
          break;
        }
        case 'chat.queued':
          ensureRow(event.chatId);
          break;
        case 'chat.queue_refused': {
          // The server refused a queue control; nothing changed locally, so the
          // message stays put. The chat screen says why (and restores an edit).
          queueRefusal = {
            chatId: event.chatId,
            localId: event.localId,
            action: event.action,
            reason: event.reason,
            nonce: (state.queueRefusal?.nonce ?? 0) + 1,
          };
          break;
        }
        case 'chat.note':
        case 'chat.error':
        case 'chat.tool_call':
        case 'chat.tool_result':
        case 'chat.artifact': {
          const row = ensureRow(event.chatId);
          chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
          break;
        }
        case 'chat.provider_context': {
          // spec/02 § Provider-level context — ONE entry per `providerType`:
          // the latest label/text, how many times it came, the first seq as
          // its stable position and the latest as the replay guard (a replay
          // re-delivering an applied event must not count it twice).
          const row = ensureRow(event.chatId);
          chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
          const held = providerContext.value[event.chatId] ?? {};
          const prior = held[event.providerType];
          if (prior && event.seq <= prior.lastSeq) break;
          providerContext.set(event.chatId, {
            ...held,
            [event.providerType]: {
              label: event.label,
              text: event.text,
              count: (prior?.count ?? 0) + 1,
              firstSeq: prior?.firstSeq ?? event.seq,
              lastSeq: event.seq,
            },
          });
          break;
        }
        case 'chat.branches': {
          // spec/04 § Branching — the chat's track graph. Not a transcript
          // event (no seq, not persisted) — see web's chatStore.ts case of the
          // same name.
          branchGraphs.set(event.chatId, {
            activeBranchId: event.activeBranchId,
            branches: event.branches,
          });
          break;
        }
        case 'chat.permission_request': {
          // spec/15 § Side threads screen — a side branch's own question is
          // tagged with its branchId. The main transcript draws only the
          // active branch's track, so this does NOT go into the chat's own
          // pendingPermissions/timeline; it goes to the side-thread screen's
          // own map instead, keyed per branch (mirrors web's chatStore.ts).
          const activeBranchId = branchGraphs.value[event.chatId]?.activeBranchId;
          if (event.branchId !== undefined && event.branchId !== activeBranchId) {
            const key = `${event.chatId}::${event.branchId}`;
            const existing = sideThreadPermissions.value[key] ?? [];
            if (existing.some((p) => p.requestId === event.requestId)) break;
            sideThreadPermissions.set(key, [
              ...existing,
              {
                requestId: event.requestId,
                tool: event.request.tool,
                description: event.request.description,
                args: event.request.args,
              },
            ]);
            break;
          }
          const row = ensureRow(event.chatId);
          // ALREADY HELD — same re-delivered-replay guard as `chat.error` above
          // and as web's `chatStore.ts`. `replayChat` in the host (G2-d1)
          // re-emits the canonical `chat.permission_request` for every
          // still-pending permission on the chat, ungated by the replay's
          // `fromSeq`, so ANY second replay re-delivers it — and without this
          // the Approve/Deny card was drawn twice. `requestId` is the identity
          // (`randomUUID()` per request in the host). Dedup BOTH halves: the
          // duplicate timeline card is the visible bug, and a duplicate
          // `pendingPermissions` entry inflates the awaiting-permission state.
          const alreadyHeld =
            (timelines.value[event.chatId] !== undefined &&
              rowsStateOf(timelines.value[event.chatId]!).held.byKey.has(`p${event.requestId}`)) ||
            row.pendingPermissions.some((p) => p.requestId === event.requestId);
          if (alreadyHeld) {
            chats[event.chatId] = { ...row, lastSeq: Math.max(row.lastSeq, event.seq) };
            break;
          }
          const perm: PendingPermission = {
            requestId: event.requestId,
            tool: event.request.tool,
            description: event.request.description,
            args: event.request.args,
          };
          chats[event.chatId] = {
            ...row,
            pendingPermissions: [...row.pendingPermissions, perm],
            lastSeq: Math.max(row.lastSeq, event.seq),
          };
          break;
        }
        case 'chat.permission_response': {
          // The host echoes this back to surfaces when IT resolves a request:
          // notably the spoken yes/no path (spec/07 § Permission prompts during
          // voice), where this surface never sent the response and so never
          // resolved the card itself. Without this case an answered prompt sat
          // in the transcript with its options still live for the rest of the
          // chat. The follow-up `chat.state` settles the activity but says
          // nothing about the card.
          //
          // `chatId` is carried ONLY on that host→surface echo (spec/03 — the
          // surface→host ingress keys on requestId alone); with no chatId
          // there is no card to address, so the frame is not a store event.
          if (event.chatId === undefined) continue;
          const chatId = event.chatId;
          // A side thread's own question is held per branch, not on the row:
          // answered elsewhere, it has to leave there as well.
          for (const [key, held] of Object.entries(sideThreadPermissions.value)) {
            if (!key.startsWith(`${chatId}::`)) continue;
            const left = held.filter((p) => p.requestId !== event.requestId);
            if (left.length === held.length) continue;
            sideThreadPermissions.set(key, left);
            changed = true;
          }
          const row = rowOf(chatId);
          // A response for a chat this surface has never loaded has nothing to
          // resolve — seeding a row from it would invent a chat out of an answer.
          if (!row) continue;
          chats[chatId] = rowWithPermissionResolved(row, event.requestId);
          break;
        }
        case 'chat.tool_run_summary': {
          const first = event.callIds[0];
          if (first === undefined) continue;
          toolRunSummaries.set(event.chatId, {
            ...toolRunSummaries.value[event.chatId],
            [first]: {
              callIds: event.callIds,
              summary: event.summary,
              ...(event.error !== undefined ? { error: event.error } : {}),
              ...(event.live === true ? { live: true } : {}),
            },
          });
          break;
        }
        case 'chat.running': {
          running.set(event.chatId, { items: event.items, problems: event.problems ?? [] });
          break;
        }
        default:
          // Not a store event — nothing to commit for it.
          continue;
      }
      changed = true;
    }

    if (listCacheDirty) scheduleChatListSave(() => Object.values(get().chats).map(toListRow));
    const cuts = new Map<string, number>();
    const republished: string[] = [];
    for (const [chatId, chatEvents] of transcripts) {
      const before = rowsStateOf(timelines.value[chatId] ?? []);
      const row = state.chats[chatId];
      const applied = applyEvents(
        before,
        chatEvents,
        factsOf(before, row, branchGraphs.value[chatId]?.activeBranchId),
      );
      republished.push(...applied.republished);
      if (applied.state === before) continue;
      changed = true;
      // A transcript that has outgrown its window is cut back to it; the server
      // keeps the older rows (lib/chatWindow).
      const window = chatWindowOf(chatId);
      const cut =
        applied.state.rows.length > window + CHAT_WINDOW_SLACK
          ? cutToWindow(applied.state, window)
          : null;
      if (cut) cuts.set(chatId, cut.droppedBelow);
      timelines.set(chatId, entriesOf(cut?.state ?? applied.state));
    }
    if (!changed) return NO_CUTS;
    // The chat on screen is read: anything landing while it is open has been seen.
    // Only while the app is foregrounded — a backgrounded phone has not seen it.
    const activeId = state.activeChatId;
    const arow = activeId ? rowOf(activeId) : undefined;
    if (activeId && arow && AppState.currentState === 'active') {
      if (arow.lastReadSeq < arow.lastSeq) {
        chats[activeId] = { ...arow, lastReadSeq: arow.lastSeq };
        visited[activeId] = arow.lastSeq;
        saveVisited(visited);
      }
    }
    const setStart = Date.now();
    commitRows(chats, {
      timelines: timelines.value,
      queueRefusal,
      providerContext: providerContext.value,
      toolRunSummaries: toolRunSummaries.value,
      running: running.value,
      branchGraphs: branchGraphs.value,
      sideThreadPermissions: sideThreadPermissions.value,
    });
    for (const url of republished) refreshArtifactViewer(apiUrl(url));
    lastCommitTiming = { foldMs: setStart - foldStart, setMs: Date.now() - setStart };
    return cuts;
  },

  resolvePermission(chatId, requestId, decision, answers, opts) {
    // The host's `chat.permission_response` carries no seq, so the transcript
    // cache cannot hold it as an event; keep the answer beside the cached
    // request or a restart redraws the card open and blank.
    if (opts?.fromCache !== true) saveResolution(chatId, requestId, decision, answers);
    const state = get();
    const row = state.chats[chatId];
    if (!row) return;
    commitRows({ [chatId]: rowWithPermissionResolved(row, requestId) });
    editChat(
      chatId,
      (rows) =>
        applyEvents(
          rows,
          [
            {
              type: 'chat.permission_response',
              requestId,
              chatId,
              approve: decision === 'approve',
              decision,
              answers,
            },
          ],
          rows.facts,
        ).state,
    );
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

  setActiveChat(chatId) {
    set({ activeChatId: chatId });
    if (chatId !== null) get().markRead(chatId);
  },

  noteTranscriptHead(chatId, events) {
    const row = get().chats[chatId];
    if (!row || row.lastReadSeq < 0) return;
    let lastSeq = row.lastSeq;
    let preview = row.preview;
    let previewSeq = -1;
    for (const raw of events) {
      const e = raw as {
        type?: string;
        seq?: unknown;
        role?: string;
        content?: unknown;
        error?: unknown;
        synthetic?: unknown;
        sessionChange?: unknown;
        handoffLink?: unknown;
        permissionModeChange?: unknown;
        accountSwitch?: unknown;
      };
      if (typeof e.seq !== 'number') continue;
      if (e.seq > lastSeq) lastSeq = e.seq;
      const spoken =
        e.type === 'chat.message' &&
        (e.role === 'user' || e.role === 'assistant') &&
        typeof e.content === 'string' &&
        !e.error &&
        !e.synthetic &&
        e.permissionModeChange === undefined &&
        e.accountSwitch === undefined;
      if (spoken && e.seq >= previewSeq) {
        previewSeq = e.seq;
        const text = stripVoicePrefix(e.content as string);
        preview = headCodePoints(text, 140);
      }
    }
    if (lastSeq === row.lastSeq && preview === row.preview) return;
    commitRows({ [chatId]: { ...row, lastSeq, preview } });
  },

  markRead(chatId) {
    const row = get().chats[chatId];
    if (!row) return;
    // Advance the watermark to the highest seq seen; new activity re-marks the
    // chat unread, a replay of older seqs does not. Never lowered.
    const nextRead = Math.max(row.lastReadSeq, row.lastSeq);
    if (nextRead === row.lastReadSeq) return;
    visited[chatId] = nextRead;
    saveVisited(visited);
    commitRows({ [chatId]: { ...row, lastReadSeq: nextRead } });
  },

  setArchived(chatId, archived) {
    updateRow(chatId, (row) => ({ ...row, status: archived ? 'archived' : 'active' }));
  },

  setPinned(chatId, pinned, pinnedAt) {
    updateRow(chatId, (row) => ({
      ...row,
      pinned,
      pinnedAt: pinned ? (pinnedAt ?? Date.now()) : null,
    }));
  },

  setSnoozed(chatId, snoozedUntil) {
    // Moves past the roster the phone holds, so a stale one cannot undo it; the
    // host's own bump is at least this high, so its confirming frame still lands.
    updateRow(chatId, (row) => ({ ...row, snoozedUntil, lastUpdated: row.lastUpdated + 1 }));
    saveCachedChatList(Object.values(get().chats).map(toListRow));
  },

  setName(chatId, name) {
    updateRow(chatId, (row) => ({ ...row, name }));
  },

  setHidden(chatId, hidden) {
    updateRow(chatId, (row) => ({ ...row, hidden, lastUpdated: row.lastUpdated + 1 }));
    saveCachedChatList(Object.values(get().chats).map(toListRow));
  },

  setGoal(chatId, goal, plan = {}) {
    updateRow(chatId, (row) => ({
      ...row,
      goal,
      goalQueue: goal === null ? [] : (plan.then ?? []),
      goalReminderEvery: goal === null ? null : (plan.remindEvery ?? null),
      goalCheckInEvery: goal === null ? null : (plan.checkInEvery ?? null),
    }));
  },

  setReminder(chatId, reminder, every = null) {
    updateRow(chatId, (row) => ({
      ...row,
      reminder,
      reminderEvery: reminder === null ? null : every,
    }));
  },

  setTodos(chatId, todos) {
    updateRow(chatId, (row) => ({ ...row, todos }));
  },

  setDisabled(chatId, disabled) {
    updateRow(chatId, (row) => ({ ...row, disabled }));
  },

  ensureChat(chatId, folder) {
    const state = get();
    // Already known (the row was hydrated, or `chat.spawned` beat us here) —
    // leave it exactly as it is. Overwriting would throw away the host's
    // resolved activity/permissionMode and re-seed a stale folder.
    if (state.chats[chatId]) return;
    commitRows({ [chatId]: emptyRow(chatId, folder) });
  },

  removeChat(chatId) {
    const before = get();
    const snapshot: ChatSnapshot | null = before.chats[chatId]
      ? {
          chatId,
          row: before.chats[chatId],
          timeline: before.timelines[chatId],
          providerContext: before.providerContext[chatId],
          toolRunSummaries: before.toolRunSummaries[chatId],
          running: before.running[chatId],
          branchGraph: before.branchGraphs[chatId],
          sideThreadPermissions: Object.fromEntries(
            Object.entries(before.sideThreadPermissions).filter(([k]) =>
              k.startsWith(`${chatId}::`),
            ),
          ),
          visitedAt: visited[chatId],
        }
      : null;
    const timelines = { ...get().timelines };
    const providerContext = { ...get().providerContext };
    const toolRunSummaries = { ...get().toolRunSummaries };
    const running = { ...get().running };
    const branchGraphs = { ...get().branchGraphs };
    const sideThreadPermissions = { ...get().sideThreadPermissions };
    delete visited[chatId];
    saveVisited(visited);
    delete timelines[chatId];
    delete providerContext[chatId];
    delete toolRunSummaries[chatId];
    delete running[chatId];
    delete branchGraphs[chatId];
    for (const key of Object.keys(sideThreadPermissions)) {
      if (key.startsWith(`${chatId}::`)) delete sideThreadPermissions[key];
    }
    // Drop it from the cache too, or a chat deleted on this device is painted
    // back on the next launch and only disappears once the roster fetch lands.
    const next: Partial<ChatState> = {
      timelines,
      providerContext,
      toolRunSummaries,
      running,
      branchGraphs,
      sideThreadPermissions,
    };
    if (get().activeChatId === chatId) next.activeChatId = null;
    commitRows({ [chatId]: null }, next);
    saveCachedChatList(Object.values(get().chats).map(toListRow));
    return snapshot;
  },

  restoreChat(snap) {
    const { chatId } = snap;
    const s = get();
    const put = <T>(held: Record<string, T>, value: T | undefined): Record<string, T> =>
      value === undefined ? held : { ...held, [chatId]: value };
    if (snap.visitedAt !== undefined) {
      visited[chatId] = snap.visitedAt;
      saveVisited(visited);
    }
    commitRows(snap.row === undefined ? {} : { [chatId]: snap.row }, {
      timelines: put(s.timelines, snap.timeline),
      providerContext: put(s.providerContext, snap.providerContext),
      toolRunSummaries: put(s.toolRunSummaries, snap.toolRunSummaries),
      running: put(s.running, snap.running),
      branchGraphs: put(s.branchGraphs, snap.branchGraph),
      sideThreadPermissions: { ...s.sideThreadPermissions, ...snap.sideThreadPermissions },
    });
    saveCachedChatList(Object.values(get().chats).map(toListRow));
  },

  appendLocalUserMessage(chatId, content, localId, attachments, opts) {
    // Optimistic local echo while the wire round-trip lands. Negative seq so
    // it never collides with a server seq (and is naturally ordered first
    // when a real seq arrives). Starts delivery-pending (spec/12).
    const state = get();
    if (opts?.dedupeAgainstPersisted) {
      // Voice notes only (`opts.dedupeAgainstPersisted`): the HTTP upload's
      // response reaches THIS call after the server has already sent
      // `chat.input` to the host, so the host's persisted `chat.message`
      // broadcast can win the race over the main WS and land first — with no
      // localId of ours yet to reconcile against (the host generates its
      // own), the `chat.message` handler has nothing to match and pushes it
      // as a plain entry. Without this guard this call then pushes an
      // undeduped second copy of the same turn. NOT applied to typed sends
      // (the default/composer path): those always call this BEFORE the
      // message is even sent to the server, so an existing same-content
      // persisted entry there is a genuinely distinct earlier message, not
      // a race — suppressing it would silently drop a legitimate repeat send.
      const existing = state.timelines[chatId];
      const alreadyPersisted = existing?.some(
        (e) =>
          e.kind === 'message' &&
          e.role === 'user' &&
          e.content === content &&
          e.localId === undefined,
      );
      if (alreadyPersisted) return;
    }
    // A turn with local files to upload starts in the upload state, not
    // delivery-pending: nothing has been sent yet (spec/15 § Composer →
    // Attachments). It becomes an ordinary send once the uploads land.
    const local = opts?.localAttachments ?? [];
    const sent: Entry = {
      key: localId,
      seq: OUT_OF_BAND_SEQ,
      rank: OUT_OF_BAND_SEQ,
      kind: 'message',
      role: 'user',
      content,
      localId,
      deliveryPending: local.length === 0,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(local.length > 0
        ? { localAttachments: local, upload: { done: 0, total: local.length, failed: false } }
        : {}),
    };
    const list = editTimeline(state.timelines[chatId] ?? [], (rows) => parkLocal(rows, sent));
    const row = state.chats[chatId] ?? emptyRow(chatId, '');
    set({
      timelines: { ...state.timelines, [chatId]: list },
      chats: {
        ...state.chats,
        [chatId]: {
          ...row,
          preview: headCodePoints(content, 140),
          // spec/14 § Sidebar ordering — optimistic, so the row moves to the
          // top of its folder the instant the user sends, not once the
          // host's `chat.state` round-trips back.
          lastUserActivity: Date.now(),
        },
      },
    });
  },

  patchLocalMessage(chatId, localId, patch) {
    editChat(chatId, (rows) => editEntry(rows, localId, (e) => ({ ...e, ...patch }) as Entry));
  },

  clearTimeline(chatId) {
    set((s) => ({ timelines: { ...s.timelines, [chatId]: [] } }));
  },

  noteHistoryTurnEnds(chatId, ends) {
    editChat(chatId, (rows) => noteTurnEnds(rows, ends));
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

  removeLocalMessage(chatId, localId) {
    editChat(chatId, (rows) => editEntry(rows, localId, () => null));
  },

  clearDelivery(chatId, localId) {
    get().patchLocalMessage(chatId, localId, { deliveryPending: false, deliveryFailed: false });
  },

  failDelivery(chatId, localId) {
    get().patchLocalMessage(chatId, localId, { deliveryPending: false, deliveryFailed: true });
  },

  retryDelivery(chatId, localId) {
    get().patchLocalMessage(chatId, localId, { deliveryPending: true, deliveryFailed: false });
  },

  _reset() {
    rosterLanded = false;
    rosteredChatIds.clear();
    for (const id of Object.keys(visited)) delete visited[id];
    saveVisited(visited);
    saveCachedChatList([]);
    resetChatWindows();
    set({
      chats: {},
      activeChatId: null,
      timelines: {},
      queueRefusal: null,
      providerContext: {},
      toolRunSummaries: {},
      running: {},
      branchGraphs: {},
      replaying: {},
      sideThreadPermissions: {},
    });
  },
}));

followRows(useChatStore);

/** One chat's row; the caller renders again only when that row changes. */
export function useChatRow(chatId: string): ChatRow | undefined {
  return useChatStore((s) => s.chats[chatId]);
}

/** A copy of the chat rows, taken again whenever the roster's structure moves (not on every streamed token). */
export function useRosterRows(): Record<string, ChatRow> {
  const version = useRosterVersion();
  return React.useMemo(() => ({ ...useChatStore.getState().chats }), [version]);
}

export type { ChatRow, DisplayBadge };
export { deriveBadge };
