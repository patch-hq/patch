// Per-chat meta.json: persisted to ~/.patch/chats/<chatId>/meta.json.
//
// Atomic write via temp + fsync + rename so a host crash never corrupts the
// file or rewinds nextSeq, and the bytes are durably on disk before the rename
// makes them visible (spec/02-host.md "Sequence durability" / atomic write).
// Mirrors the server's registry.ts fsync discipline. Read-modify-write callers
// go through `update` to keep updates serialised per chatId.

import { mkdirSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeFileAtomicSync } from './atomicWrite.js';
import { z } from 'zod';
import { StoredGoalSet, migrateGoalMeta } from './chat/goalSet.js';
import { StoredDecision } from './chat/decisions.js';
import {
  ChatActivity,
  ChatContextUsage,
  EffortLevel,
  HarnessId,
  PermissionMode,
  rootBranch,
  GoalTriggerKind,
  ReminderEvery,
  SnoozeRecord,
  TodoItem,
  TurnLimit,
  TurnOrigin,
} from '@patch/wire';

/** A turn the host owes a chat: running, parked or accepted and not yet started. */
const OwedTurn = z
  .object({
    message: z.string(),
    /** The surface's id for the turn; absent for daemon-originated turns. */
    localId: z.string().min(1).optional(),
    /**
     * Present when the turn opens a new track (spec/04 § Branching).
     * Carried so a resumed fork turn still lands in its own session
     * rather than being replayed into the parent's.
     */
    fork: z.object({ throughNativeId: z.string().nullable() }).strict().optional(),
    /**
     * Who started the turn (spec/09 § Whose turn it was). Persisted so a
     * turn re-sent after a restart is still attributed to whoever
     * started it — a self-wake killed mid-tick must not come back as a
     * user turn and ring the doorbell for a loop nobody asked about.
     * Absent means `user`, matching the wire field.
     */
    origin: TurnOrigin.optional(),
    /**
     * The seq of the ORIGINAL user message for this turn, once the turn
     * has been persisted as a bubble at least once (spec/12 § A turn is
     * owed until it settles). Carried so a re-send emits its
     * `chat.message` with `retryOfSeq` set and every surface folds it
     * into the bubble already on screen rather than drawing a second
     * one. Absent on a turn that died BEFORE its `chat.message` landed
     * — there is no bubble to fold into, so the re-send is the first.
     */
    retryOfSeq: z.number().int().nonnegative().optional(),
    /**
     * This turn is a job's own fire into the chat (spec/08 § Action), not
     * something the user typed. Persisted so a turn re-sent after a
     * restart still carries the quiet transcript-furniture treatment
     * (spec/14 § Job trigger turn) instead of coming back as a plain user
     * bubble just because the host that remembered why died.
     */
    jobTrigger: z.literal(true).optional(),
    /** Like `jobTrigger`, for a turn the goal runner started: it comes back from a restart as the same row. */
    goalTrigger: z
      .object({ kind: GoalTriggerKind.optional(), reason: z.string() })
      .strict()
      .optional(),
    /**
     * Why this turn is still owed after its last attempt ended. Absent
     * means it was genuinely running/queued when the process died.
     * A credit wait is released only by the account-credit machinery,
     * never merely because the host restarted. A connection wait is
     * released when the provider can be reached again.
     */
    waitingFor: z.enum(['credit', 'connection']).optional(),
    /**
     * The provider's own records showed it took this turn's message before the turn
     * stopped (`TurnLoop.feed`). Kept with a wait so that when it ends, the turn is
     * carried on with Continue rather than its message sent a second time.
     */
    taken: z.literal(true).optional(),
    /**
     * For a credit wait, what releases it (spec/10 § When an account
     * hits a limit): the host by itself at a reset or on another
     * account, or only the user. Kept so a restart cannot turn a turn
     * that was waiting for the user into one that runs on its own.
     */
    limitNext: z.enum(['resume_at_reset', 'other_account', 'switch_provider', 'ask']).optional(),
    /**
     * For a credit wait, the limit the turn met: the account, the pool,
     * the stated reset and the provider's words. Kept so a restart can
     * re-arm the reset and report the same hold as before it.
     */
    limit: TurnLimit.optional(),
  })
  .strict();

export const ChatMeta = z
  .object({
    chatId: z.string().min(1),
    folder: z.string().min(1),
    name: z.string().nullable(),
    /**
     * One-line snippet of the first user message (G2-d4). Persisted so an
     * unnamed, never-reopened archived chat still has a distinguishing label
     * after a host restart. Captured once when the first user turn lands and
     * never overwritten. Optional for back-compat with meta files written
     * before this field existed.
     */
    preview: z.string().nullable().optional(),
    /**
     * The chat's goals (spec/04 § Goals): the ordered set, the judge's marks and the host's own
     * bookkeeping. `null`/absent when none is set.
     */
    goalSet: StoredGoalSet.nullable().optional(),
    /**
     * The chat's reminder (patch/todo.md — Reminders). Persisted so the reminder
     * survives a host restart and shows at the top of the chat on re-open.
     * `null`/absent when no reminder is set. Optional for back-compat with meta
     * files written before this field existed.
     */
    reminder: z.string().nullable().optional(),
    /** How often the reminder is re-injected into the agent (spec/04 § Reminders). */
    reminderEvery: ReminderEvery.nullable().optional(),
    /**
     * The chat's task list. Persisted so a host restart does not empty it —
     * otherwise a surface that adds one item to the (now empty) list sends back
     * a one-item list that replaces everything the user had. Optional for
     * back-compat with meta files written before this field existed.
     */
    todos: z.array(TodoItem).optional(),
    /** The chat's decision cards, open and recently settled (spec/09 § `patch_decide`). */
    decisions: z.array(StoredDecision).optional(),
    /**
     * This chat's permission-mode override (spec/02 § Permission mode).
     * Persisted so a restart does not silently return an overridden chat to its
     * host default. Absent means no override — the chat follows the host
     * default. Optional for back-compat with meta files written before this
     * field existed.
     */
    permissionMode: z
      .enum(['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan'])
      .optional(),
    /**
     * Every mid-conversation change of this chat's permission mode, oldest
     * first (spec/02 § Permission mode). The transcript Claude Code writes
     * knows nothing about these, so without a record here the marker line would
     * survive only as long as the host process that emitted it — and this
     * host restarts on every deploy. `seq` is the canonical seq the marker
     * was emitted under, so replay puts it back exactly where it happened.
     * Absent means the chat has never had its mode changed.
     */
    permissionModeMarks: z
      .array(
        z
          .object({
            seq: z.number().int().nonnegative(),
            mode: PermissionMode,
            at: z.number().int(),
            /**
             * Claude Code made this change itself (spec/02 § Permission
             * mode's plan-mode exception), not the mode control. Absent for
             * every ordinary change.
             */
            automatic: z.literal(true).optional(),
          })
          .strict(),
      )
      .optional(),
    /**
     * The model this chat runs on (spec/04 § Model) — the one chosen at spawn,
     * or whatever it was last changed to. Persisted for the same reason
     * `permissionMode` is: the model is a choice made about THIS chat, and a
     * restart that silently returned it to the host's last-used model would run
     * later turns on a model nobody picked. Absent means the chat has no model
     * of its own, and the backend's own default stands. Optional for back-compat
     * with meta files written before this field existed.
     */
    model: z.string().min(1).optional(),
    /**
     * The stored Claude account this chat's turns START on (spec/10 § Backend
     * credentials — preferred account), chosen at spawn and fixed for the
     * chat's life. A preference, not the retired `accountId` pin: a spent
     * preferred key is walked past like any other, and a failure is attributed
     * to the key the turn actually ran on. Absent — every chat before this, and
     * every chat that names none — means the host's strategy alone decides.
     */
    preferredAccountId: z.string().min(1).optional(),
    /**
     * Claude's thinking-effort override this chat runs at (spec/04 § Effort),
     * Claude backend only. Persisted for the same reason `model` is: a choice
     * made about THIS chat must survive a restart. Absent means no override —
     * the chat runs at the model's own default.
     */
    effort: EffortLevel.optional(),
    /**
     * The chat's last context-window reading (spec/14 § Composer — context
     * ring). Absent until the chat has run a Claude turn.
     */
    context: ChatContextUsage.optional(),
    /**
     * Last known Claude Code session id; absent until SDK emits its first
     * `result`. ALWAYS mirrors the ACTIVE branch's `sessionId` (spec/04 §
     * Branching) so resume/replay/title/status paths need to know nothing about
     * branches.
     */
    sessionId: z.string().min(1).optional(),
    /** Account that created `sessionId`; the session cache is account-scoped. */
    sessionAccountId: z.string().min(1).optional(),
    /**
     * The chat's track graph (spec/04 § Branching). A chat is a graph, not a
     * line: editing a user turn forks a new track from it. Oldest-first, root
     * (`parentBranchId: null`) at index 0. The store starts the graph with the
     * chat's main branch (`withRootBranch`) when a meta arrives without one.
     */
    branches: z
      .array(
        z
          .object({
            branchId: z.string().min(1),
            parentBranchId: z.string().min(1).nullable(),
            forkFromSeq: z.number().int().nonnegative().nullable(),
            label: z.string().min(1),
            createdAt: z.number().int(),
            /** Claude session backing this track; absent until its first turn lands. */
            sessionId: z.string().min(1).optional(),
            /**
             * True for a side thread (spec/04 § Side threads): `forkFromSeq`
             * names a message this track SHARES with its parent (the anchor
             * itself replays on both), unlike an edit fork, where the message at
             * `forkFromSeq` is being REPLACED and belongs to the parent only.
             * Absent/false means an edit fork. Read by the history log's
             * `readTrack` to know whether the parent's contribution to this
             * track's replay is inclusive or exclusive of `forkFromSeq` itself.
             */
            sideThread: z.literal(true).optional(),
            /**
             * A side branch's own name (spec/04 § Branching — "Side branches
             * get a name"), derived like a chat name from its first message
             * and renameable. `null`/absent until generated.
             */
            name: z.string().min(1).nullable().optional(),
            /**
             * True once this branch has posted its conclusion back into its
             * parent track (spec/04 § Send back). One-way.
             */
            sentBack: z.literal(true).optional(),
            /**
             * The last session this track had on EACH harness it has ever run
             * on, keyed by harness (spec/04 § History — riding the prompt
             * cache back: a return to a harness the track used before resumes
             * this session and appends only what happened since, instead of
             * rebuilding the whole track from scratch). `lastSeq` is the
             * highest seq that session already had context for at the moment
             * the track left it — `readTrack(..., fromSeq: lastSeq)` is
             * exactly the delta a later return must append.
             */
            harnessSessions: z
              .record(
                HarnessId,
                z.object({ sessionId: z.string().min(1), lastSeq: z.number().int() }).strict(),
              )
              .optional(),
          })
          .strict(),
      )
      .min(1),
    /**
     * spec/04 § Handoff budget — the provider-switch handoff in flight or last
     * run: its idempotency key and where it got to (planned → sent →
     * confirmed), so a retry or a host restart delivers the pending message
     * once.
     */
    handoff: z
      .object({
        key: z.string().min(1),
        state: z.enum(['planned', 'sent', 'confirmed']),
        targetModel: z.string().min(1).nullable(),
        /** The pending message, so Retry survives a host restart. */
        prompt: z.string(),
        estimatedTokens: z.number().int().nonnegative(),
        availableTokens: z.number().int().nonnegative(),
        instructionHash: z.string().length(64),
        /** The turn's own seq, so a retry reuses the logged message rather than appending another. */
        userMessageSeq: z.number().int().nonnegative().optional(),
        /** Set after one overflow re-plan; a second ends the switch in an error. */
        replanned: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /**
     * The model a cross-provider switch left (spec/04 § Handoff budget), kept
     * until the target has answered — what Switch back returns to. Cleared
     * when the handoff is confirmed or the chat moves back to that provider.
     */
    switchedFrom: z
      .object({ model: z.string().min(1).nullable() })
      .strict()
      .optional(),
    /**
     * The chat this one was continued from as a linked fresh chat, written by
     * hosts before linked chats were server-owned (spec/04 § Provider switches
     * now keeps the link on the server). Read from old meta, never written.
     */
    continuedFrom: z
      .object({ chatId: z.string().min(1) })
      .strict()
      .optional(),
    /**
     * The seq of the turn the chat's current provider session began on. The
     * Manager starts a fresh session once the current one has carried more
     * than its window of messages (spec/06 § Bounded context).
     */
    sessionFromSeq: z.number().int().nonnegative().optional(),
    /**
     * How many messages of the record the current provider session was handed
     * in a `Handoff` note when it began; they count towards its window
     * (spec/06 § Bounded context).
     */
    sessionCarried: z.number().int().nonnegative().optional(),
    /** When the chat's current provider session began (spec/06 § Bounded context). */
    sessionStartedAt: z.number().int().nonnegative().optional(),
    /**
     * The Manager folder last refused on this host because it is not a folder
     * here, so the refusal is said once, not at every restart.
     */
    folderRefused: z.string().min(1).optional(),
    /**
     * The Manager's current session has been told, in its thread, that its
     * agent does not take the Manager prompt (an ACP agent). Cleared with
     * the session.
     */
    managerPromptNoted: z.boolean().optional(),
    /** Which track the chat IS right now (spec/04 § Branching). */
    activeBranchId: z.string().min(1),
    /** Per-chat monotonic sequence — next value to stamp. Strictly increasing. */
    nextSeq: z.number().int().nonnegative(),
    /** Pinned chats appear above the folder list (spec/04). */
    pinned: z.boolean().optional(),
    /** ms epoch when the chat was last pinned (drives sidebar ordering). */
    pinnedAt: z.number().int().nullable().optional(),
    /** A special thread turned off (spec/06 § Disabled). See wire's ChatState. */
    disabled: z.boolean().optional(),
    /** Lifecycle status. Defaults to 'active'. `deleted` is a recoverable
     *  soft-delete (spec/04 § Lifecycle). */
    status: z.enum(['active', 'archived', 'errored', 'deleted']).optional(),
    /**
     * The error detail that drove the chat into `status: 'errored'`. Persisted
     * (not just in-memory) so an errored chat surviving a host restart still
     * exposes WHY it errored — `patch threads list` / `chats get` would
     * otherwise show `status: errored` with `lastError: null`, hiding the
     * cause. Cleared (omitted) whenever the chat leaves the errored status.
     */
    lastError: z
      .object({
        code: z.string().min(1),
        message: z.string(),
        at: z.number().int(),
        outOfCredit: z.literal(true).optional(),
      })
      .nullable()
      .optional(),
    /**
     * Turns this chat owes the agent, oldest first: index 0 is the turn that is
     * RUNNING right now, the rest are queued behind it (spec/04 ## Message
     * queueing). Written as the pump's contents change and emptied as it drains,
     * so on a clean shutdown this is absent or `[]`.
     *
     * It exists to survive an UNclean one. A host restart — every deploy does
     * one — kills the SDK query mid-turn; `runQuery`'s finally never runs, so
     * this file is left holding exactly the turns that died. `hydrate` re-sends
     * them (chatRunner `resumeInterruptedTurns`), which is the only reason a
     * killed chat can carry on instead of sitting `errored` with
     * "Connection to the host was lost. Message will resend."
     */
    pendingTurn: OwedTurn.optional(),
    /**
     * Turns an older host recorded beyond the one it owes: read from its
     * `pendingTurns` list, handed to the server's queue once at the next start
     * and never written back.
     */
    strayTurns: z.array(OwedTurn).optional(),
    /**
     * Side branches' turns waiting to go again (spec/12 § Continue), by branch id, in the owed turn's own
     * shape: `message` is what is sent on that branch when the wait ends, `waitingFor` is `connection`.
     * Kept so a restart finds the wait and carries on; removed when the wait ends or the branch is stopped.
     */
    branchWaits: z.record(z.string().min(1), OwedTurn).optional(),
    /**
     * A status the AGENT declared for itself (spec/04 § Current status): the
     * chat is blocked on the user (`question` — `patch_ask_human`), or it has
     * something the user should see though nothing is blocked (`report`).
     *
     * PERSISTED, unlike the generated `statusSummary`/`statusKind`, which are
     * in-memory and rebuilt each turn. A declared status is the whole reason a
     * hidden job is in the list at all, so it has to survive the restart every
     * deploy performs — the alternative is a chat that asked for something,
     * came out of hiding, and quietly went back to looking like the other
     * nineteen the next time the host bounced.
     *
     * `text` is what the row shows: for a `question` the task as an instruction
     * the user could act on without opening the chat. Cleared by a USER turn
     * and nothing else (see `chatRunner.sendInput`) — a machine turn is the
     * chat carrying on, not evidence anybody read it.
     */
    /** What archiving killed (background tasks, a wake, subagents), told to the chat once on restore. */
    archiveStopped: z.array(z.string().min(1)).optional(),
    declaredStatus: z
      .object({
        kind: z.enum(['question', 'report']),
        text: z.string().min(1),
        items: z.array(z.string().min(1)).optional(),
        at: z.number().int(),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * The chat's working folder was found missing at host start (spec/04 §
     * Resume). Recorded on the chat itself so an archived chat carries the
     * fact quietly; absent/false when the folder exists.
     */
    folderMissing: z.boolean().optional(),
    /** ms epoch when the chat was archived; cleared on un-archive. */
    archivedAt: z.number().int().nullable().optional(),
    /**
     * Running out of the active list (spec/04 § Hidden). Orthogonal to
     * `status`, and deliberately NOT cleared by archiving: while archived it
     * has no effect, and it is where a host message starting the chat again
     * returns it to. Intent only: set by Hide, a job's startHidden, cleared by
     * Show or the user's own message. What surfaces see is derived from it
     * (a chat that needs the user is shown). Absent ⇒ not hidden.
     */
    hidden: z.boolean().optional(),
    /**
     * Legacy, no longer read or written: "Hide until complete" was removed. Kept
     * only so a meta.json written by an older host still parses (the schema is strict).
     */
    hideUntilComplete: z.boolean().optional(),
    /** Legacy like `hideUntilComplete`: whether a person hid the chat is no longer recorded. */
    hiddenByUser: z.boolean().optional(),
    /**
     * The chat whose `patch_spawn` created this one; absent for a chat a person
     * or a job started. Set once at spawn and never changed — surfaces show it
     * as a "started by" banner.
     */
    spawnedByChatId: z.string().min(1).optional(),
    /**
     * ms epoch the chat is snoozed until (spec/04 § Snooze), or `null`/absent
     * when it is not snoozed. Persisted so a snooze survives a host restart —
     * on hydrate a future value re-arms its wake timer and a lapsed one clears.
     */
    snoozedUntil: z.number().int().nullable().optional(),
    /** What each snooze was and what happened in it (spec/04 § Snooze), oldest first. */
    snoozeRecords: z.array(SnoozeRecord).optional(),
    /** What the chat was doing at the last look while snoozed, so a turn finishing is still seen as one after a restart. */
    snoozeActivity: ChatActivity.optional(),
    /**
     * Marks this chat as a `patch_delegate` subagent (spec/06 § Cross-chat
     * tools — patch_delegate) rather than an ordinary chat. Present only on a
     * subagent; absent means an ordinary chat. `parentChatId` is the chat that
     * created it; `label` is the short description shown on the parent's tool
     * row and in the `[from <label>]` result it delivers. `outcome` is unset
     * while it is still running and is stamped exactly once, when it settles
     * — `done`/`failed` by its own turn, `stopped` by the parent stopping or
     * archiving it (`Delegates`).
     * Every enumeration a user can see (`listWithFilter`, search, the outbound
     * wire relay) excludes a chat carrying this field — it is how a subagent
     * stays invisible everywhere except the parent's own tool row.
     */
    subagent: z
      .object({
        parentChatId: z.string().min(1),
        label: z.string().min(1),
        outcome: z.enum(['done', 'failed', 'stopped']).optional(),
        finishedAt: z.number().int().optional(),
        /** Epoch ms the current run began, set when a settled subagent is woken again. Absent: the run began at creation. */
        runStartedAt: z.number().int().optional(),
        /** The current run was a follow-up wake of a settled subagent, not its first run. */
        followUp: z.boolean().optional(),
        /** Tools the parent withheld from this subagent (patch_delegate `disallowedTools`). */
        disallowedTools: z.array(z.string().min(1)).optional(),
        /** The parent's tool-use id for the patch_agent call that created this subagent. */
        callId: z.string().min(1).optional(),
        /** The user paused it: idle and alive, not settled, until a turn runs again. */
        userPaused: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** ISO ms epoch of creation. */
    createdAt: z.number().int(),
    /** ISO ms epoch of last persisted update. */
    updatedAt: z.number().int(),
    /**
     * ms epoch of the user's own last activity on this chat — when they last
     * sent a message, via composer, voice note, fork or side message
     * (`fromUser: true`, spec/09 § Whose turn it was). Persisted so sidebar
     * ordering (spec/14 § Sidebar ordering) survives a host restart.
     * Optional for back-compat with meta files written before this field
     * existed; `chatStateFromMeta` falls back to `createdAt`.
     */
    lastUserActivity: z.number().int().optional(),
  })
  .strict();
export type ChatMeta = z.infer<typeof ChatMeta>;

/** A chat directory whose meta.json exists but cannot be read or parsed. */
export interface UnreadableChat {
  chatId: string;
  path: string;
  error: string;
}

/** A meta before the store has given it a branch graph: the main branch is the store's to start. */
export type NewChatMeta = Omit<ChatMeta, 'activeBranchId' | 'branches'> &
  Partial<Pick<ChatMeta, 'activeBranchId' | 'branches'>>;

/** The meta with its graph started: a chat's main branch is the one every chat has. */
function withRootBranch(meta: NewChatMeta): ChatMeta {
  if (
    meta.activeBranchId !== undefined &&
    meta.branches !== undefined &&
    meta.branches.length > 0
  ) {
    return meta as ChatMeta;
  }
  const root = rootBranch(meta.chatId, meta.createdAt);
  return { ...meta, activeBranchId: root.branchId, branches: [root] };
}

export interface MetaStore {
  /** Returns absolute path of meta.json for chatId (file may not exist). */
  pathFor(chatId: string): string;
  /**
   * Every chat whose meta.json reads and parses. A chat whose meta is
   * unreadable is left out and recorded in `unreadable()` — one bad file (a
   * hand edit, a schema change) must not stop the host loading every other
   * chat. It is not hidden: the host logs it at error level and `patch
   * doctor` lists it.
   *
   * BOOT ONLY. This reads every chat's meta.json from disk. Anything that runs
   * per chat, per event or per reconnect must use the in-memory chat states
   * instead — twice a path like that ended up here and chats × chats file reads
   * froze a 9,000-chat host. `test/no-disk-scan-per-chat.test.ts` guards it.
   */
  list(): ChatMeta[];
  /** Every chat directory's id, without reading any chat. */
  ids(): string[];
  /** The chats the most recent `list()` could not read, and why. */
  unreadable(): UnreadableChat[];
  read(chatId: string): ChatMeta | undefined;
  write(meta: NewChatMeta): void;
  /** Called with every meta this store writes, after it is durable. One observer. */
  observeWrites?(fn: (meta: ChatMeta) => void): void;
  /** Atomic increment helper: reads, runs `mut`, writes back. Caller must serialise. */
  update(chatId: string, mut: (m: ChatMeta) => ChatMeta): ChatMeta;
  /**
   * Atomically persist the per-chat monotonic sequence to
   * `~/.patch/chats/<chatId>/seq` (spec/02-host.md "Sequence durability").
   * Written after every emit; `readSeq` recovers it on restart. This is the
   * canonical seq location named by the spec; meta.json mirrors it as
   * `nextSeq` for the single-read hydrate path.
   */
  writeSeq(chatId: string, nextSeq: number): void;
  /** Read the persisted seq counter; undefined if the file is absent. */
  readSeq(chatId: string): number | undefined;
}

/** A zod failure names each offending field; anything else, its message. */
function describeReadError(err: unknown): string {
  if (err instanceof z.ZodError) {
    return err.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  }
  return err instanceof Error ? err.message : String(err);
}

/** A chat's own directory, where its meta.json and the rest of its record live. */
export function chatDirOf(store: Pick<MetaStore, 'pathFor'>, chatId: string): string {
  return dirname(store.pathFor(chatId));
}

/** The host's state directory, the parent of `chats/`. */
export function patchHomeOf(store: Pick<MetaStore, 'pathFor'>): string {
  return dirname(dirname(chatDirOf(store, '_')));
}

export function createMetaStore(patchHome: string): MetaStore {
  const root = join(patchHome, 'chats');

  function ensureRoot(): void {
    mkdirSync(root, { recursive: true });
  }

  function pathFor(chatId: string): string {
    return join(root, chatId, 'meta.json');
  }

  function seqPathFor(chatId: string): string {
    return join(root, chatId, 'seq');
  }

  function writeSeq(chatId: string, nextSeq: number): void {
    if (!Number.isInteger(nextSeq) || nextSeq < 0) {
      throw new Error(`writeSeq: invalid nextSeq ${nextSeq} for ${chatId}`);
    }
    writeFileAtomicSync(seqPathFor(chatId), String(nextSeq), 0o600);
  }

  function readSeq(chatId: string): number | undefined {
    let raw: string;
    try {
      raw = readFileSync(seqPathFor(chatId), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
    const n = Number(raw.trim());
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`readSeq: corrupt seq file for ${chatId}: ${JSON.stringify(raw)}`);
    }
    return n;
  }

  /**
   * Keys a chat's meta used to carry and no longer may.
   *
   * `ChatMeta` is `.strict()`, so a key that has been retired makes every meta
   * file written before the retirement unreadable — which for `accountId` would
   * have been every chat on the host. Dropped on read; the key leaves the disk
   * for good the next time that chat's meta is written.
   *
   * `accountId` — a chat pinned the Claude account its turns ran on. A chat has
   * no account now: every turn resolves the host's stored keys in order and
   * takes the first with credit (spec/10-auth.md § Backend credentials).
   *
   * `retryMarks` — which user messages were re-sends, kept so a history rebuilt
   * from the provider's transcript could fold them back together. History now
   * comes only from Patch's record, whose entries carry `retryOfSeq` themselves.
   *
   * `interrupted` — a turn cut off by a restart left the chat waiting for Continue. A cut-off
   * turn is now reported as stopped, and a turn's `waitingFor: 'retry'` goes the same way.
   */
  const RETIRED_META_KEYS = ['accountId', 'retryMarks', 'interrupted'] as const;

  function dropRetiredKeys(parsed: unknown): unknown {
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
    const rest = { ...(parsed as Record<string, unknown>) };
    for (const key of RETIRED_META_KEYS) delete rest[key];
    const owed = rest['pendingTurn'];
    if (
      owed !== null &&
      typeof owed === 'object' &&
      'waitingFor' in owed &&
      owed.waitingFor === 'retry'
    ) {
      const { waitingFor: _retry, ...kept } = owed as Record<string, unknown>;
      rest['pendingTurn'] = kept;
    }
    return renameLegacyKeys(migrateGoalMeta(withRootBranch(rest as unknown as NewChatMeta)));
  }

  /**
   * Field names meta keeps ON DISK under the names older builds read, while the
   * code uses the provider-neutral ones (spec/02 § Provider adapters):
   * `claudeSessionId` ↔ `sessionId`, `claudeSessionAccountId` ↔
   * `sessionAccountId`, and a queued fork turn's `fork.resumeAtUuid` ↔
   * `fork.throughNativeId`.
   *
   * Why the old names stay on disk: self-update rolls a host back to the
   * previous build when the new one fails probation, and that build parses meta
   * strictly, so a new name on disk would make the chat unreadable to it.
   * Reading takes either name, the new one first, so a later build that writes
   * the new names is read fine. Disk switches to the new names once the
   * minimum supported host version is past this build.
   */
  const DISK_NAMES: ReadonlyArray<readonly [code: string, disk: string]> = [
    ['sessionId', 'claudeSessionId'],
    ['sessionAccountId', 'claudeSessionAccountId'],
  ];
  const FORK_DISK_NAMES = ['throughNativeId', 'resumeAtUuid'] as const;

  /** `obj` with each key named by `code` (new first) or `disk`, under `code`. */
  function toCodeNames(
    obj: Record<string, unknown>,
    names: ReadonlyArray<readonly [string, string]>,
  ): Record<string, unknown> {
    const out = { ...obj };
    for (const [code, disk] of names) {
      if (!(disk in out)) continue;
      if (!(code in out)) out[code] = out[disk];
      delete out[disk];
    }
    return out;
  }

  /** `obj` with each key named by `code` moved to `disk`. */
  function toDiskNames(
    obj: Record<string, unknown>,
    names: ReadonlyArray<readonly [string, string]>,
  ): Record<string, unknown> {
    const out = { ...obj };
    for (const [code, disk] of names) {
      if (!(code in out)) continue;
      out[disk] = out[code];
      delete out[code];
    }
    return out;
  }

  function mapFork(
    turn: unknown,
    fn: (fork: Record<string, unknown>) => Record<string, unknown>,
  ): unknown {
    const fork = (turn as { fork?: Record<string, unknown> } | null)?.fork;
    return fork ? { ...(turn as Record<string, unknown>), fork: fn(fork) } : turn;
  }

  /**
   * On disk the owed turn stays a one-entry `pendingTurns` list, the shape older
   * builds read. Read: the first entry is the turn, any further ones are
   * `strayTurns` for the host to hand to the server's queue.
   */
  function renameLegacyKeys(meta: Record<string, unknown>): Record<string, unknown> {
    const { pendingTurns, ...rest } = toCodeNames(meta, DISK_NAMES);
    if (!Array.isArray(pendingTurns)) return rest;
    const [turn, ...stray] = pendingTurns.map((t: unknown) =>
      mapFork(t, (f) => toCodeNames(f, [FORK_DISK_NAMES])),
    );
    return {
      ...rest,
      ...(turn !== undefined ? { pendingTurn: turn } : {}),
      ...(stray.length > 0 ? { strayTurns: stray } : {}),
    };
  }

  /** What `write` puts on disk: the names older builds read (`DISK_NAMES`). */
  function forDisk(meta: ChatMeta): Record<string, unknown> {
    const { pendingTurn, strayTurns: _stray, ...rest } = meta;
    return {
      ...toDiskNames(rest as Record<string, unknown>, DISK_NAMES),
      ...(pendingTurn
        ? { pendingTurns: [mapFork(pendingTurn, (f) => toDiskNames(f, [FORK_DISK_NAMES]))] }
        : {}),
    };
  }

  /**
   * Parsed meta keyed by the file's identity. Every replay lists every chat on
   * the host (`listDelegates`), and re-reading and re-validating thousands of
   * meta files each time froze the host for minutes until the server dropped
   * it. A file is only re-read when its inode, mtime or size changes; every
   * write renames a new file into place, so a write always changes the inode.
   */
  const parsedCache = new Map<string, { key: string; meta: ChatMeta }>();

  /**
   * Files earlier builds left in a chat's directory that nothing reads: temp
   * files from a write that never finished, and the sequence index. Removed the
   * first time this process reads the chat, once, never on a timer.
   */
  const LEFTOVER = /^(meta\.json\.tmp\..*|seqindex\.jsonl)$/;
  const tidied = new Set<string>();

  function tidyChatDir(chatId: string): void {
    if (tidied.has(chatId)) return;
    tidied.add(chatId);
    const dir = join(root, chatId);
    for (const name of readdirSync(dir)) {
      if (LEFTOVER.test(name)) rmSync(join(dir, name), { force: true });
    }
  }

  function read(chatId: string): ChatMeta | undefined {
    const p = pathFor(chatId);
    let key: string;
    try {
      const s = statSync(p);
      key = `${s.ino}:${s.mtimeMs}:${s.size}`;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        parsedCache.delete(chatId);
        return undefined;
      }
      throw err;
    }
    tidyChatDir(chatId);
    const hit = parsedCache.get(chatId);
    if (hit && hit.key === key) return structuredClone(hit.meta);
    let raw: string;
    try {
      raw = readFileSync(p, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
    const parsed: unknown = JSON.parse(raw);
    const meta = ChatMeta.parse(dropRetiredKeys(parsed));
    parsedCache.set(chatId, { key, meta: structuredClone(meta) });
    return meta;
  }

  let writeObserver: ((meta: ChatMeta) => void) | undefined;
  function observeWrites(fn: (meta: ChatMeta) => void): void {
    writeObserver = fn;
  }

  function write(given: NewChatMeta): void {
    const meta = withRootBranch(given);
    writeFileAtomicSync(pathFor(meta.chatId), JSON.stringify(forDisk(meta), null, 2), 0o600);
    writeObserver?.(meta);
  }

  function ids(): string[] {
    ensureRoot();
    try {
      return readdirSync(root).filter((id) => !id.startsWith('.'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }

  function list(): ChatMeta[] {
    ensureRoot();
    let entries: string[];
    try {
      entries = readdirSync(root);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: ChatMeta[] = [];
    const bad: UnreadableChat[] = [];
    for (const id of entries) {
      // `.incoming-<id>` is a chat moving in from another host, still being
      // written (chatMove.ts); it becomes a chat when it is renamed into place.
      if (id.startsWith('.')) continue;
      let m: ChatMeta | undefined;
      try {
        m = read(id);
      } catch (err) {
        bad.push({ chatId: id, path: pathFor(id), error: describeReadError(err) });
        continue;
      }
      if (m) out.push(m);
    }
    lastUnreadable = bad;
    return out;
  }

  let lastUnreadable: UnreadableChat[] = [];

  function unreadable(): UnreadableChat[] {
    return lastUnreadable;
  }

  function update(chatId: string, mut: (m: ChatMeta) => ChatMeta): ChatMeta {
    const cur = read(chatId);
    if (!cur) throw new Error(`meta.json missing for chatId=${chatId}`);
    const next = mut(cur);
    if (next.nextSeq < cur.nextSeq) {
      throw new Error(
        `meta.update for ${chatId} attempted to rewind nextSeq ${cur.nextSeq} → ${next.nextSeq}`,
      );
    }
    write(next);
    return next;
  }

  ensureRoot();

  return { pathFor, read, write, observeWrites, list, ids, unreadable, update, writeSeq, readSeq };
}
