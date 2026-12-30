// A chat as the roster shows it: one row, kept in the database and mirrored from what the host reports.

import type {
  ChatBranch,
  ChatContextUsage,
  ChatStateEvent,
  ChatStatusInfo,
  DecisionView,
  EffortLevel,
  GoalSetView,
  PendingWake,
  PermissionMode,
  ScreenSessionView,
  SnoozeRecord,
  StatusKind,
  TodoItem,
} from './index.js';

export interface ChatSummary {
  chatId: string;
  name: string | null;
  /**
   * One-line snippet of the first user message (G2-d4). Lets the sidebar label
   * unnamed/archived rows distinctly even when several share a folder basename.
   * Null until the first user turn lands.
   */
  preview: string | null;
  /**
   * One-line snippet of the chat's latest user/assistant message and the host's
   * high-water seq, mirrored from `chat.state`. They let the roster (REST) carry
   * what the phone otherwise learns only from a live subscription. Optional: a
   * row from before the fields, or from an older host, has neither.
   */
  lastMessagePreview?: string | null;
  lastSeq?: number;
  /** The seq of the latest agent message; the unread dot reads this, not `lastSeq`. */
  lastMessageSeq?: number;
  /** The chat's goals, mirrored from the host's `chat.state`. `null` when none is set. */
  goalSet: GoalSetView | null;
  /**
   * The chat's reminder (patch/todo.md — Reminders), mirrored from the host's
   * `chat.state`. `null` when unset. Lets REST surfaces show the reminder at the
   * top of the chat on cold-start without waiting for a live WS.
   */
  reminder: string | null;
  /**
   * The chat's auto-generated one-line status summary and its kind, mirrored
   * from the host's `chat.state`. `null` until one is generated. The Manager
   * watch loop reports it as the human-readable half of a watch event, and the
   * Manager view's Threads strip renders it per row (`01-server.md`
   * § Responsibilities, `14-design-web.md` § Manager view).
   */
  statusSummary: string | null;
  statusKind: StatusKind | null;
  /**
   * Whether `statusKind` is declared (a real `patch_ask_human`/`patch_report`
   * call) rather than a generated guess — see `wire/events.ts` § statusDeclared.
   */
  statusDeclared: boolean | null;
  /** What the declared question or report asks of the user, one line each. */
  statusItems: string[];
  /**
   * The chat's pending self-wake (spec/02 § Self-wake), mirrored from the
   * host's `chat.state`. `null` when nothing is armed. Lets a surface render
   * the wake bar on cold-start instead of waiting for the next live `chat.state`.
   */
  pendingWake: PendingWake | null;
  /**
   * The chat's task list (spec/02 § Task list), mirrored from the host's
   * `chat.state`. Empty until the agent writes one. Lets a surface render the
   * task bar on cold-start instead of waiting for the next live `chat.state`.
   */
  todos: TodoItem[];
  /** The chat's open decision cards (spec/09 § `patch_decide`), mirrored from the host's `chat.state`. */
  decisions: DecisionView[];
  /** The folder is not trusted (spec/04 § Folder trust). Absent from a row no host has said it of. */
  folderUntrusted?: boolean;
  /** Untrusting the folder would take effect. */
  folderCanUntrust?: boolean;
  /** The tools switched off for the chat. Absent from a row no host has said it of. */
  disabledTools?: string[];
  /**
   * The host this chat is pinned to, from `chat.spawned`, and changed only by
   * moving the chat (`rehome`). The mirror records it because routing a surface event to a chat's
   * host needs to know which one owns it, and REST callers list chats
   * grouped by host.
   */
  hostId: string;
  /**
   * The EFFECTIVE permission mode the chat's next turn will use, as the host
   * resolved it. Mirrored, never re-derived: the server does not know the
   * host's default and would have to guess (spec/02 § Permission mode).
   */
  permissionMode: PermissionMode;
  folder: string;
  status: 'active' | 'archived' | 'errored' | 'deleted';
  pinned: boolean;
  /**
   * ms epoch when the chat was last pinned. Drives sidebar ordering: pinned
   * chats sort by `pinnedAt` desc (most-recent-pinned at top per spec/04).
   */
  pinnedAt: number | null;
  /**
   * A special thread turned off (spec/06 § Disabled), mirrored from the
   * host's `chat.state`. Only meaningful for Manager —
   * `false` for every ordinary chat.
   */
  disabled: boolean;
  /**
   * ms epoch the chat is snoozed until (spec/04 § Snooze), or `null` when it is
   * not snoozed. Snoozed ⇔ `snoozedUntil > now`, so a lapsed snooze needs no
   * event to bring the chat back into the active list.
   */
  snoozedUntil: number | null;
  /** What each snooze was and what happened in it (spec/04 § Snooze), oldest first. */
  snoozeRecords: SnoozeRecord[];
  /** ms epoch the current run began, or `null` when not running. */
  runningSince: number | null;
  /**
   * Running out of the active list (spec/04 § Hidden), mirrored from the
   * host's `chat.state`. Drawn only in the sidebar's Hidden section.
   */
  hidden: boolean;
  lastUpdated: number;
  /** When the chat last really did something, from the host's `chat.state`; `lastUpdated` also moves on hide and snooze. */
  lastActivityAt: number;
  /**
   * ms epoch of the user's own last activity on this chat, mirrored from the
   * host's `chat.state` (spec/14 § Sidebar ordering). Drives sidebar
   * ordering instead of `lastUpdated` — an agent reply, a status change, a
   * job tick or a finished turn never moves it.
   */
  lastUserActivity: number;
  /** ms epoch the chat was created, when the host reports it (sidebar Created sort). */
  createdAt?: number;
  /**
   * The job whose `spawn` action created this chat (spec/08 § Action), or
   * `null` for a chat a user/surface spawned. Told to the server's chat state
   * when the spawn was sent, never read from the wire event itself,
   * since an old host has no notion of jobs and never sends one. What the
   * automation filter matches (spec/04 § Chat query).
   */
  jobId: string | null;
  /**
   * spec/04 § Provider switches, § Moving to another host — the chat this one
   * continues, and the chat that continues it. Server-owned: recorded by
   * `linkContinuation` when a linked chat is spawned, never from a host frame,
   * so every merge carries them forward. Absent on a chat with no link.
   */
  continuedFrom?: string;
  continuedIn?: string;
  /** The chat that started this one, as its host's `chat.spawned` named it; absent where no chat did or none was recorded. */
  parentChatId?: string;
  /** The chat this is a `patch_agent` subagent of; absent for an ordinary chat and once spun off. Rows with it are in no list. */
  subagentOf?: string;
  /** The `localId` the spawning surface named; a repeat spawn naming it is answered with this chat. Server-owned. */
  spawnLocalId?: string;
  /** The server took this chat's spawn for a host that was away and the host has not yet answered it. Server-owned; gone once the host has the chat. */
  spawnHeld?: true;
  /**
   * ms epoch the server saw the chat become archived / deleted (spec/04 § Chat
   * model). Stamped on a change it observed in a chat it already held and
   * cleared when the chat leaves that status; absent for a chat that was
   * already there when the server first saw it, which is not guessed.
   */
  archivedAt?: number;
  deletedAt?: number;
  /** User and assistant messages in the server's record of the chat; absent where it holds none. */
  messageCount?: number;
  /**
   * The model this chat is running on: what it resolved to at spawn (spec/04 §
   * Spawn), kept in step with any later change by the `model` the host
   * carries on `chat.state` (spec/04 § Model). `null` when the spawning host
   * had no model catalogue support configured (an older host, or a minimal
   * test one) — it spawned the chat without one to report.
   */
  model: string | null;
  /**
   * The Claude thinking-effort override this chat is running at (spec/04 §
   * Effort), mirrored from `chat.state`. `null` means either no override is
   * set or the chat is on the Codex backend — same as the host's own
   * `ChatStateEvent.effort`, since a cold-start surface cannot tell the two
   * apart from this alone and doesn't need to: either way there is no
   * override to show.
   */
  effort: EffortLevel | null;
  /**
   * How many of this chat's backgrounded commands and sub-agents are still
   * running, as the host reported on `chat.state` (spec/02 § Background task
   * completions). Mirrored so a surface that cold-starts over REST knows a chat
   * is still working before the next live state frame — that frame only comes
   * when something changes, so without this a reload would show the finished
   * tick on a chat with work in flight for as long as the work took.
   *
   * `null` means UNKNOWN, and is not `0`: a host that predates the field
   * never reports one, and a surface must draw no background state at all
   * rather than claim nothing is running (spec/12 — NO FALLBACK).
   */
  backgroundTasks: number | null;
  /** The running sub-agent share of `backgroundTasks`; `null` is unknown. */
  runningAgents: number | null;
  /**
   * How full the chat's context window is, as the host last reported on
   * `chat.state` (spec/14 § Composer — context ring). Mirrored for the same
   * cold-start reason as `backgroundTasks`. `null` means nothing measured.
   */
  context: ChatContextUsage | null;
  /**
   * The screen session this chat has on its host's computer, as the host last reported it; `null` when
   * it has none. Absent until the host reports. A surface hides it while the host is offline.
   */
  screen?: ScreenSessionView | null;
  /** A special thread's current provider session, as its host last reported (spec/06 § Session rotation). */
  session?: ChatStateEvent['session'];
  /** Latest host-reported branch graph, retained for server-copy takeover. */
  branches: ChatBranch[];
  activeBranchId: string;
  /**
   * The chat's status as this server derives it (spec/12 § Chat status).
   * Optional only so a registry file written before it existed still loads.
   */
  chatStatus?: ChatStatusInfo;
  /** Where this row last changed in the account feed (spec/03 § Account feed). */
  feedPos?: number;
}

/** A chat as the REST roster routes send it: the stored summary, with the account's read mark. */
export type ChatSummaryRow = ChatSummary & { readSeq?: number };
