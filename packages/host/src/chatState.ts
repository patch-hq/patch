// Per-chat in-memory state, owned by the host.
//
// Spec: spec/04-chats-and-folders.md ## chat_state.
//
// Hydrated on startup from ~/.patch/chats/*/meta.json. NOT persisted —
// rebuilt by tailing history if needed. nextSeq lives here in memory but
// is mirrored to meta.json after every emit (see chatRunner).

import type {
  SnoozeRecord,
  ChatActivity,
  ChatContextUsage,
  ChatErrorCode,
  ChatStatus,
  EffortLevel,
  HarnessId,
  ReminderEvery,
  StatusKind,
  TodoItem,
  TurnOrigin,
} from '@patch/wire';
import { harnessOfModel } from './harnesses.js';
import type { ChatMeta } from './meta.js';
import { ChatNotFoundError } from './chat/errors.js';
import type { TodoRef } from './todos.js';

export const DEFAULT_LAST_MESSAGES = 20;

/** Agent SDK `query()` permission modes (mirrors the SDK's `PermissionMode`). */
export type SdkPermissionMode = 'auto' | 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';

export interface ChatMessageSnapshot {
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** seq stamped when the host emitted this message. */
  seq: number;
  /** ms epoch. */
  ts: number;
}

export interface ChatLastError {
  code: ChatErrorCode;
  message: string;
  at: number;
  /**
   * The turn was blocked on credit — from structured data, never from the
   * wording. Persisted so the credit-return sweeps and the boot re-arm do not
   * have to read the message to know what this failure was.
   */
  outOfCredit?: true;
}

/**
 * One `agent_response` hook's deferred note, riding onto the chat's next
 * turn (spec/20-hooks.md § On the agent's response) — an `advise` outcome,
 * or a hook that failed/timed out (`failed: true`, `analysis` then carries
 * the error instead).
 */
export interface HookAdviceNote {
  hookId: string;
  hookName: string;
  analysis: string;
  suggestion?: string;
  failed?: boolean;
}

/** {@link ChatState.goalProgress} (spec/04 § Goals). */
export interface GoalProgress {
  /** ms epoch the current goal was set. */
  startedAt: number;
  /** How many settled turns the evaluator has judged this goal against. */
  turnsEvaluated: number;
  /** Running total of input tokens the evaluator + resubmitted turns have spent. */
  tokensSpent: number;
  /** The evaluator's most recent verdict, or `null` before the first one lands. */
  lastVerdict: 'not_met' | null;
  /** The evaluator's most recent reason, or `null` before the first one lands. */
  lastReason: string | null;
  /** The user stopped the chat's turn: the goal is on hold until the next turn starts. */
  pausedByStop?: boolean;
  /** The judge said the agent is blocked on the user: held until the user's next turn starts. */
  waitingOnUser?: boolean;
  /** The judge said the agent is waiting on an outside party: stays snoozed, not reported as waiting on the user. */
  waitingOnOthers?: boolean;
  /** The evaluator's latest on-track read (spec/04 § Goals — check-in). */
  lastCheckIn?: { at: number; status: 'on_track' | 'off_track'; reason: string } | null;
}

/** {@link ChatState.lastGoal} (spec/04 § Goals). */
export interface FinishedGoal {
  condition: string;
  startedAt: number;
  endedAt: number;
  turns: number;
  tokens: number;
  outcome: 'met' | 'impossible';
  reason: string;
}

export interface ChatState {
  chatId: string;
  name: string | null;
  /**
   * One-line snippet of the first user message (G2-d4). Captured once and
   * mirrored to meta.json so the sidebar can label unnamed/archived rows.
   */
  preview: string | null;
  /**
   * The chat's goal (patch/todo.md — `/goal`). Shown at the top of the chat.
   * `null` when no goal is set. Mirrored to meta.json so it survives a restart.
   */
  goal: string | null;
  /** Goals that start in order once `goal` is met (spec/04 § Goals — sequence). */
  goalQueue: string[];
  /** Restate the active goal on this cadence (spec/04 § Goals — reminders); `null` = never. */
  goalReminderEvery: ReminderEvery | null;
  /** Ask the evaluator whether the goal is on track on this cadence; `null` = never. */
  goalCheckInEvery: ReminderEvery | null;
  /** Agent turns since the goal was last restated (in-memory). */
  goalReminderTurnsSince: number;
  /** When the goal was last restated or set, ms (in-memory). */
  goalReminderLastAt: number;
  /** Judged turns since the last check-in (in-memory). */
  goalCheckInTurnsSince: number;
  /** When the last check-in ran or the goal was set, ms (in-memory). */
  goalCheckInLastAt: number;
  /**
   * Live progress on the chat's ACTIVE goal (spec/04 § Goals) — `null` exactly
   * when `goal` is `null`. In-memory, rebuilt from `goal`/`lastGoal` on
   * rehydrate rather than mirrored itself: `turnsEvaluated`/`tokensSpent` are
   * cheap running counters that are fine to lose across a restart (the goal
   * keeps running, just starts counting from zero again), unlike the goal
   * text itself.
   */
  goalProgress: GoalProgress | null;
  /**
   * The most recently FINISHED goal (met or impossible), kept after `goal`
   * clears so the chat header can still show what it was working toward, for
   * how long, and how it ended (spec/04 § Goals — "A finished goal stays
   * viewable from the chat header"). Replaced by the next goal to finish;
   * `null` until the first one does. Mirrored to meta.json.
   */
  lastGoal: FinishedGoal | null;
  /**
   * Consecutive `refused` verdicts on the active goal (spec/04 § Goals —
   * deadlock guard). Reset to 0 by any other verdict, or when a new goal is set.
   */
  goalRefusalStreak: number;
  /**
   * The chat's reminder (patch/todo.md — Reminders). A configurable reminder to
   * do / not do something, shown at the top of the chat as a banner. `null` when
   * no reminder is set. Mirrored to meta.json so it survives a restart.
   */
  reminder: string | null;
  /** Re-injection cadence for `reminder` (spec/04 § Reminders); `null` = banner only. */
  reminderEvery: ReminderEvery | null;
  /** Agent turns since the reminder was last injected (in-memory, reset on set/restart). */
  reminderTurnsSince: number;
  /** When the reminder was last injected or set (ms; in-memory, reset on set/restart). */
  reminderLastAt: number;
  /**
   * Auto-generated one-line "current status" summary (patch/todo.md § Features
   * to add — "Current status"), regenerated after each turn settles and CLEARED
   * the moment a new user message is accepted (it describes the settled turn, so
   * a new message makes it stale). `null` until the first summary lands and
   * again from each send until that turn's summary lands. In-memory only — it
   * reflects the LATEST turn
   * and is cheaply regenerated, so it isn't persisted across a host restart.
   */
  statusSummary: string | null;
  /**
   * Whether the thread is paused on a user `question` or simply `complete`. Pairs
   * with `statusSummary`; `null` until the first summary lands.
   */
  statusKind: StatusKind | null;
  /**
   * The CLOSING TEXT of the turn that just settled — the last thing the agent
   * itself said, trimmed and cut to notification length (spec/09 § What the
   * message says). `null` when no turn has settled yet, while a turn is running,
   * or when the turn that settled ended on a tool call with nothing said.
   *
   * Carried on `chat.state` so the server's chat-completion doorbell has real
   * agent-authored text on the very frame it fires on. `statusSummary` cannot do
   * that job: it is generated by a separate model call that lands on a LATER
   * frame, so the doorbell almost never saw one and named the chat after its
   * FIRST message instead.
   *
   * In-memory only, and deliberately NOT mirrored to meta.json: like
   * `statusSummary`/`statusKind` it describes one settled turn rather than
   * anything durable about the chat, and a rehydrated chat that has run no turn
   * this process has no turn to quote.
   */
  turnSummary: string | null;
  /**
   * The status the agent DECLARED for itself, mirrored from `meta.json` so it
   * survives a restart (see `meta.ts` § declaredStatus). While this is set it
   * wins over anything the per-turn summariser produces: the agent saying "I am
   * blocked on you" is a fact, and a model's reading of the transcript is not
   * allowed to overwrite it on the next tick.
   */
  declaredStatus: { kind: 'question' | 'report'; text: string; at: number } | null;
  /**
   * The chat's todo list (patch/todo.md § Features to add — "todo list"),
   * mirrored from the agent's native TodoWrite tool calls. Drives the "keep the
   * agent focused" auto-advance. In-memory only — it reflects the latest turn's
   * TodoWrite state and is not persisted across a host restart. Empty until
   * the agent first writes a todo list.
   */
  todos: TodoItem[];
  /**
   * The text of the todo the host last auto-fired into this chat (or `null`).
   * Guards against re-firing a head item the agent left pending — see
   * `selectNextTodo`. In-memory only.
   */
  lastFiredTodo: TodoRef | null;
  /**
   * Set when a surface rewrote the task list (spec/02 § Task list). The agent's
   * own TodoWrite state lives inside its session, so the host can only tell
   * it: the next turn is prefixed with a note naming the edited
   * list, and this clears. In-memory only.
   */
  todosEditedBySurface: boolean;
  /**
   * Set when the chat was hidden or shown (spec/04 § Hidden) and the agent has
   * not been told yet: the next turn is prefixed with a note
   * saying which, and this clears. Hiding then showing before that turn cancels
   * out. In-memory only.
   */
  hiddenNotice: 'hidden' | 'shown' | null;
  /** Skills this chat has been sent by name (`/name`); a repeat resends the skill's current content. In-memory only. */
  skillsRun: Set<string>;
  /**
   * Set when the chat's goal was set, replaced or cleared (spec/04 § Goals)
   * and the agent has not been told yet: the next turn is prefixed with a
   * note carrying the latest state (`goal: null` = cleared),
   * and this clears. A later change supersedes an unannounced earlier one.
   * In-memory only.
   */
  goalNotice: { goal: string | null } | null;
  /**
   * An `agent_response` hook's `advise` outcome, waiting to ride with this
   * chat's NEXT turn — whichever origin that turn turns out to have
   * (spec/20-hooks.md § On the agent's response: "passed to the agent with
   * its next turn, without forcing a redo"). Consumed and cleared the moment
   * that next turn is accepted. In-memory only — a turn that was going to
   * carry it either already has, or the host restarted and there is
   * nothing left to attach it to.
   */
  pendingHookAdvice: HookAdviceNote[];
  /**
   * How many times in a row an `agent_response` hook's `block` has forced a
   * resubmit on this chat, with no genuine (non-hook) turn in between
   * (spec/20-hooks.md § On the agent's response — loop guard). Reset to 0 the
   * moment any turn that is NOT itself a hook resubmit is accepted. At
   * `HOOK_BLOCK_LOOP_LIMIT` the host stops resubmitting and surfaces the
   * chat instead (`maybeCheckAgentResponseHooks`). In-memory only.
   */
  consecutiveHookBlocks: number;
  /**
   * The `checkId` of the `hook.agent_response_check_request` this chat is
   * currently waiting on, or `null` when none is outstanding. Guards against
   * an outcome for a STALE check (a slow server round-trip landing after a
   * newer turn has already started) being acted on — only an outcome whose
   * `checkId` matches is applied. In-memory only.
   */
  pendingAgentResponseCheckId: string | null;
  /**
   * The turn that just settled was itself a `consecutiveHookBlocks` resubmit
   * the host fired, not a genuine new turn — read-and-cleared at the START
   * of the NEXT `maybeCheckAgentResponseHooks` call to decide whether this
   * settle resets the loop-guard counter (spec/20-hooks.md § On the agent's
   * response — reset "the moment any turn that is NOT itself a hook resubmit
   * is accepted"). In-memory only.
   */
  turnWasHookResubmit: boolean;
  folder: string;
  activity: ChatActivity;
  /**
   * Who started the turn the chat is on — or, once it settles, the turn it just
   * ran (spec/09 § Whose turn it was). Set as each turn goes `running` and left
   * standing through `idle`, because the state that matters is read on the
   * running → idle edge: the server needs to know whose turn just ENDED.
   *
   * In-memory only, like `activity` itself. A restart re-derives it from the
   * pending turns it re-sends.
   */
  turnOrigin: TurnOrigin;
  lastMessages: ChatMessageSnapshot[];
  lastUpdated: number;
  sessionId: string | undefined;
  /**
   * SDK `query()` model override (CLI pass-through flag `--model`, spec/13 ##
   * Flag pass-through). Chosen at spawn and changeable at any point after it
   * (spec/04 § Model); read afresh as each turn starts, which is what makes a
   * change take effect on the next turn without disturbing a running one.
   *
   * Persisted to the chat's meta and rehydrated below. A choice the user made
   * about THIS chat has to outlive the host, or a restart would silently move
   * the chat back onto the host's last-used model.
   */
  model: string | undefined;
  /**
   * Claude's thinking-effort override (spec/04 § Effort), Claude backend only.
   * Chosen any time after spawn and changeable like `model`; read afresh as
   * each turn starts. Persisted to the chat's meta and rehydrated below for
   * the same reason `model` is — a restart must not silently drop a choice
   * made about this chat. `undefined` means no override — runs at the
   * model's own default — whether because none was ever set or because
   * `chat.effort_request` cleared it with `effort: null`.
   */
  effort: EffortLevel | undefined;
  /**
   * This chat's permission-mode override, outranking the host default (spec/02
   * § Permission mode). Persisted to the chat's meta and rehydrated below,
   * because the spec requires an override to outlive the host that received
   * it.
   */
  permissionMode: SdkPermissionMode | undefined;
  /**
   * The stored account this chat's turns start on, when it named one at spawn
   * (spec/10 § Backend credentials — preferred account). Persisted to meta and
   * rehydrated below; absent leaves the host's strategy to decide.
   */
  preferredAccountId?: string;
  /** Account that owns the current Claude provider-session cache. */
  sessionAccountId?: string;
  /**
   * Tools the user has switched OFF for this chat in the surface's Tools panel
   * (patch/todo.md — "allow the user to turn them on and off"). Carried on every
   * `chat.input` (the setting is live, not spawn-only) and reused for the turn's
   * SDK `disallowedTools`. In-memory only; `undefined`/empty ⇒ every tool on.
   */
  disabledTools: string[] | undefined;
  nextSeq: number;
  pinned: boolean;
  pinnedAt: number | null;
  /**
   * A special thread turned off (spec/06 § Disabled) — distinct from
   * `disabledTools` above, which is an unrelated per-chat tool allowlist.
   * Only meaningful for the three special threads.
   */
  disabled: boolean;
  status: ChatStatus;
  archivedAt: number | null;
  /**
   * ms epoch the chat is snoozed until (spec/04 § Snooze), or `null` when it is
   * not snoozed. Mirrored to meta.json so a snooze survives a restart. Snooze is
   * orthogonal to `status` — a snoozed chat is still `active` and still runs.
   */
  snoozedUntil: number | null;
  /** What each snooze was and what happened in it (spec/04 § Snooze), oldest first. */
  snoozeRecords: SnoozeRecord[];
  /**
   * Running out of the active list (spec/04 § Hidden). Mirrored to meta.json.
   * Orthogonal to `status` like `snoozedUntil`; it survives archiving so a
   * host message starting the chat again puts it back where it was.
   */
  hidden: boolean;
  /** The chat whose `patch_spawn` created this one, mirrored from `meta.spawnedByChatId`. */
  spawnedByChatId?: string;
  createdAt: number;
  /**
   * ms epoch of the user's own last activity on this chat (spec/14 § Sidebar
   * ordering): when they last sent a message (`fromUser: true` — a surface
   * composer, voice note, fork or side message), or `createdAt` if they never
   * have. Mirrored to meta.json. Unlike `lastUpdated`, an agent reply, a
   * status change, a job tick or a finished turn never touches this — that is
   * the whole point: it is what sidebar ordering sorts by instead, so none of
   * those move a chat's row.
   */
  lastUserActivity: number;
  /** Set when activity===errored; cleared otherwise. Group 10 polish m6. */
  lastError: ChatLastError | null;
  /**
   * How full the context window is (spec/14 § Composer — context ring), from
   * the latest request's usage and the window its turn's result named.
   * Mirrored to meta.json so a restart does not blank the ring on every chat.
   * Absent or `null` until measured.
   */
  context?: ChatContextUsage | null;
  /**
   * Set when this chat is a `patch_delegate` subagent, mirrored from
   * `meta.subagent` (see meta.ts). `undefined` for an ordinary chat.
   */
  subagent?: ChatSubagentInfo;
  /** seq of the assistant message last delivered to the parent as this subagent's report. */
  deliveredReportSeq?: number;
}

/** A subagent's durable record, persisted on its own `meta.subagent`. */
export interface ChatSubagentInfo {
  parentChatId: string;
  label: string;
  outcome?: 'done' | 'failed' | 'stopped';
  finishedAt?: number;
  /** Epoch ms the current run began (set on a follow-up wake); absent means creation. */
  runStartedAt?: number;
  /** The current run is a follow-up wake of a settled subagent. */
  followUp?: boolean;
  /** Tools the parent withheld from this subagent. */
  disallowedTools?: string[];
  /** The parent's tool-use id for the patch_agent call that created this subagent. */
  callId?: string;
  /** The user paused it: idle and alive, not settled, until a turn runs again. */
  userPaused?: boolean;
}

/** The most recent assistant message in the chat's rolling window, if any. */
export function lastAssistantMessage(state: ChatState): ChatMessageSnapshot | undefined {
  for (let i = state.lastMessages.length - 1; i >= 0; i--) {
    const msg = state.lastMessages[i];
    if (msg?.role === 'assistant') return msg;
  }
  return undefined;
}

export function chatStateFromMeta(meta: ChatMeta, now: number = Date.now()): ChatState {
  return {
    chatId: meta.chatId,
    name: meta.name,
    preview: meta.preview ?? null,
    goal: meta.goal ?? null,
    goalQueue: meta.goalQueue ?? [],
    goalReminderEvery: meta.goalReminderEvery ?? null,
    goalCheckInEvery: meta.goalCheckInEvery ?? null,
    goalReminderTurnsSince: 0,
    goalReminderLastAt: meta.goalReminderLastAt ?? meta.updatedAt,
    goalCheckInTurnsSince: 0,
    goalCheckInLastAt: meta.goalCheckInLastAt ?? meta.updatedAt,
    // Progress counters are in-memory only (see field doc) — a rehydrated
    // active goal starts counting from zero again rather than guessing.
    goalProgress: meta.goal
      ? {
          startedAt: meta.updatedAt,
          turnsEvaluated: 0,
          tokensSpent: 0,
          lastVerdict: null,
          lastReason: null,
        }
      : null,
    lastGoal: meta.lastGoal ?? null,
    goalRefusalStreak: 0,
    reminder: meta.reminder ?? null,
    reminderEvery: meta.reminderEvery ?? null,
    reminderTurnsSince: 0,
    reminderLastAt: now,
    // Status summary is in-memory only (regenerated per turn), so a rehydrated
    // chat starts with none until its next turn settles.
    // A DECLARED status is persisted, so a rehydrated chat keeps it — that is
    // the point of it. The generated pair below is not.
    declaredStatus: meta.declaredStatus ?? null,
    statusSummary: meta.declaredStatus?.text ?? null,
    statusKind: meta.declaredStatus?.kind ?? null,
    // Not persisted either, and unlike the declared status there is nothing to
    // restore it from: the closing text belongs to a turn this process never
    // ran, so a rehydrated chat has none until its next turn settles.
    turnSummary: null,
    todos: meta.todos ?? [],
    lastFiredTodo: null,
    todosEditedBySurface: false,
    hiddenNotice: null,
    skillsRun: new Set(),
    goalNotice: null,
    pendingHookAdvice: [],
    consecutiveHookBlocks: 0,
    pendingAgentResponseCheckId: null,
    turnWasHookResubmit: false,
    folder: meta.folder,
    activity: 'idle',
    // A chat that has never run a turn this process has no turn to attribute.
    // `user` is the value that leaves a hydrated chat behaving as it did before
    // origins existed; the first real turn overwrites it either way.
    turnOrigin: 'user',
    lastMessages: [],
    lastUpdated: meta.updatedAt,
    sessionId: meta.sessionId,
    sessionAccountId: meta.sessionAccountId,
    model: meta.model ?? undefined,
    effort: meta.effort ?? undefined,
    permissionMode: meta.permissionMode ?? undefined,
    ...(meta.preferredAccountId !== undefined
      ? { preferredAccountId: meta.preferredAccountId }
      : {}),
    disabledTools: undefined,
    nextSeq: meta.nextSeq,
    pinned: meta.pinned ?? false,
    pinnedAt: meta.pinnedAt ?? null,
    disabled: meta.disabled ?? false,
    status: meta.status ?? 'active',
    archivedAt: meta.archivedAt ?? null,
    snoozedUntil: meta.snoozedUntil ?? null,
    snoozeRecords: meta.snoozeRecords ?? [],
    hidden: meta.hidden ?? false,
    createdAt: meta.createdAt,
    lastUserActivity: meta.lastUserActivity ?? meta.createdAt,
    // Rehydrate the persisted error detail so an errored chat that survived a
    // host restart still explains itself (status:errored + lastError:null was
    // the d6 defect). Only meaningful when the chat is still errored.
    lastError:
      meta.status === 'errored' ? ((meta.lastError as ChatLastError | null) ?? null) : null,
    context: meta.context ?? null,
    subagent: meta.subagent,
    ...(meta.spawnedByChatId !== undefined ? { spawnedByChatId: meta.spawnedByChatId } : {}),
  };
}

export class ChatStateMap {
  private readonly states = new Map<string, ChatState>();
  private readonly maxLastMessages: number;

  constructor(opts: { maxLastMessages?: number } = {}) {
    this.maxLastMessages = opts.maxLastMessages ?? DEFAULT_LAST_MESSAGES;
  }

  /**
   * Opens a chat the map does not hold yet (spec/02 § Chat loading). Absent in
   * a bare map, where only what was `set` exists.
   */
  private loader: ((chatId: string) => ChatState | undefined) | undefined;
  private idSource: (() => string[]) | undefined;

  setLoader(load: (chatId: string) => ChatState | undefined, ids: () => string[]): void {
    this.loader = load;
    this.idSource = ids;
  }

  /** A chat, opening it from disk first if it is not loaded. */
  get(chatId: string): ChatState | undefined {
    const loaded = this.states.get(chatId);
    if (loaded || !this.loader) return loaded;
    return this.loader(chatId);
  }

  /** A chat, or ChatNotFoundError when there is none. */
  require(chatId: string): ChatState {
    const state = this.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    return state;
  }

  /** The provider the chat's model belongs to. */
  harnessOf(chatId: string): HarnessId {
    return harnessOfModel(this.get(chatId)?.model);
  }

  /** Only what is in memory: the chats this host is holding. */
  loaded(chatId: string): ChatState | undefined {
    return this.states.get(chatId);
  }

  /**
   * Resolve a full chatId or a unique prefix of one (spec/17-cli.md: "`<id>`
   * accepts the full ULID or a unique prefix"). An exact id always wins even
   * if it also happens to prefix another chat's id. A prefix matching more
   * than one chat is refused rather than picking one — same shape as
   * `resolveHost`'s hostId-prefix matching in the CLI's `hosts` command.
   */
  resolve(idOrPrefix: string): ChatState | undefined {
    const exact = this.get(idOrPrefix);
    if (exact) return exact;
    // Every chat on disk counts toward a prefix, loaded or not: a prefix that
    // is unique among the loaded ones may still be ambiguous on disk.
    const ids = this.idSource ? this.idSource() : [...this.states.keys()];
    let match: string | undefined;
    for (const id of ids) {
      if (id.startsWith(idOrPrefix)) {
        if (match) return undefined;
        match = id;
      }
    }
    return match === undefined ? undefined : this.get(match);
  }

  /**
   * The seq position and last-updated time meta.json is known to hold for each
   * chat: what it was loaded with, or what was last mirrored. A chat whose
   * state still matches needs nothing written at shutdown (see `needsMirror`).
   */
  private readonly mirrored = new Map<string, { nextSeq: number; lastUpdated: number }>();

  set(state: ChatState): void {
    this.states.set(state.chatId, state);
    this.reindex(state.chatId);
    this.noteMirrored(state.chatId);
  }

  /** Loaded subagent → its parent, and the reverse: a parent's children are a lookup, not a scan of every chat. */
  private readonly parentOfChild = new Map<string, string>();
  private readonly childrenOfParent = new Map<string, Set<string>>();
  /** Loaded subagents that have not finished. */
  private readonly unsettled = new Set<string>();

  /** Bring the parent→children index in step with the chat's `subagent` (call after changing it). */
  reindex(chatId: string): void {
    const sub = this.states.get(chatId)?.subagent;
    if (sub !== undefined && sub.outcome === undefined) this.unsettled.add(chatId);
    else this.unsettled.delete(chatId);
    const was = this.parentOfChild.get(chatId);
    const now = sub?.parentChatId;
    if (was === now) return;
    if (was !== undefined) {
      const kids = this.childrenOfParent.get(was);
      kids?.delete(chatId);
      if (kids?.size === 0) this.childrenOfParent.delete(was);
      this.parentOfChild.delete(chatId);
    }
    if (now === undefined) return;
    this.parentOfChild.set(chatId, now);
    const kids = this.childrenOfParent.get(now) ?? new Set<string>();
    kids.add(chatId);
    this.childrenOfParent.set(now, kids);
  }

  /** The loaded subagents of `parentChatId`. */
  childrenOf(parentChatId: string): ChatState[] {
    const out: ChatState[] = [];
    for (const id of this.childrenOfParent.get(parentChatId) ?? []) {
      const s = this.states.get(id);
      if (s) out.push(s);
    }
    return out;
  }

  /** Every loaded subagent that has not finished. */
  unsettledChildren(): ChatState[] {
    return [...this.unsettled].flatMap((id) => this.states.get(id) ?? []);
  }

  /** The parents of those: the chats whose running list has an agent in it. */
  parentsOfUnsettled(): string[] {
    return [...new Set(this.unsettledChildren().map((s) => s.subagent!.parentChatId))];
  }

  /** Record that meta.json now holds this chat's current seq position and time. */
  noteMirrored(chatId: string): void {
    const s = this.states.get(chatId);
    if (s) this.mirrored.set(chatId, { nextSeq: s.nextSeq, lastUpdated: s.lastUpdated });
  }

  /**
   * Whether this chat's seq position or last-updated time has moved since
   * meta.json last held it. A host carries thousands of loaded chats and
   * almost none move in a given run, so shutdown writes only the ones that did.
   */
  needsMirror(chatId: string): boolean {
    const s = this.states.get(chatId);
    if (!s) return false;
    const m = this.mirrored.get(chatId);
    return m === undefined || m.nextSeq !== s.nextSeq || m.lastUpdated !== s.lastUpdated;
  }

  has(chatId: string): boolean {
    return this.get(chatId) !== undefined;
  }

  list(): ChatState[] {
    return Array.from(this.states.values());
  }

  delete(chatId: string): boolean {
    this.mirrored.delete(chatId);
    const had = this.states.delete(chatId);
    this.reindex(chatId);
    return had;
  }

  size(): number {
    return this.states.size;
  }

  hydrate(metas: Iterable<ChatMeta>): void {
    for (const m of metas) this.set(chatStateFromMeta(m));
  }

  /** Append a message to lastMessages, trimming to maxLastMessages. */
  pushMessage(chatId: string, msg: ChatMessageSnapshot): void {
    const s = this.get(chatId);
    if (!s) throw new Error(`pushMessage: unknown chatId ${chatId}`);
    s.lastMessages.push(msg);
    if (s.lastMessages.length > this.maxLastMessages) {
      s.lastMessages.splice(0, s.lastMessages.length - this.maxLastMessages);
    }
    s.lastUpdated = msg.ts;
  }

  setActivity(chatId: string, activity: ChatActivity): void {
    const s = this.get(chatId);
    if (!s) throw new Error(`setActivity: unknown chatId ${chatId}`);
    s.activity = activity;
    s.lastUpdated = Date.now();
    // Clear lastError when leaving the errored state.
    if (activity !== 'errored') s.lastError = null;
  }

  setLastError(chatId: string, err: ChatLastError | null): void {
    const s = this.get(chatId);
    if (!s) throw new Error(`setLastError: unknown chatId ${chatId}`);
    s.lastError = err;
  }
}
