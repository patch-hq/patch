// A chat as the surfaces hold it. A chat's
// status is the server's (`chatStatus`, spec/05 § Chat status): the surface
// stores it with its row and displays it, and never works one out itself.

import type { AccessCard, LevelOffer } from '@patch/wire/access';
import type {
  ScreenSessionView,
  ChatContextUsage,
  ChatStatus,
  EffortLevel,
  GoalSetView,
  PendingWake,
  PermissionMode,
  ReminderEvery,
  SensitiveCard,
  SnoozeRecord,
  StatusKind,
  TodoItem,
  DecisionView,
} from '@patch/wire';

export interface ChatRow {
  chatId: string;
  name: string | null;
  /**
   * The host this chat is pinned to (`chat.spawned`), fixed for its life.
   * Empty only for a row the surface created optimistically before the
   * host's `chat.spawned` reconciled it — every host-scoped action on the
   * chat refuses while it is empty rather than guessing a host.
   */
  hostId: string;
  folder: string;
  /** The effective permission mode the chat's next turn will use (`chat.state`). */
  permissionMode: PermissionMode;
  status: ChatStatus;
  pinned: boolean;
  pinnedAt: number | null;
  /** A special thread turned off (spec/06 § Disabled). `false` for ordinary chats. */
  disabled: boolean;
  lastUpdated: number;
  /** ms epoch the chat last really did something; a row shows this, not `lastUpdated`, which also moves on hide and snooze. */
  lastActivityAt: number;
  /**
   * ms epoch of the user's own last activity on this chat — when they last
   * sent a message, or chat creation if they never have (spec/14 § Sidebar
   * ordering). `chatGroups.ts` sorts Pinned and Folders rows by this instead
   * of `lastUpdated`, so an agent reply, a status change, a job tick or a
   * finished turn never moves a row.
   */
  lastUserActivity: number;
  /** ms epoch the chat was created; absent until the host reports it. The Created sort key. */
  createdAt?: number;
  /**
   * spec/04 § Provider switches, § Moving to another host — the chat this one
   * continues, and the chat that continues it. Server-owned; absent on a chat
   * with no link. The list shows a thread once, as its newest chat.
   */
  continuedFrom?: string;
  continuedIn?: string;
  /** The account's read mark, owned by the server (spec/14 § Mark-as-read). -1 is nothing read. */
  readSeq?: number;
  /**
   * The seq of the chat's latest agent message. The unread badge reads this
   * rather than `lastSeq`, which moves for every record (notes, tool rows, call
   * summaries).
   */
  lastMessageSeq?: number;
  /**
   * Durable first-user-message snippet — the sidebar one-line label for a row
   * (used for archived rows, which carry no live timeline). Captured ONCE from
   * the first user message and never overwritten by later turns, so the label
   * stays stable instead of flipping as a turn streams.
   */
  preview: string | null;
  /** The agent's latest reply, as the roster and the live stream tell it; what a list card shows. */
  lastReply?: string | null;
  /** The chat's goals and the judge's marks (spec/04 § Goals). `null` when none is set. */
  goalSet: GoalSetView | null;
  /**
   * The chat's reminder (patch/todo.md — Reminders). A configurable reminder to
   * do / not do something, shown in a banner at the top of the chat. `null` when
   * no reminder is set.
   */
  reminder: string | null;
  /** How often the reminder is re-injected into the agent; `null` = banner only. */
  reminderEvery?: ReminderEvery | null;
  /**
   * The chat's pending self-wake (spec/02 § Self-wake) — the message the host
   * will deliver back into this chat, and when. Drives the wake bar above the
   * chat (patch/todo.md — "cron should be visible in a bar above the chat,
   * showing how long until next wakeup and the prompt"). `null` when nothing is
   * armed; clears when the wake fires or is cancelled.
   */
  pendingWake: PendingWake | null;
  /**
   * The chat's task list (spec/02 § Task list), mirrored from the agent's native
   * TodoWrite and editable from here. Drives the task bar above the transcript.
   * Empty until the agent writes a list.
   */
  todos: TodoItem[];
  /** The chat's open decision cards (spec/09 § `patch_decide`), pinned on the composer. */
  decisions?: DecisionView[];
  /**
   * Auto-generated one-line "current status" summary of the thread and any
   * action it needs (patch/todo.md § Features to add — "Current status"). Shown
   * nested under the sidebar row. `null` until the host generates one.
   */
  statusSummary: string | null;
  /** What a declared ask wants of the user, one line each; `statusSummary` is the headline. */
  statusItems?: string[];
  /**
   * Whether the thread is paused on a user `question` or simply `complete`
   * (stopped, nothing outstanding). Drives the sidebar's distinct treatment of
   * the two. `null` until a summary lands.
   */
  statusKind: StatusKind | null;
  /**
   * Whether `statusKind` is a real declared status (`patch_ask_human` /
   * `patch_report`) rather than a generated one-shot's guess. Only a declared
   * `question` outranks the read/unread check in `deriveBadge` (@patch/wire) — a generated
   * guess is a frequent false positive (any reply containing a `?`) and must
   * not freeze the row indigo forever. `null`/`false` for a generated status
   * or when nothing has landed.
   */
  statusDeclared: boolean | null;
  /**
   * ms epoch this chat is snoozed until (spec/04 § Snooze), or `null` when it
   * is not snoozed. Snoozed ⇔ `snoozedUntil > Date.now()` — derived at render
   * time, so a snooze that lapses while the app is open simply comes back.
   */
  snoozedUntil: number | null;
  /**
   * What each snooze of the chat was and what happened in it (spec/04 § Snooze),
   * oldest first. Drives the Back state and the transcript divider. Optional
   * like `hidden`; absent is none.
   */
  snoozeRecords?: SnoozeRecord[];
  /** The folder is not trusted (spec/04 § Folder trust); absent is not known to be untrusted. */
  folderUntrusted?: boolean;
  /** Untrusting the folder would take effect; absent is not offered. */
  folderCanUntrust?: boolean;
  /** The tools switched off for the chat, as its host keeps them; absent until a host has said. */
  disabledTools?: string[];
  /** ms epoch the chat's current run began; `null`/absent when it is not running. */
  runningSince?: number | null;
  /**
   * Running out of the active list (spec/04 § Hidden), from `chat.state`. A
   * separate axis from `status`, like `snoozedUntil`: the chat is drawn hidden
   * only while it is also `active` (`isHidden`) — an archived chat may keep the
   * flag and is drawn as archived.
   *
   * Optional like `backgroundTasks`, so the row fixtures that say nothing about
   * it do not all have to declare it; `newRow` sets it. Absent is not hidden,
   * which is also what the wire's absent field means.
   */
  hidden?: boolean;
  /**
   * Known only from a `chat.spawned` frame, with no `chat.state` or snapshot
   * yet. A host re-announces every chat it holds on (re)connect, archived and
   * hidden ones included, as `chat.spawned` then `chat.state`; until the state
   * lands the row's status is a default, not a fact, so the sidebar leaves it
   * out (`groupChats`) rather than drawing an archived chat as active for one
   * batch. Absent or false is settled.
   */
  awaitingState?: boolean;
  /** Pending permission requests (unanswered). */
  pendingPermissions: PendingPermission[];
  /** Highest seq we've seen — the cursor history reads catch up from. */
  lastSeq: number;
  /**
   * The job whose `spawn` action created this chat (spec/08 § Action), or
   * `null` for a chat a user/surface started. Server-populated, set once at
   * spawn time and never changed — what the automation filter matches
   * (spec/04 § Chat query). It never moves a chat between sections.
   */
  jobId: string | null;
  /**
   * The chat whose `patch_spawn` created this one, from `chat.spawned`; absent
   * for a chat a person or a job started. Drives the "Started by" banner.
   */
  parentChatId?: string;
  /** The parent's name as the host knew it at spawn; used when the parent is not in the local store. */
  parentChatName?: string;
  /** The chat this is a `patch_agent` subagent of, from `chat.spawned` and `chat.state`; no list shows such a chat. */
  subagentOf?: string;
  /**
   * The model this chat is running on: what it spawned with (`chat.spawned`),
   * then whatever a later change made it (`chat.state`, spec/04 § Model). Shown
   * in the header's folder crumb, which is also the control that changes it.
   * `null` when the chat's host has no model catalogue support configured to
   * report one — a `null` here is "not known", never a model.
   */
  model: string | null;
  /**
   * The Claude thinking-effort override this chat is running at (spec/04 §
   * Effort), mirrored the same way `model` is. `null` when no override is set
   * or the chat is on the Codex backend — either way there is nothing to show
   * beyond the picker reading "Default".
   */
  effort: EffortLevel | null;
  /** Since when the turn has been held for its host to wake fully; `null` when not held. */
  waitingForWakeSince?: number | null;
  /**
   * The account the chat's latest turn ran on (`chat.state`, spec/10 § Backend
   * credentials). Null until a turn has run on the host holding the chat.
   */
  account?: { id: string; label: string } | null;
  /**
   * The shared account the chat's turns START on (`chat.state`); null is "by
   * strategy". Undefined until a host that knows the field has said.
   */
  preferredAccountId?: string | null;
  /**
   * How many of this chat's backgrounded commands and sub-agents are still
   * RUNNING, as the host counted them (`chat.state`, spec/02 § Background
   * task completions). Drives the sidebar's `background` badge.
   *
   * `null` is UNKNOWN and is never rendered as anything: a row that has not
   * yet heard a state frame knows nothing. `0` is the positive claim that nothing is running.
   * The distinction is the whole point — drawing "nothing running" from silence
   * is the guess this field exists to avoid (spec/12 — NO FALLBACK).
   *
   * Optional like `limitBlock`, so the row fixtures that say nothing about it do
   * not all have to declare it; `newRow` sets it, so every row the app
   * actually builds carries it.
   */
  backgroundTasks?: number | null;
  /**
   * The running `patch_delegate` sub-agent share of `backgroundTasks` (the
   * rest are `patch_watch` tasks). Same unknown-is-not-zero rule.
   */
  runningAgents?: number | null;
  /** The screen session this chat has on its host's computer. `null` is none; absent is not yet said, or a host too old to say. */
  screen?: ScreenSessionView | null;
  /**
   * The chat's status as the server decided it (spec/05 § Chat status). The
   * only status a surface shows; absent until the server's first word on the
   * chat, and then no status is shown rather than an assumed one.
   */
  chatStatus?: import('@patch/wire').ChatStatusInfo;
  /**
   * `callId`s of this chat's open tool calls (one array entry per outstanding
   * call, pushed on `chat.tool_call`, removed on its `chat.tool_result`,
   * cleared on stop/idle), so a single call's own row can ask "is MY call
   * still open" instead of "is the chat working on something". Never read as
   * the chat's status. Without this a call's row fell back to a chat-wide
   * check, which is also true for a LATER call in a promoted turn —
   * so a tool call the user had already cancelled kept showing a live spinner
   * and ticking elapsed time for as long as the chat went on being busy with
   * something else entirely.
   */
  openCallIds?: string[];
  /**
   * How full the chat's context window is (spec/14 § Composer — context ring).
   * `null`/absent means nothing measured, which draws no ring — not an empty one.
   */
  context?: ChatContextUsage | null;
}

/** One category of Claude Code's own provider-level context a chat has received (`chat.provider_context`), the latest of it and how often it came. */
export interface ProviderContextEntry {
  label: string;
  text: string;
  /** How many `chat.provider_context` events of this `providerType` have landed. */
  count: number;
  /** Seq of the first occurrence: the entry's stable position. */
  firstSeq: number;
  /** Seq of the latest occurrence applied: the replay-dedup guard. */
  lastSeq: number;
}

export interface PendingPermission {
  requestId: string;
  tool: string;
  description: string | undefined;
  /** The description is the agent's own words. */
  agentWords?: true;
  /** `args.changes` is the change to files the agent's program reported. */
  fileChanges?: true;
  args: unknown;
  /** A sensitive action's card, drawn in place of the tool. A host below protocol 36 sends this. */
  sensitive?: SensitiveCard;
  /** A request for agent access: its card, and the wider levels it offers. */
  access?: AccessCard;
  levels?: LevelOffer[];
}

/** The chat's status as the server sent it, or undefined before its first word. */
export function statusOf(row: { chatStatus?: { state: string } } | undefined): string | undefined {
  return row?.chatStatus?.state;
}

/** Whether a list may show this chat. A subagent is reached by id from its parent and is in no list, count or queue. */
export function isListed(row: { subagentOf?: string } | undefined): boolean {
  return row !== undefined && row.subagentOf === undefined;
}

/** The rows a list may draw, from the store's by-id record. */
export function listedRows<R extends { subagentOf?: string }>(
  chats: Readonly<Record<string, R>>,
): R[] {
  return Object.values(chats).filter(isListed);
}

/** The listed rows by chat id. */
export function listedById<R extends { chatId: string; subagentOf?: string }>(
  chats: Readonly<Record<string, R>>,
): Record<string, R> {
  return Object.fromEntries(listedRows(chats).map((r) => [r.chatId, r]));
}

/** The server says a turn is in flight on this chat. */
export function isRunning(row: { chatStatus?: { state: string } } | undefined): boolean {
  return statusOf(row) === 'running';
}

/** The server says a turn is in flight or waiting on the user. */
export function isTurnOpen(row: { chatStatus?: { state: string } } | undefined): boolean {
  const s = statusOf(row);
  return s === 'running' || s === 'waiting_for_user';
}

/** spec/04 § Snooze — a chat is snoozed only while its wake time is still ahead. */
export function isSnoozed(row: { snoozedUntil: number | null }, now: number = Date.now()): boolean {
  return row.snoozedUntil !== null && row.snoozedUntil > now;
}

/**
 * spec/04 § Hidden — drawn in the Hidden section, and nowhere else, while it is
 * active OR errored. A background job does not stop being hidden merely because
 * it failed. Archived/deleted lifecycle states still take precedence.
 */
export function isHidden(row: { status: ChatStatus; hidden?: boolean }): boolean {
  return row.status !== 'archived' && row.status !== 'deleted' && row.hidden === true;
}
