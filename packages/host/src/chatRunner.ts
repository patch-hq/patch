import {
  harnessOfModel,
  harnessOfSessionId,
  HARNESS_TRAITS,
  harnessTraitsForModel,
  harnessModesInclude,
  type CredentialRejection,
} from './harnesses.js';
import {
  inspectTurnDir,
  stampTurnLocalId,
  listTurnDirs,
  retireTurn,
  turnDirFor,
  agentPidFor,
  type Consumed,
  type DurableTurnConfig,
} from './durableTurn.js';
import { cancelBashCall } from './cancelCommand.js';
import { spokenTime } from '@patch/wire';
import { accountTimeZone } from './accountTime.js';
import type { SleepGuard } from './sleepGuard.js';
import type { SleepWatch } from './sleepWatch.js';
import { expandHome } from './expandHome.js';
import { escapesFolder } from './pathEscape.js';
import { invalidateGitDirtyCache } from './git-dirty.js';
import { invalidateFilesRecursiveCache } from './files-recursive.js';
import { checkChatFolderAccess } from './folderAccess.js';
import { SharedMcpPool } from './sharedMcp.js';
import { mcpHttpHeaders, type SecretLookup } from './mcpClient.js';
// Host's session manager.
//
// Owns chat_state, the per-chat AbortControllers, the per-chat seq counter,
// and the bridge from SDK envelopes to `@patch/wire` events. Public methods
// on `Daemon` are the action-execution interface used by group 7+ over the
// server-daemon WS link, and by the loopback CLI control HTTP.
//
// Per spec/02-host.md and spec/04-chats-and-folders.md.

import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, relative, resolve as pathResolve, sep } from 'node:path';
import { ulid } from 'ulid';
import type { Logger } from 'pino';
import {
  MAX_SNOOZE_RECORDS,
  SNOOZE_UNTIL_COMPLETE,
  backSetToClear,
  deriveSnoozeOutcome,
  openSnoozeRecord,
  providerDescriptor,
  providerForModel,
  forkPointIndex,
  type BranchEntry,
  retiredModelNotice,
  modelSupportsEffort,
  ChatErrorCode,
  heldMessageExpiredText,
  DEFAULT_LIMIT_BEHAVIOUR,
  isOutboxEvent,
  isAnthropicApiKey,
  type LimitBehaviour,
  type ReminderEvery,
} from '@patch/wire';
import type {
  SnoozeRecord,
  WireEvent,
  AttachmentRef,
  AttachmentKind,
  ChatActivity,
  ChatErrorEvent,
  ChatMessageEvent,
  ChatVoiceHandoffEvent,
  ChatMessageDeltaEvent,
  ChatToolCallEvent,
  ChatToolResultEvent,
  ChatProviderContextEvent,
  ChatNoteEvent,
  ChatPermissionRequestEvent,
  ChatPermissionResponseEvent,
  ChatDelegateUpdateEvent,
  ChatStateEvent,
  ChatSpawnedEvent,
  ChatStoppedEvent,
  ChatBranchesEvent,
  HookAgentResponseOutcomeEvent,
  PendingWake,
  StatusKind,
  TodoItem,
  TurnOrigin,
  RateLimitWindow,
  HarnessId,
  LoggedEvent,
  LogRecord,
  NativeRef,
  AdoptedChat,
  PermissionDecisionBy,
  TurnOutcome,
  TurnLimit,
  McpServerConfig,
  EffortLevel,
} from '@patch/wire';

import {
  ChatStateMap,
  chatStateFromMeta,
  type ChatState,
  type ChatMessageSnapshot,
  type HookAdviceNote,
  type ChatSubagentInfo,
  type ChatLastError,
  type SdkPermissionMode,
} from './chatState.js';
import { type MetaStore, ChatMeta, type UnreadableChat } from './meta.js';
import {
  PermissionModeDowngradedError,
  sdkCredential,
  type BedrockRun,
  type ExtraMcpServer,
  type SdkBackend,
  type SdkEnvelope,
  type SdkRunOptions,
} from './sdkBackend.js';
import { eventIdentity, identityHash, persistedUserContent, type SessionProbe } from './history.js';
import { extractNotes, noteBlock, type NoteItem } from './notes.js';
import { randomUUID } from 'node:crypto';
import { WakeScheduler, parseDelayMs, type WakeRecord } from './wake.js';
import { LiveChats, metaHasLiveWork } from './liveChats.js';
import {
  DEFAULT_CHECK_IN_MS,
  DEFAULT_CHECK_IN_PROMPT,
  WatchScheduler,
  readProgress,
  type WatchProgress,
  type WatchRecord,
} from './watch.js';
import type { WebBotAuthConfig } from './webBotAuth.js';
import {
  BrowserManager,
  type ComputerUseStatus,
  BrowserNotInstalledError,
  type BrowserProfile,
  type OpenResult,
  type PointerRequest,
  type ReadResult,
  type StorageState,
  type TabInfo,
  type AppBrowserLink,
} from './browser.js';
import {
  persistPendingDecision,
  clearPendingDecision,
  clearAllPendingDecisions,
  readPendingDecisions,
} from './pendingDecisions.js';
import {
  buildGoalNote,
  buildGoalReminder,
  buildPeriodicReminder,
  buildHiddenNote,
  buildTodoEditNote,
  buildTodoFireNote,
  markTodoStarted,
  carryTodoAttachments,
  parseTodoWriteArgs,
  selectNextTodo,
  TODO_PREFIX,
  keepCompletedHistory,
} from './todos.js';
import { assistantContextTokens, resultContextWindow } from './contextUsage.js';
import {
  clip,
  renderAgentStatement,
  renderGoalTranscript,
  renderToolActivity,
  renderUserScope,
  textOf,
  type ToolActivityEntry,
} from './goalEval.js';
import {
  isReservedSpecialThread,
  resolvePermissionModeForModel,
  closestPermissionModeForModel,
  DEFAULT_GOAL_REFUSAL_LIMIT,
  QUESTION_EXPIRY_SECONDS_DEFAULT,
  DEFAULT_QUESTION_EXPIRED_PROMPT,
  QUESTION_EXPIRY_SECONDS_MIN,
  QUESTION_EXPIRY_SECONDS_MAX,
  LOGGED_EVENT_TYPES,
  SPECIAL_THREAD_IDS,
  type ManagerFinishedChat,
  type ManagerFinishedResultEvent,
  type ToolGroup,
  agentDisabledToolIds,
} from '@patch/wire';
import { modelHasCapability, patchToolsOmittedFor, type ProviderCapability } from '@patch/wire';
import { permissionModeChangeLine } from './permissionMode.js';
import { isAccountExhausted, parseLimitResetsAt } from './accountFailover.js';
import { isModelOutput, setLiveRunPermissionMode, TurnFailedError } from './sdkBackend.js';
import type { LimitFacts } from './sdkBackend.js';
import { isOverloadedError, limitFailureMessage, statedLimitOf } from './limitFailure.js';
import { classifyFailure, isSessionAbort, backoffMs as overloadBackoffMs } from './errorClass.js';
import { describeTurnFailure } from './failureCopy.js';
import {
  applyFindReplace,
  countOccurrences,
  DocConflictError,
  readSidecar,
  recordVersion,
  sidecarPathFor,
  writeSidecar,
  type DocMode,
  type DocSidecarData,
  type DocSuggestion,
  type DocThread,
} from './docSidecar.js';
import { importDocx, exportMarkdownToDocx, exportMarkdownToPdf } from './docConvert.js';
import type {
  AccountStrategy,
  BrowserHandoffInput,
  BrowserViewInput,
  ChatInputEvent,
  DocExportFormat,
} from '@patch/wire';
import { BrowserHandoff, type HandoffResult, type ShareResult } from './browserHandoff.js';
import { voicePrefixForSource } from './specialThreads.js';
import {
  sweepAgentWorktrees,
  cutoffMs,
  WORKTREE_IDLE_DAYS,
  type WorktreeSweepResult,
} from './cleanup.js';
import { parseLeadingGoal } from './goalCommand.js';
import { prefixKeepingCommandFirst } from './leadCommand.js';

/**
 * Result of the per-query OAuth check. `ok:true` carries the access token to
 * bake into the SDK env; `ok:false` carries a human-readable reason that is
 * fanned out as `host.unauthenticated`. NO FALLBACK to an API key — a miss
 * means the query is refused outright.
 */
/**
 * The credential a turn is about to run on — and WHICH account it came from.
 *
 * A chat has no account of its own (spec/10-auth.md § Backend credentials):
 * every turn resolves the host's ordered keys afresh and takes the first with
 * credit. So the only place the account a turn is running on exists is here,
 * for the turn that is running — reported back so a failure can be attributed
 * to the key that actually spent, and never stored on the chat.
 */
export type OAuthCheckResult =
  /** `bedrock` set: a Claude on Amazon Bedrock account, `accessToken` `''`. */
  | { ok: true; accessToken: string; accountId?: string; bedrock?: BedrockRun }
  | {
      ok: false;
      reason: string;
      /**
       * Not a sign-in failure: the chat is told `reason` in these words under
       * this code, and no host-wide "signed out" is reported. Absent: the
       * provider's signed-out handling.
       */
      code?: ChatErrorCode;
      /**
       * Every account the turn may use is already known to have no credit:
       * recorded spent, at a usage reading's limit, or at a limit Patch
       * enforces itself (a Bedrock account's monthly cap, spec/10 § Spending
       * caps). It does not start; it meets the limit as if the provider had
       * refused it on `accountId`, so it pauses until `resetsAt` or moves on as
       * the user's limit behaviour says. No `resetsAt`: nothing states one, and
       * `kind` says whether it is a limit or out of credit. `rateLimitType`
       * names the window where it is known (`monthly_spending_cap`).
       */
      limit?: {
        accountId: string;
        resetsAt?: number;
        kind?: 'limit' | 'out';
        rateLimitType?: string;
      };
    };

export interface HostOptions {
  /**
   * This host's id (spec/02 § Host identity). Every frame the host emits is
   * addressed with it — an unaddressed `chat.spawned` would leave the server
   * unable to say which host a chat lives on. Required: there is no sane
   * placeholder, and a wrong one silently binds chats to another host.
   */
  hostId: string;
  /** This host's name as the user knows it, for what the host writes in a chat. */
  hostName?: () => string;
  /**
   * The host's DEFAULT permission mode, applying to new chats on this host
   * (spec/02 § Permission mode). Omitted → `auto`, which is the documented
   * base of the resolution chain, not a fallback for a failed read.
   */
  permissionModeDefault?: SdkPermissionMode;
  /**
   * The model a spawn that names none runs on — the ACCOUNT's `defaultModel`,
   * mirrored to this host by the server (spec/02 § Agent backends, spec/04
   * § Spawn). Returning `undefined` means no default has reached this host,
   * and such a spawn is REFUSED saying exactly that — never quietly handed to
   * the SDK's own default, which would silently run the chat on a model nobody
   * chose.
   *
   * This replaced `lastUsedModel`, which was DERIVED: it took the model of
   * whatever chat last ran on the host, so one throwaway cheap-model chat
   * silently moved every later model-less spawn — every unattended job included
   * — onto it, and it stayed there until someone happened to pick something
   * else. Nothing writes back to this now; a default is a decision, in one
   * place, not the trailing edge of unrelated activity.
   *
   * Absent (not wired) leaves model resolution to the caller.
   */
  defaultModel?: () => string | undefined;
  /**
   * The account's `agentDefaultModel`: what a `patch_agent` child runs on when
   * the call names no model. Unset (not yet pushed / not wired) leaves the
   * child on its parent's model.
   */
  agentDefaultModel?: () => string | undefined;
  /**
   * Every model id this host's catalogue currently offers (spec/02 § Model
   * catalogue), used to validate a mid-chat model change (spec/04 § Model).
   * Async because reading the catalogue can mean going to the provider; in
   * practice the surface has just listed it, so the host's cache is warm.
   *
   * REJECTING is a real answer: throwing (no credential, provider down) means
   * the change cannot be checked, and an unchecked change is refused rather
   * than waved through — the point of validating is that a typo'd or retired
   * id must not reach the SDK.
   *
   * Absent (mock backend, most existing tests) skips validation, same "not
   * wired" convention as `defaultModel`.
   */
  knownModelIds?: () => Promise<ReadonlySet<string>>;
  metaStore: MetaStore;
  sdkBackend: SdkBackend;
  /**
   * Run every Claude turn under a detached per-turn runner so it outlives a
   * host restart (spec/02 § Turns outlive the host). Absent (mock backend,
   * most tests) runs turns as children of the host, as before.
   */
  durableTurns?: DurableTurnConfig;
  /**
   * Which SDK backend is wired (`'real'` | `'mock'`). The real Claude Agent
   * SDK `query({ resume })` HANGS forever (no first message, no result, no
   * error) when handed a `resume` session id whose transcript JSONL is absent
   * from `claude-projects/<folder>/<sessionId>.jsonl` — e.g. a `sessionId`
   * persisted by a previous MOCK run (mock writes `mock-session-*.jsonl`, never
   * `<sessionId>.jsonl`), or a transcript pruned out from under us. The mock
   * backend, by contrast, resumes fine without a matching file (it replays from
   * its own store / the ring). So runQuery clears an orphaned resume id ONLY
   * for the real backend (spec/04 ## Resume recovery — start fresh, NO hang).
   * Defaults to `'mock'` when unset so tests keep their existing resume
   * behaviour.
   */
  sdkBackendKind?: 'real' | 'mock';
  /**
   * MCP servers the user's own agent config already names for a chat's folder
   * (the host wires in Claude Code's, `claudeConfigMcp.ts`), merged into
   * `extraMcpServers` ahead of the host's own Settings → MCP list. Absent means
   * none, so a suite's result never depends on the ambient config of whatever
   * host runs it.
   */
  discoverMcpServers?: (folder: string) => McpServerConfig[];
  /**
   * Shares each MCP server across chats instead of starting one per chat
   * (`sharedMcp.ts`). Defaults to a pool on a real backend; absent on a mock
   * one, where chats get the plain stdio entries.
   */
  sharedMcp?: SharedMcpPool;
  /** Reads the host's Secrets, for the token of an MCP server reached over HTTP. */
  secrets?: SecretLookup;
  /**
   * OAuth gate (spec/10-auth.md "Claude OAuth — non-negotiable"). Called
   * BEFORE every SDK `query()` — re-reads ~/.claude.json so a credential that
   * expired or was deleted mid-run is caught. On a miss the host emits
   * `host.unauthenticated` and refuses to start the query. Production wires
   * this to a live re-read of the OAuth file; tests inject a stub.
   *
   * Exactly one of `resolveOAuth` / `oauthAccessToken` must be supplied.
   * `resolveOAuth` takes precedence when both are present. It takes no
   * account: which key a turn runs on is decided host-wide, first-with-credit
   * in the stored order (spec/10 § Backend credentials — multiple accounts),
   * and is reported back on the result rather than chosen by the caller.
   */
  resolveOAuth?: (
    model?: string,
    /**
     * Present when a TURN is starting, naming its chat — so the host can put
     * that chat's preferred account first and move a round-robin on. Absent for
     * a check that runs nothing (a spawn's credential check), which must not
     * spend a place in the rotation.
     */
    turn?: {
      chatId: string;
      preferredAccountId?: string;
      sessionAccountId?: string;
      anyAccount?: boolean;
      /** Only asking where this chat would run (a spawn naming an account): nothing moves on. */
      check?: boolean;
    },
  ) => OAuthCheckResult | Promise<OAuthCheckResult>;
  /**
   * A turn just failed because ITS ACCOUNT has no credit left. Return the next
   * account to try, by the host's priority order, or undefined when there is
   * none (spec/10-auth.md § Backend credentials — multiple accounts).
   *
   * The point of a host holding two accounts is that the second one gets used:
   * an account hitting its spend limit used to stop every chat on it dead, in a
   * retry loop, while a funded account sat unused. Returning an id here runs
   * the turn again immediately — on whatever the host now resolves to, which is
   * this id, because the spent one has just been recorded as spent.
   *
   * `spentAccountId` is the account the failing turn actually RAN on, as
   * reported by `resolveOAuth` — not a preference, which a chat does not have.
   *
   * Absent (tests, single-account hosts) means no failover: the turn falls
   * through to the usual rate-limit park, which waits for the reset.
   */
  /** An account's label, for the chat header and the switch line. */
  accountLabel?: (model: string | undefined, accountId: string) => string | undefined;
  /**
   * Whether a turn moving off `fromAccountId` is because that account is out
   * of credit, and when it comes back if known. Only such a move is said in
   * the chat: a round-robin turn moving on is the strategy working, not news.
   */
  accountSpent?: (
    model: string | undefined,
    fromAccountId: string,
  ) => { spent: boolean; until?: number };
  nextAccountAfterExhausted?: (
    chatId: string,
    spentAccountId: string | undefined,
    message: string,
    /**
     * What the provider said about the limit, structured — in particular
     * `resetsAt`, an exact epoch on the failing message.
     *
     * Passed through because the host records the exhaustion, and a reset it
     * has to re-derive from the prose ("… resets 7pm (UTC)") is one that a
     * structured-only refusal leaves it without: the account is then sidelined
     * with no reset time, so nothing is armed for its return. The turn path
     * already prefers the structured field for its own park; the rotation was
     * reading the sentence.
     */
    limit?: { resetsAt?: number },
  ) => string | undefined;
  /**
   * What the host knows about an account's limits right now — its label, which
   * pool is refusing, how full it is, when it clears, and whether other stored
   * accounts went down with it because they share its organisation.
   *
   * Injected rather than read here because the runner owns turns, not
   * credentials; the host owns the account store and the usage tracker.
   * Absent (tests, hosts with no store) simply means the block is reported with
   * whatever the turn itself observed.
   */
  accountLimitInfo?: (accountId: string | undefined) =>
    | {
        label?: string;
        /**
         * The pool that RAN OUT. Never the overflow pool: that is what covers
         * for these two, and naming it as the limit hit reads as nonsense.
         */
        scope?: 'session' | 'week';
        /**
         * `scope` comes from a forecast (a pool at 98%+), not a refusal. Good
         * enough to route around the account, not evidence that a failure the
         * provider never called a limit was about credit.
         */
        estimated?: boolean;
        utilization?: number;
        resetsAt?: number;
        /** Extra usage could not cover it — why this is a stop, not a spill. */
        overageBlocked?: boolean;
        overageReason?: string;
      }
    | undefined;
  /**
   * Does this host have NO account with credit right now?
   *
   * The same question `nextAccountAfterExhausted` answers by returning
   * undefined, asked WITHOUT a failure to hang it on — because the knowledge is
   * the host's and outlives the turn that discovered it. A turn that dies for
   * some unrelated reason (a killed `claude`, a dropped socket) while every key
   * is spent is still a turn blocked on credit, and the retry ladder must not
   * treat it as a blip: three attempts 90 seconds apart cannot outlast a weekly
   * window, and the generic failure they end on overwrites the chat's stored
   * limit wording — which is the only thing the credit-return sweep recognises.
   *
   * That is how chat 01M3Y2GYHVQB6N1N3MV6WH6P32 died for thirteen hours on
   * 6 Oct 2026: parked correctly at 19:59 against a spent host, re-run by the
   * 60-second guess at 20:00, killed with `exited with code 143`, laddered four
   * times, left `errored` reading "Claude Code process exited with code 143" —
   * so when the limit reset at 21:00 nothing could tell it had ever been about
   * credit.
   *
   * Absent (tests, hosts with no account store) means "cannot tell", which is
   * reported as `false`: the ladder behaves exactly as it did before.
   */
  hostOutOfCredit?: (chatId?: string) => boolean;
  /**
   * The routing strategy in force and how far through the held accounts the
   * exhaustion has got, for the chat to say beside the limit ("Round robin —
   * all 3 accounts out, next resets 14:00 (personal)"). Undefined for a host
   * with no account store, which has nothing to say.
   */
  accountRouting?: (model: string | undefined) =>
    | {
        strategy: AccountStrategy;
        accounts: number;
        exhausted: number;
        nextResetsAt?: number;
        nextLabel?: string;
      }
    | undefined;
  /**
   * Static access token — convenience for tests that don't exercise the gate.
   * When `resolveOAuth` is absent this is wrapped into an always-ok resolver.
   */
  oauthAccessToken?: string;
  /** Emit each fan-out event upstream + into observers. */
  emit: (event: WireEvent) => void;
  /**
   * Send an entry to the server's record that no surface is sent live: a side
   * branch's content (spec/04 § Parallel branches), which the server keeps so
   * it can answer a history request naming that branch. Absent: not sent.
   */
  recordOnly?: (event: WireEvent) => void;
  /**
   * The SDK reported this account's usage for the session (5-hour) or week
   * (7-day) window (spec/10 § Surface in Settings — Usage). Optional: tests
   * that don't care about usage omit it and the report is just dropped.
   * Wired to re-send this host's `host.account` with the merged figures —
   * ChatRunner doesn't own the connected/email half of that report, so it
   * hands the window off rather than emitting `host.account` itself.
   */
  onRateLimit?: (chatId: string, scope: 'session' | 'week', window: RateLimitWindow) => void;
  /** A turn ended (however it ended) on this account, if it had one. */
  onTurnEnd?: (chatId: string, accountId: string | undefined, startedByPerson: boolean) => void;
  logger: Logger;
  /** MCP child the SDK should launch per-query (real backend only). */
  mcpServer?: { command: string; args: string[]; env: Record<string, string> };
  /** Test hook: clock. */
  now?: () => number;
  /**
   * How long the resume line waits for a released turn's first model output
   * before letting the next chat start anyway (`drainResumeBacklog`). 30 s by default.
   */
  resumeAdmitTimeoutMs?: number;
  /** Test hook: id generator. */
  generateChatId?: () => string;
  /**
   * Whether a chat's provider session can still be resumed (the host wiring
   * passes one that asks each provider). Defaults to the default provider's
   * own probe over `sessionStoreRoot` (its `defaultSessionProbe` trait).
   */
  sessionProbe?: SessionProbe;
  /**
   * Where the provider keeps sessions shared across chats (Claude Code's
   * projects root). Absent: the provider's own default. Its adapter reads it
   * when it makes a session ready for a turn.
   */
  sessionStoreRoot?: string;
  /**
   * Hook called at the start of every `sendInput` to optionally prepend
   * harness context (e.g. the broadcast note for special threads,
   * spec/06 + spec/09). Returns the (possibly-rewritten) message that should
   * be passed to the SDK.
   */
  preprocessInput?: (req: SendInputOptions) => string | undefined;
  /** Hook called once the agent has committed a response on a chat (per turn). */
  onTurnCommitted?: (chatId: string) => void;
  /**
   * A turn whose message was already written into the chat (`deliverDrawn`) has
   * started. Such a turn writes no user message of its own, so this is how a
   * waiter that knows its `localId` learns its turn is the one now running.
   */
  onDrawnTurnStarted?: (chatId: string, localId: string) => void;
  /** Held from the start of a chat's pump until it settles, so the host cannot sleep mid-turn. */
  sleepGuard?: SleepGuard;
  /**
   * True while the host is too short of memory to start more work. A turn
   * that would start is queued instead and runs when this goes false
   * (`releaseHeldTurns`), rather than being cut off when the kernel kills
   * something.
   */
  holdTurns?: () => boolean;
  /** Tells a turn that died because the host slept from one that failed on its own. */
  sleepWatch?: SleepWatch;
  /**
   * Optional AI title summariser (spec/04 § Name). When set, the host fires
   * it ONCE per chat as soon as the chat's first user message is accepted —
   * asynchronously and non-blocking, before the turn itself even starts, so a
   * long-running first turn never delays the title landing — to turn that
   * message into a short human-readable title. It is deliberately OPTIONAL and
   * defaults to undefined: the existing host tests never provide it, so they
   * never touch the SDK for a title and are wholly unaffected. On success the
   * host sets `state.name`, persists it, and re-emits `chat.state`; on
   * null/failure the name stays null (NO FALLBACK to dumping the first user
   * message — the client shows "New chat"/folder).
   */
  generateTitle?: (input: {
    chatId: string;
    firstUserMessage: string;
    folder: string;
    chatModel?: string;
  }) => Promise<string | null>;
  /**
   * Optional AI "current status" summariser (patch/todo.md § Features to add —
   * "Current status"). When set, the host fires it after EACH turn settles
   * (not just the first) — asynchronously and non-blocking — to produce a
   * one-line status of the thread plus a KIND distinguishing a thread paused on
   * a user `question` from one that has merely stopped (`complete`). On success
   * the host sets `state.statusSummary`/`state.statusKind` and re-emits
   * `chat.state`; on null/failure nothing is written (the status stays as it is
   * — which, after a fresh user message, means the cleared `null`). Like
   * `generateTitle` it is OPTIONAL and defaults to undefined, so existing host
   * tests never touch the SDK for a status and are unaffected.
   */
  /**
   * spec/14 § Tool runs — when a run of more than one groupable tool call
   * closes, the host asks this for a one-line label of what the run was for
   * and stamps it as `chat.tool_run_summary`. It THROWS on failure, and the
   * failure is stamped instead (NO FALLBACK). Optional so existing host tests
   * never reach the SDK.
   */
  summarizeToolRun?: (input: {
    chatId: string;
    folder: string;
    calls: Array<{ tool: string; args: unknown; failed?: boolean; outcome?: string }>;
    /** The run is still open: narrate what is happening now, not what happened. */
    live?: boolean;
  }) => Promise<string>;
  generateStatus?: (input: {
    chatId: string;
    lastUserMessage: string;
    assistantReply: string;
    folder: string;
  }) => Promise<{ kind: StatusKind; summary: string } | null>;
  /**
   * Optional goal evaluator (spec/04 § Goals; `goalEval.ts`). When set, the
   * host fires it after EACH turn settles on a chat with an active goal —
   * asynchronously and non-blocking — to judge the condition against the
   * transcript so far. On `not_met` the host resubmits with the reason as
   * guidance; on `met`/`impossible` it clears the goal (§ `settleGoal`). On
   * null (failure) nothing changes — the next settle tries again. Optional so
   * existing host tests never touch the SDK for a goal.
   */
  evaluateGoal?: (input: {
    chatId: string;
    condition: string;
    transcript: string;
    turnsEvaluated: number;
    folder: string;
    /** Host-verified background-task state, so the judge can test a "waiting" claim. */
    background: string;
    /** The user's own requests, kept whole when the transcript is cut. */
    userScope: string;
    /** The agent's latest message, where it states blockers. */
    agentStatement: string;
    recentTools?: string;
    /** Also report whether the goal is on track (spec/04 § Goals — check-in). */
    checkIn?: boolean;
    /** The chat's own model: a chat on a model endpoint is judged on it. */
    chatModel?: string;
    /** Second opinion on an "impossible" verdict (spec/04 § Goals — impossible). */
    reviewImpossible?: { reason: string };
    needsYouClaim?: { items: string };
  }) => Promise<{
    verdict: 'met' | 'not_met' | 'refused' | 'blocked' | 'waiting' | 'impossible';
    reason: string;
    onTrack?: 'on_track' | 'off_track';
    onTrackReason?: string;
  } | null>;
  /**
   * How long to wait before re-checking a goal deferred on running
   * `patch_watch` tasks (`GOAL_WATCH_POLL_MS`'s default). Overridable so tests
   * don't wait out the real interval; production never sets it.
   */
  goalWatchPollMs?: number;
  /**
   * Writes the goal for a chat snoozed "until done" that has none
   * (`goalDraft.ts`). Null when it cannot; the snooze is then refused. Optional
   * so existing host tests never touch the SDK.
   */
  draftGoal?: (input: {
    chatId: string;
    transcript: string;
    folder: string;
    chatModel?: string;
  }) => Promise<string | null>;
  /** How long a goal-held snooze may sit stranded before it ends. Tests only. */
  snoozeStrandedGraceMs?: number;
  /** The longest an "until done" snooze lasts. Tests only. */
  snoozeUntilDoneLimitMs?: number;
  /**
   * Branch send-back summariser (spec/04 § Send back; `branchSendBackGen.ts`).
   * Same cheap-model shape as `summarizeToolRun`. THROWS on failure (NO
   * FALLBACK) — the caller records the attempt either way. Optional so
   * existing host tests never reach the SDK.
   */
  summarizeBranchSendBack?: (input: {
    chatId: string;
    branchId: string;
    folder: string;
    firstMessage: string;
    lastAssistantText: string;
  }) => Promise<string>;
  /**
   * Cross-host peek (spec/03 § Cross-chat tools — same relay `patch_peek`
   * uses). A finished-chats delivery reads the latest reply of a chat on
   * another host through this.
   */
  peekRemoteChat?: (req: {
    sourceChatId: string;
    targetChatId: string;
    limit?: number;
  }) => Promise<{ chat_state: unknown; events: unknown[]; truncated: boolean }>;
  /**
   * The Manager's bounded context window (spec/06 § Bounded context) —
   * how many of its own messages the model sees, reconstructed fresh from
   * that window once the full track grows past it. Mutable at runtime via
   * `setManagerContextWindow` (`host.settings` → `managerContextWindow`),
   * same pattern as the other live settings. Defaults to a generous 200 so a host
   * that hasn't heard from the server yet doesn't truncate aggressively.
   */
  managerContextWindow?: number;
  /**
   * Every open chat on the account, one line each (spec/06 § Open chats), for the
   * front of a Manager session's first turn. Rejects when the server cannot be asked.
   */
  openChatsRoster?: () => Promise<string>;
  /**
   * Ask the server what it is holding for this chat, at a tool boundary (spec/04
   * § Message queueing — the server-run queue). Absent, or an empty answer, means
   * nothing is waiting there.
   */
  pullQueued?: (chatId: string) => Promise<ChatInputEvent[]>;
  /**
   * Enable the todo auto-advance manager (patch/todo.md § Features to add —
   * "todo list"). When set, the host mirrors each chat's native TodoWrite list
   * onto chat state AND, once a turn settles with items still pending, fires the
   * next pending item back into the chat as a fresh `[todo]` turn — so the agent
   * works its list one focused turn at a time. OPTIONAL, defaults to false, so
   * existing host tests observe no TodoWrite mirroring or self-firing and are
   * unaffected. Production wires this on.
   */
  autoAdvanceTodos?: boolean;
  /**
   * spec/04 § Message delivery — how long a queued message may sit behind a tool
   * call that has not returned before the turn is interrupted so it can run.
   * Defaults to {@link QUEUED_STALL_MS}.
   */
  queuedStallMs?: number;
  /** How often the stall check runs. Defaults to {@link QUEUED_STALL_SWEEP_MS}. */
  queuedStallSweepMs?: number;
  /** Test seam: how often unsettled subagents are checked for a dead session. */
  delegateOrphanSweepMs?: number;
  /** How often a live subagent's last-activity time is restated; default 15 s. */
  delegateActivityRefreshMs?: number;
  /**
   * How long a turn may sit silent after the provider reports a window
   * `rejected` before it is failed as a hit limit. Defaults to
   * `LIMIT_STALL_GRACE_MS`.
   */
  limitStallGraceMs?: number;
  /**
   * Enable `agent_response` hooks (spec/20-hooks.md § On the agent's
   * response). When set, the host sends a `hook.agent_response_check_request`
   * to the server after EACH turn settles (special threads included — the
   * hook's own gate decides whether it applies), carrying the agent's full
   * reply and a deterministic tool-call tally. OPTIONAL, defaults to false, so
   * existing host tests observe no agent-response dispatch and are
   * unaffected. Production wires this on.
   */
  checkAgentResponseHooks?: boolean;
  /**
   * Delay before `maybeGenerateTitle`'s retry attempt, in ms. Defaults to
   * `TITLE_GEN_RETRY_DELAY_MS`. Tests override this to keep the retry-path
   * assertions fast.
   */
  titleGenRetryDelayMs?: number;
  /**
   * Per-host harness config (Task 3). When set, overrides the SDK query
   * options for every turn on this host. `systemPrompt` replaces the SDK
   * default; `skills` controls which skills are visible.
   */
  harnessConfig?: {
    systemPrompt?: string;
    toolsPrompt?: string;
    skills?: string[] | 'all';
    /** spec/14 § Agent behavior — Memory toggle, applied by the adapter. */
    memoryEnabled?: boolean;
    /**
     * Settings → MCP: the host's ENABLED MCP servers, wired into every turn
     * after Patch's own `patch` server (Claude and Codex alike).
     */
    mcpServers?: McpServerConfig[];
    /** Settings → MCP: false leaves Patch's own `patch` tools server out of every turn. Absent = on. */
    patchMcpEnabled?: boolean;
    /** Settings → Tools: Patch's own tool groups off for every chat's agent. */
    agentToolGroupsOff?: ToolGroup[];
  };
  /**
   * The chats' own history log (spec/04 § History). Omitted → one rooted
   * beside the meta store: `~/.patch/chats/<id>/events.jsonl` and
   * `~/.patch/blobs`. Injected by tests that need to watch its fsyncs.
   */
  chatLog?: ChatLog;
  /**
   * The agent browser (spec/02 § Browser). Omitted → one rooted beside the
   * meta store: `~/.patch/browser/profile` for the persistent 'logged-in'
   * context. Injected by tests that need a fake Chromium.
   */
  browser?: BrowserManager;
  /** Deployment signing stays on the paired server; the host receives only this RPC facade. */
  webBotAuth?: WebBotAuthConfig;
  /** spec/02 § Browser — In the Patch app: the app on this host hosts the agent's browser. */
  appBrowser?: AppBrowserLink;
  /**
   * Computer use (`patch_browser_mouse` / `patch_browser_key`) is off by
   * default: without a standing grant the first use in a chat asks the user
   * Deny / Allow / Always allow. Omitted → no standing grant can be stored, so
   * every chat asks.
   */
  computerUse?: {
    alwaysAllowed: () => boolean;
    setAlwaysAllowed: () => void;
  };
}

/**
 * The permission card's tool label for computer use. The web card keys its
 * "Always allow" wording off this exact string (ChatRoute.tsx).
 */
export const COMPUTER_USE_TOOL = 'Computer use';

/**
 * Tools a `patch_delegate` subagent never gets, on top of whatever the user
 * has switched off for the chat (spec/02 § Native subagent dispatch —
 * "talking to the user is the parent's job"). Fully-qualified MCP ids, same
 * form as the user's own Tools-panel toggle (`toolsCatalog.ts`'s
 * `patchToolId`) — this is the one place the host itself needs that
 * prefix, so it is inlined rather than importing the web package for it.
 */
const SUBAGENT_DISALLOWED_PATCH_TOOLS = [
  'mcp__patch__patch_notify',
  'mcp__patch__patch_surface',
  'mcp__patch__patch_call',
  'mcp__patch__patch_end_call',
  'mcp__patch__patch_speak',
  'mcp__patch__patch_ask_human',
  'mcp__patch__patch_artifact',
  'mcp__patch__patch_pad_create',
  'mcp__patch__patch_pad_update',
  'mcp__patch__patch_pad_reply',
  'mcp__patch__patch_pad_list',
  'mcp__patch__patch_pad_collect',
  // Only a chat the user is in starts agents: nesting is invisible to them.
  'mcp__patch__patch_agent',
  'mcp__patch__patch_spawn',
  // A subagent's final reply IS its report: the host hands it to the parent.
  // Offering a way to "send it to the parent" (refused: there is no side
  // branch, and the parent is not addressable) let the child swap the report
  // for a note about the failure.
  'mcp__patch__patch_send_back',
  'mcp__patch__patch_send_to',
];

/** `patch_delegate`'s live/settled state (spec/06 § Cross-chat tools). */
export type DelegateStatus = 'running' | 'awaiting-permission' | 'done' | 'failed' | 'stopped';

/** One row of `patch_delegate_list` / the parent's tool-row live state. */
/** What a waited-on subagent settled as (`patch_delegate` `wait: true`). */
export interface DelegateResult {
  status: 'done' | 'failed' | 'stopped';
  reply: string;
  /** The account the subagent's last turn ran on (label); absent when it ran on none. */
  account?: string;
}

export interface DelegateSummary {
  id: string;
  label: string;
  status: DelegateStatus;
  /** The user paused it (status stays `running`). */
  paused?: boolean;
  createdAt: number;
  finishedAt: number | null;
}

export interface SpawnChatOptions {
  folder: string;
  name?: string;
  prompt?: string;
  /**
   * Server-allocated chatId (ULID per spec/04). When omitted, the host
   * generates one. Production traffic over WS always supplies it; the unit
   * tests omit it (the host's `generateChatId` hook produces deterministic
   * ids in those cases).
   */
  chatId?: string;
  /** Idempotency key for spawn — host dedupes (localId) within a window. */
  localId?: string;
  /**
   * Spawn into HIDDEN (spec/04 § Hidden) — a job whose action sets
   * `startHidden` (spec/08 ## Action). Defaults to the active list.
   */
  hidden?: boolean;
  /**
   * SDK `query()` model override (CLI `--model`). Persisted to in-memory chat
   * state and reused for every turn in this chat's host lifetime.
   */
  model?: string;
  /**
   * SDK `query()` permission mode for the new chat. Unset means no per-chat
   * override — the chat follows its host's default, floored at `'auto'`
   * (spec/02 § Permission mode).
   */
  permissionMode?: SdkPermissionMode;
  /**
   * The stored account this chat's turns start on (spec/10 § Backend
   * credentials — preferred account). The caller has already checked the host
   * holds it; fixed for the chat's life.
   */
  preferredAccountId?: string;
  /**
   * Marks the new chat as a `patch_delegate` subagent of `parentChatId`
   * rather than an ordinary chat (spec/06 § Cross-chat tools —
   * patch_delegate). Stamped onto `meta.subagent` and never cleared.
   */
  subagent?: { parentChatId: string; label: string; disallowedTools?: string[] };
  /**
   * The chat whose `patch_spawn` is creating this one. Stamped onto
   * `meta.spawnedByChatId` and announced as `parentChatId` on `chat.spawned`.
   */
  spawnedByChatId?: string;
}

/**
 * Backoff ladder for retrying a turn that died on a generic SDK error, in ms.
 * Its length IS the retry ceiling.
 */
const SDK_RETRY_BACKOFF_MS = [10_000, 30_000, 90_000];
/** A credit wait longer than this, or with no known end, is reported as an error row. */
const LONG_CREDIT_WAIT_MS = 24 * 60 * 60 * 1000;

/** How often a turn held for a sleeping host asks whether it has woken. */
const WAKE_POLL_MS = 15_000;

/** Re-sends for a session the SDK aborted unasked: one resumed, one on a fresh session. */
const SESSION_ABORT_RESTARTS = 2;

/**
 * How old a failed turn may be and still be re-fired automatically.
 *
 * Retrying when the blocker clears is the point — a chat must not sit on
 * "you've hit your spend limit" forever. But a turn that failed days ago is
 * about a world that has moved on, so past this it stays errored and visible and
 * waits for a person.
 */
const STALE_RETRY_CUTOFF_MS = 6 * 60 * 60 * 1000;

export class FolderNotFoundError extends Error {
  constructor(folder: string) {
    super(`folder does not exist or is not a directory: ${folder}`);
    this.name = 'FolderNotFoundError';
  }
}

export class ChatNotFoundError extends Error {
  constructor(chatId: string) {
    super(`chat not found: ${chatId}`);
    this.name = 'ChatNotFoundError';
  }
}

/** `storeAttachment` was asked to store a file for a chat that doesn't exist. */
export class AttachmentChatNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentChatNotFoundError';
  }
}

/**
 * On-disk filename for a stored attachment: `<id>-<sanitized name>`. The id is a
 * server-minted ULID (unique + path-safe); the original name is sanitized to a
 * basename with separators/control chars neutralised so it can never traverse
 * out of the attachments dir. Deterministic so `resolveAttachmentPath` can
 * reconstruct the same path at send time.
 */
export function attachmentFileName(id: string, name: string): string {
  /* v8 ignore next -- String.split() always returns >=1 element, so .pop() is never undefined; the `?? name` fallback is unreachable defensive code. */
  const base = name.split(/[/\\]/).pop() ?? name;
  let safe = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_') || 'file';
  // A file name is at most 255 bytes, and `safe` is ASCII by now. Only a name too
  // long to store at all is shortened (keeping its extension), so every name that
  // has ever been stored still resolves to the same file.
  const room = 255 - id.length - 1;
  if (safe.length > room) {
    const ext = /\.[A-Za-z0-9]{1,16}$/.exec(safe)?.[0] ?? '';
    safe = safe.slice(0, room - ext.length) + ext;
  }
  return `${id}-${safe}`;
}

/**
 * Header line that opens the attachment block folded into a user turn's prompt
 * (spec/14 & spec/15 § Composer). Kept human-readable so Claude reads the files
 * by path, but STABLE + host-parseable (see `parseAttachmentBlock`) so the
 * host can lift the refs back out on replay and RE-EMIT them structurally —
 * the block is never shown as literal transcript text (spec/14 § Composer —
 * attachments "render inline in the stream", never as a raw marker).
 */
const ATTACHMENT_BLOCK_HEADER = '[Attachments]';

/**
 * The inline line a restart-interrupted turn leaves in the history, before the
 * host's automated re-send. Hosts before 2026-11-05 wrote the legacy text on
 * the same re-send, which the record import recognises so those chats show the same way.
 */
const RESTART_INTERRUPTION_MARKER = 'Turn interrupted by restart';
const LEGACY_RESTART_INTERRUPTION_MARKER =
  'Host restarted — the running turn was cut off and has been re-sent';

/**
 * A chat written before restarts stopped folding: the host's re-send
 * after a restart carried `retryOfSeq`, which surfaces fold into the original
 * bubble behind a pager. A re-send that follows the restart marker is drawn as
 * its own message instead, and the marker's legacy text is rewritten, so an
 * old chat shows the same history a new one does.
 */
export function restartResendAsOwnMessage<E extends { type: string }>(
  ev: E,
  state: { afterMarker: boolean },
): E {
  if (ev.type !== 'chat.message') return ev;
  const msg = ev as unknown as { role: string; content: string; retryOfSeq?: number };
  if (msg.role === 'system') {
    if (msg.content === LEGACY_RESTART_INTERRUPTION_MARKER) {
      state.afterMarker = true;
      return { ...ev, content: RESTART_INTERRUPTION_MARKER } as E;
    }
    // Any other message between the marker and a user message means the
    // automated re-send never landed, so a later retry is a genuine one.
    state.afterMarker = msg.content === RESTART_INTERRUPTION_MARKER;
    return ev;
  }
  const directlyAfterMarker = state.afterMarker;
  state.afterMarker = false;
  if (msg.role !== 'user' || !directlyAfterMarker) return ev;
  if (msg.retryOfSeq === undefined) return ev;
  const { retryOfSeq: _folded, ...own } = msg;
  return own as unknown as E;
}

/** Total attempts `maybeGenerateTitle` makes before leaving a chat unnamed. */
const TITLE_GEN_ATTEMPTS = 5;

/** Delay before the first retry in `maybeGenerateTitle`; doubles each attempt, so a host that is briefly saturated (a deploy restart) gets time to recover. */
const TITLE_GEN_RETRY_DELAY_MS = 3_000;

/**
 * What Continue sends when a turn was cut off (spec/12 § Continue). An ordinary
 * message in the chat, visible to the user and the agent alike: nothing is added
 * to the turn unseen, and the cut-off turn's own text is not re-sent. It runs on
 * the provider's own saved session where the provider declares `resume`, so the
 * agent carries on with its memory of the cut-off turn. No adapter can carry on
 * a cut-off turn without a new message, so every chat takes this one.
 */
export const CONTINUE_MESSAGE = 'Carry on from where you were cut off.';

/** Why an owed turn is being sent again, in the words its continue message uses. */
export type OwedTurnCause = 'limit' | 'restart' | 'error' | 'sleep' | 'abort' | 'account';

const OWED_TURN_CAUSE_TEXT: Record<OwedTurnCause, string> = {
  limit: 'a usage limit',
  restart: 'a restart',
  error: 'an error',
  sleep: 'the host going to sleep',
  abort: 'its session stopping',
  account: 'an account running out of credit',
};

/**
 * What an owed turn sends when the provider already holds its prompt (spec/12
 * § A turn is owed until it settles, plan decision 22): an ordinary visible
 * message, never the prompt again.
 */
export function continueOwedTurnMessage(cause: OwedTurnCause, deliveredTail?: string): string {
  const base = `Continue — the last turn was cut off by ${OWED_TURN_CAUSE_TEXT[cause]}.`;
  if (deliveredTail === undefined) return base;
  // The agent's own transcript can hold more than the user was shown; what
  // the user actually received is the only reliable place to resume from.
  return `${base} The user only received your reply up to: "…${deliveredTail}". Continue from that point.`;
}

/** How much of the delivered reply's end an owed-turn continue quotes. */
const DELIVERED_TAIL_CHARS = 200;

/** Longest stretch of one message a handover note carries. */
const MANAGER_HANDOVER_MESSAGE_CHARS = 4_000;

/** The window a special thread is bounded to when no `managerContextWindow` is set. */
const DEFAULT_CONTEXT_WINDOW = 80;

/**
 * How many messages a fresh special-thread session is handed (spec/06 §
 * Bounded context): half the window, so the next trim is half a window away
 * and the prompt stays cacheable in between.
 */
export function carriedMessages(window: number): number {
  return Math.max(1, Math.floor(window / 2));
}

/** `1 message`, `2 messages`. */
function carriedWords(n: number): string {
  return `${n} message${n === 1 ? '' : 's'}`;
}

/** A batch interval as the finished-chats line says it. */
function intervalWords(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'day' : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? 'hour' : `${minutes / 60} hours`;
  return `${minutes} min`;
}

/**
 * The plain line after a finished-chats delivery's notes (spec/06 §
 * Finished chats): the chat by name for one, a count otherwise, and the
 * interval when it was a batch.
 */
/** A finished chat's name, or its folder's last part when it has none. */
function chatLabel(chat: { name: string; folder: string }): string {
  return chat.name.trim() || basename(chat.folder) || chat.folder;
}

export function finishedLine(
  chats: readonly { name: string; folder: string }[],
  windowMinutes?: number,
): string {
  const within = windowMinutes !== undefined ? ` in the last ${intervalWords(windowMinutes)}` : '';
  if (chats.length === 1) {
    const only = chats[0]!;
    return `${chatLabel(only)} finished${within}.`;
  }
  return `${chats.length} chats finished${within}.`;
}

/**
 * spec/04 § Goals — check-in. A goal set without a check-in cadence gets this
 * one; passing `checkInEvery: null` opts out. Time-based, because a chat held
 * up by a long-running watcher takes no turns, so a turn count never trips.
 */
export const DEFAULT_GOAL_CHECK_IN: ReminderEvery = { unit: 'minutes', n: 120 };

/** What surrounds a goal (spec/04 § Goals): the goals after it and its two cadences. */
export interface GoalPlan {
  then?: string[];
  remindEvery?: ReminderEvery | null;
  checkInEvery?: ReminderEvery | null;
}

/**
 * The run of a turn refused before it started because every account it may use
 * is already known to have no credit (spec/10 § Limits), a Bedrock cap among
 * them (§ Spending caps): it asks no model and fails as a limit the provider
 * stated, with the reset where one is known, so the turn takes the same limit
 * path as one the provider refused.
 */
// eslint-disable-next-line require-yield
async function* refusedRun(refusal: {
  reason: string;
  resetsAt?: number;
  kind?: 'limit' | 'out';
  rateLimitType?: string;
}): AsyncGenerator<SdkEnvelope> {
  throw new TurnFailedError(
    refusal.reason,
    refusal.kind === 'out'
      ? { kind: 'billing_error', status: 'rejected' }
      : {
          kind: 'rate_limit',
          status: 'rejected',
          ...(refusal.rateLimitType !== undefined ? { rateLimitType: refusal.rateLimitType } : {}),
          ...(refusal.resetsAt !== undefined ? { resetsAt: refusal.resetsAt } : {}),
        },
  );
}

function sameQueue(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((g, i) => g === b[i]);
}

function sameEvery(a: ReminderEvery | null, b: ReminderEvery | null): boolean {
  return a === b || (a !== null && b !== null && a.unit === b.unit && a.n === b.n);
}

/**
 * Folded into a voice hand-off's turn: the request was spoken to the call's fast voice
 * and relayed here, and the answer is read aloud to the person on the call.
 */
export const VOICE_HANDOFF_REMINDER = noteBlock(
  'Voice hand-off',
  "This turn is a request spoken on a voice call and relayed to you by the call's voice. " +
    'Do exactly what it asks and nothing more: do not resume, continue or report on any other ' +
    'work you have in progress, and do not start anything else. Reply in a sentence or two that ' +
    'reads well aloud, with no formatting. If it asks about something you are mid-way through, ' +
    'say where it stands.',
);

/** A spoken message's `[voice • …]` / `[voice hand-off • …]` tag, removed. */
export function stripVoiceTag(text: string): string {
  return text.replace(/^\[voice(?: hand-off)?(?: •[^\]]*)?\]\s*/, '');
}

/** One appended attachment line: `- <kind>: <abs path> (<display name>)`. */
/** What a Claude Code `result` message says the turn cost, for its `turn.end`. */
function resultUsage(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (r['type'] !== 'result') return undefined;
  const usage = r['usage'];
  const out: Record<string, unknown> = {};
  if (typeof usage === 'object' && usage !== null) Object.assign(out, usage);
  if (typeof r['total_cost_usd'] === 'number') out['totalCostUsd'] = r['total_cost_usd'];
  if (typeof r['duration_ms'] === 'number') out['durationMs'] = r['duration_ms'];
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The Claude Code `uuid` a raw SDK message or transcript entry carries. */
function rawUuid(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const uuid = (raw as Record<string, unknown>)['uuid'];
  return typeof uuid === 'string' ? uuid : undefined;
}

/** A wire event the history log stores whole (spec/04 § History). */
function isLoggedEvent(ev: WireEvent): ev is LoggedEvent {
  return LOGGED_EVENT_TYPES.has(ev.type as LoggedEvent['type']);
}

/** The event as history keeps it: routing to one surface is not part of it. */
function stripSurfaceId(ev: LoggedEvent): LoggedEvent {
  if (!('forSurfaceId' in ev)) return ev;
  const { forSurfaceId: _drop, ...rest } = ev;
  void _drop;
  return rest as LoggedEvent;
}

function attachmentLine(kind: AttachmentKind, path: string, name: string): string {
  return `- ${kind}: ${path} (${name})`;
}

/**
 * Per-chat manifest of every attachment ever stored for the chat, keyed by ref
 * id, persisted at `~/.patch/attachments/<folder>/manifest.json`. Written by
 * `storeAttachment` BEFORE the turn is sent, so it always predates the turn's
 * JSONL. On replay the host reads it to reconstruct the full `AttachmentRef`
 * (crucially the `mimeType`, which the prompt block doesn't carry) for each id
 * parsed out of the persisted `[Attachments]` block. NO FALLBACK: a ref with no
 * manifest entry is reconstructed from the parsed line so replay still renders
 * it (a manifest read failure never silently drops the attachment).
 */
type AttachmentManifest = Record<string, AttachmentRef>;

function manifestPathFor(attachDir: string): string {
  return join(attachDir, 'manifest.json');
}

function readManifest(attachDir: string): AttachmentManifest {
  const path = manifestPathFor(attachDir);
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (typeof parsed === 'object' && parsed !== null) return parsed as AttachmentManifest;
  } catch {
    // A corrupt manifest is not fatal to replay — treat as empty and let the
    // block parser reconstruct refs from the line itself.
    return {};
  }
  return {};
}

function writeManifestEntry(dir: string, ref: AttachmentRef): void {
  mkdirSync(dir, { recursive: true });
  const manifest = readManifest(dir);
  manifest[ref.id] = ref;
  writeFileSync(manifestPathFor(dir), JSON.stringify(manifest), 'utf8');
}

/** The inverse of `writeManifestEntry` (spec/14 & spec/15 §
 *  Composer → Attachments): a draft attachment removed before it was ever
 *  sent must not leave a manifest entry a later replay could reconstruct a
 *  ref for, pointing at bytes `deleteAttachment` is about to remove. A
 *  missing entry is a harmless no-op — nothing to reconcile. */
function removeManifestEntry(attachDir: string, id: string): void {
  const manifest = readManifest(attachDir);
  if (!(id in manifest)) return;
  delete manifest[id];
  writeFileSync(manifestPathFor(attachDir), JSON.stringify(manifest), 'utf8');
}

/**
 * Extract the attachment ids + parsed shape out of a persisted user message's
 * appended `[Attachments]` block, and return the message text with the block
 * stripped. Returns `null` when there is no block (a plain text turn), so the
 * caller leaves the message untouched. The block is always appended as the
 * suffix `\n\n[Attachments]\n<lines>` (or the whole message when text-only), so
 * we anchor on the LAST header occurrence.
 */
function parseAttachmentBlock(content: string): {
  text: string;
  parsed: { id: string; name: string; kind: AttachmentKind }[];
} | null {
  const idx = content.lastIndexOf(`${ATTACHMENT_BLOCK_HEADER}\n`);
  if (idx < 0) return null;
  const body = content.slice(idx + ATTACHMENT_BLOCK_HEADER.length + 1);
  // The trailing `(<name>)` is the DISPLAY filename, which can itself contain
  // parentheses — duplicate-download / screenshot naming produces `photo
  // (1).jpg`, `Screenshot (2).png`, etc. An `[^)]*` name group rejects those,
  // making the whole line un-parseable → the block leaked into the bubble as
  // raw text and the image VANISHED on replay (patch/todo.md — "image being
  // passed along properly"). `(.*)` tolerates a `)` in the name; the attachment
  // id is taken from the sanitized path basename (never a space or paren — see
  // `attachmentFileName`), so the path group ends at the first space after
  // its last separator — a greedy `(.+)` would swallow `photo ` out of
  // `(photo (1).jpg)` and leave a manifest-less chat naming it `1).jpg`.
  const lineRe = /^- (image|file): (.+[/\\][^\s/\\]+) \((.*)\)$/;
  const parsed: { id: string; name: string; kind: AttachmentKind }[] = [];
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const m = lineRe.exec(line);
    if (!m) return null; // Not our block after all — leave the message intact.
    const kind = m[1] as AttachmentKind;
    /* v8 ignore next -- `m[2]` is the mandatory `(.+)` group; once the regex has matched, it is always a defined (>=1 char) string, so the `?? ''` fallback is unreachable defensive code. */
    const path = m[2] ?? '';
    /* v8 ignore next -- `m[3]` is the `(.*)` group; a successful match always defines it (possibly as ''), so the `?? ''` fallback is unreachable defensive code. */
    const name = m[3] ?? '';
    /* v8 ignore next -- `path` is non-empty (see above), so String.split() always returns >=1 element and .pop() is never undefined; the `?? ''` fallback is unreachable defensive code. */
    const fileName = (path.split(/[/\\]/).pop() ?? '').trim();
    /* v8 ignore next -- String.split() on any string (including '') always returns >=1 element, so `[0]` is never undefined; the `?? ''` fallback is unreachable defensive code. */
    const id = fileName.split('-')[0] ?? '';
    if (id.length === 0) return null;
    parsed.push({ id, name, kind });
  }
  if (parsed.length === 0) return null;
  // Strip the block (and the blank-line separator before it, if any).
  let text = content.slice(0, idx);
  text = text.replace(/\n+$/, '');
  return { text, parsed };
}

/**
 * Sentinel seq for control-path `chat.error` events emitted when no chat
 * context exists (F4). Negative so a surface's replay logic — which only ever
 * sees `seq >= 0` for real persisted stream events — won't mistake it for a
 * gap-fill or reuse it. See `allocErrorSeq`.
 *
 * Single source of truth lives in `@patch/wire` (the wire `ChatErrorEvent.seq`
 * schema admits this exact sentinel); re-exported here for daemon-local use.
 */
/** What releases a paused chat, as surfaces are told it (`chat.state.limitNext`). */
type LimitNext = NonNullable<ChatStateEvent['limitNext']>;

export { OUT_OF_BAND_SEQ } from '@patch/wire';
import {
  HARNESS_PERMISSION_MODES,
  OUT_OF_BAND_SEQ,
  formatAgentReturn,
  isGroupableToolCall,
} from '@patch/wire';
import { ChatLog, HistoryWriteError } from './chatLog.js';
import { readTrack, readTrackRecords } from './readTrack.js';
import type { StartFacts, StartMessage } from './audio/voiceAgent.js';
import { recordEntries, turnBoundaryOf } from './recordEntries.js';
import {
  ChatMoveError,
  setAsideMovedChat,
  type ChatMovePaths,
  attachmentsDirFor,
} from './chatMove.js';
import { cutAt } from './textClean.js';
import { endAfterResult } from './endAfterResult.js';
import { untilAborted } from './untilAborted.js';
import { withLimitStall } from './limitStall.js';
import { RepeatFailureGuard, type RepeatTrip } from './repeatFailureGuard.js';

/**
 * Hard cap on events returned by a single `patch_history` page. A caller
 * requesting more is CLAMPED to this (never rejected) — mirrors the job-runs
 * 200 cap. Enforced here as the single source of truth.
 */
export const HISTORY_PAGE_HARD_CAP = 200;

/**
 * setTimeout's signed-32-bit ms ceiling (~24.8 days). A snooze longer than this
 * (a custom "in two months") re-arms in chunks rather than firing immediately,
 * which is what a raw overflowing delay would do.
 */
const MAX_SNOOZE_TIMEOUT_MS = 2_147_483_000;
/** How often the wall-clock sweep checks for lapsed snoozes. */
const SNOOZE_SWEEP_MS = 30_000;
/** "Until done" (spec/04 § Snooze): how long a stranded goal waits before the chat comes back. */
const SNOOZE_STRANDED_GRACE_MS = 2 * 60_000;
/** "Until done": the longest a snooze held by a goal lasts, so a watch that never fires cannot hold a chat for ever. */
const SNOOZE_UNTIL_DONE_LIMIT_MS = 24 * 60 * 60_000;
/** How often a limit that was held off (waiting on an outside party) looks again. */
const SNOOZE_LIMIT_RECHECK_MS = 60 * 60_000;
/** A queued message waits this long behind an unreturned tool call before the turn is interrupted. */
const QUEUED_STALL_MS = 180_000;
/** How often queued messages are checked against {@link QUEUED_STALL_MS}. */
const QUEUED_STALL_SWEEP_MS = 15_000;
/** How often unsettled subagents are checked for a dead session. */
const DELEGATE_ORPHAN_SWEEP_MS = 60_000;
/** How often a live subagent's last-activity time is restated to its parent's surfaces. */
const DELEGATE_ACTIVITY_REFRESH_MS = 15_000;

/** The agent's built-in question tool (spec/02 § Questions are not approvals). */
const ASK_USER_QUESTION = 'AskUserQuestion';

/**
 * Tools whose completed `tool_result` means a file changed on disk — the
 * trigger for invalidating the file-listing caches (git-dirty.ts,
 * files-recursive.ts). `computeEditInfo` below recognizes the same three for
 * the permission-card diff.
 */
const FILE_EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);

/**
 * What the agent is told when a question expires. NOT a refusal.
 *
 * A FUNCTION of the window, not a constant, because the window is a per-host
 * setting (spec/02 § Questions are not approvals) — a fixed "after 30 minutes"
 * in the text would be a lie the moment the setting moved off its default, and
 * it is a lie told to the AGENT, which is the one reader with no other way to
 * find out what actually happened.
 */
export function questionExpiredMessage(
  seconds: number,
  template: string = DEFAULT_QUESTION_EXPIRED_PROMPT,
): string {
  return template.replaceAll('{seconds}', String(seconds));
}

/**
 * How long an unanswered TOOL APPROVAL holds the turn open before it expires
 * (`armAnswerExpiry`).
 *
 * This used to be "forever", on the reasoning that an approval left waiting is
 * a turn paused on purpose. That holds for a chat someone is sitting in front
 * of and fails for every job fire: `bypassPermissions` does NOT stop the SDK
 * escalating its own safety checks through `canUseTool` (sdkBackend.ts
 * § onPermissionRequest), so an unattended worker can be handed an approval
 * card nobody will ever see. One was — an `app-update` worker built its
 * feature, committed it, then parked on an `rm -rf` cleanup and never pushed,
 * and nothing downstream noticed, because a wedged chat frees its queue slot
 * and looks idle rather than failed.
 *
 * Longer than a question's window: someone who IS there is likelier to want to
 * approve a tool call than to answer a question, so the benefit of the doubt is
 * worth more minutes. Short enough that a wedged job heals inside the 4-hourly
 * catchup pass that would otherwise have to notice it.
 */
export const APPROVAL_ANSWER_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * What the agent is told when `auto` mode's classifier gave up on a Bash call
 * and handed it to a human (spec/02 § Permission mode). A refusal, immediately,
 * rather than a card in a chat nobody is watching.
 */
export const AUTO_BASH_DENIED_MESSAGE =
  'Not run: auto mode could not approve this Bash command and nobody is available to decide. It was denied, not approved. Do not retry the same call blind. Carry on without it where the work does not depend on it, and say plainly in your report that it was skipped.';

/**
 * The auto-mode denial with the classifier's own reason appended when the SDK
 * gave one, so the transcript shows why the call was refused, not only that it was.
 */
export function autoBashDeniedMessage(reason?: string): string {
  const r = reason?.trim();
  return r ? `${AUTO_BASH_DENIED_MESSAGE}\n\nClassifier response: ${r}` : AUTO_BASH_DENIED_MESSAGE;
}

/** Appended to a `patch_agent` child's system prompt: its final reply already reaches the parent. */
export const SUBAGENT_REPLY_INSTRUCTION =
  'Your final reply is delivered to the chat that started you automatically.';

/** What a `patch_agent` child is told when it needs a decision: its parent makes those, not the user. */
export const SUBAGENT_PERMISSION_DENIED_MESSAGE =
  'Not run: you are a subagent and nobody is available to approve or answer this. It was denied, not approved. Do not retry the same call blind. Carry on without it where the work does not depend on it, and say plainly in your final reply what you needed and why, so your parent can decide.';

/** What the agent is told when a tool approval expires. NOT a refusal. */
export const APPROVAL_EXPIRED_MESSAGE =
  'Not approved: the approval request timed out after 60 minutes without an answer. The user did not refuse — nobody saw it, and this chat may be unattended. Do not retry the same call blind. Carry on without it where the work does not depend on it, and say plainly in your report that it was skipped.';

/**
 * What the agent is told when a question is superseded by the user typing a
 * message instead of answering it (spec/02 § Questions are not approvals).
 * NOT a refusal, and not a timeout: the answer IS there, in the turn that runs
 * next, so the agent is pointed at it rather than left to guess.
 */
export const QUESTION_SUPERSEDED_MESSAGE =
  'No answer through this tool: the user replied with a message instead of picking an option. That message is the next user turn in this conversation — read it and take it as the answer. Do not assume any of the options you offered, and do not ask the same question again.';

/**
 * What the agent is told when the user stops the turn while a permission
 * request is still on screen (spec/04 § Message queueing). NOT a refusal of the
 * specific call: the whole turn is being ended, and the tool just happened to
 * be what it was paused on.
 */
export const PERMISSION_STOPPED_MESSAGE =
  'Not approved: the user stopped this turn while the request was still outstanding. They did not refuse the call itself — the turn is over. Stop work here; do not retry it or start anything else.';

/**
 * What the agent is told when the user presses Cancel on an `AskUserQuestion`
 * card directly, rather than superseding it with a message (`QUESTION_SUPERSEDED_MESSAGE`),
 * letting it expire (`questionExpiredMessage`), or stopping the whole turn
 * (`PERMISSION_STOPPED_MESSAGE`). Left unset, this deny falls through to
 * `sdkBackend.ts`'s generic `'Permission denied by user'`, which reads to the
 * agent as the user refusing the plan behind the question — so it stops
 * entirely, on a card that only meant "I'm not answering that". Dismissing a
 * question is not the same act as stopping a turn: the turn is still live, and
 * the agent should keep going on whatever it can decide for itself. It should
 * only come back and ask again — or stop — for the cases a question exists
 * for in the first place: an ambiguity it genuinely cannot resolve alone, or a
 * next step that is destructive, irreversible, costs money, or otherwise
 * reaches outside the chat into the real world.
 */
export const QUESTION_CANCELLED_MESSAGE =
  'No answer: the user cancelled this question without picking an option. This is not a refusal of your plan — they are declining to answer, not telling you to stop. Continue the turn and use your own judgement on anything you can decide yourself. Only stop and come back to them if what is next is genuinely something only they can resolve: an ambiguity you cannot settle any other way, or a step that is destructive, irreversible, spends money, or otherwise affects the real world.';

/**
 * What a `chat.input` frame asks the runner to do. One place, so a message that
 * arrives as a frame and one the server hands over at a tool boundary become
 * the same turn.
 */
export function chatInputToSendOptions(event: ChatInputEvent): SendInputOptions {
  const voicePrefix = voicePrefixForSource(event.source);
  return {
    chatId: event.chatId,
    message: event.message,
    localId: event.localId,
    ...(voicePrefix !== undefined ? { voicePrefix } : {}),
    // spec/14 & spec/15 § Composer — attachments ride the chat.input; the host
    // resolves each ref to its stored path and folds it into the turn.
    ...(event.attachments !== undefined ? { attachments: event.attachments } : {}),
    // patch/todo.md — per-chat Tools panel OFF set rides the chat.input so a
    // disabled tool is removed from the model's context for the turn.
    ...(event.disabledTools !== undefined ? { disabledTools: event.disabledTools } : {}),
    // spec/04 § Hidden — neither a person's message nor a job's fire takes a chat
    // out of Hidden. spec/14 § Job trigger turn — the SAME signal also
    // flags the turn itself as transcript furniture rather than a user bubble.
    // A Pad's delivery is system input too (not typed), but the user's own Send
    // started it, so it still counts as the user's activity.
    ...(event.source?.kind === 'job' || event.source?.kind === 'pad' ? { jobTrigger: true } : {}),
    // A `host` origin is an agent's CLI send-to, not a person: it must not
    // move the chat up the sidebar (spec/14 § Sidebar ordering).
    ...(event.source?.kind === 'job' || event.origin === 'machine' ? {} : { fromUser: true }),
    ...(event.origin === 'machine' ? { origin: 'machine' as const } : {}),
    // spec/04 § Branching — address a specific branch; absent means the active one.
    ...(event.branchId !== undefined ? { branchId: event.branchId } : {}),
    // spec/12 § Retry in place — a person re-running a turn folds into its bubble.
    ...(event.retryOfSeq !== undefined ? { retryOfSeq: event.retryOfSeq } : {}),
    // spec/04 § Message queueing — "Send, wait until agent finished".
    ...(event.afterTurn ? { afterTurn: true } : {}),
  };
}

export interface SendInputOptions {
  chatId: string;
  message: string;
  /** Idempotency key (chatId, localId). */
  localId: string;
  voicePrefix?: string;
  /**
   * Composer attachments (spec/14 & spec/15 § Composer). Refs only — the bytes
   * were already stored under the chat's dir by `storeAttachment` (the server
   * round-trips the upload over `patch.attachment.store_*` before the surface
   * sends this turn). The host resolves each ref to its on-disk path and folds
   * the paths into the prompt so Claude reads the files. NO FALLBACK: a ref with
   * no file on disk fails the turn loudly.
   */
  attachments?: AttachmentRef[];
  /**
   * Tools the user switched OFF for this chat in the surface's Tools panel
   * (patch/todo.md — "turn them on and off"). Carried on every turn; the host
   * mirrors it onto chat state so it applies to this turn and any queued behind
   * it. Absent ⇒ the OFF set is cleared (all tools back on).
   */
  disabledTools?: string[];
  /**
   * Run this turn as the first turn of a FORKED session (spec/04 § Branching).
   * Set only by `forkChat`; carried through the queue so a fork that lands
   * behind a running turn still forks when IT runs, never earlier and never on
   * some other turn.
   */
  fork?: ForkRun;
  /**
   * Who started this turn (spec/09 § Whose turn it was). Omitted means `user` —
   * which is what every surface composer and voice turn is, so
   * only the host's own self-started turns (a self-wake firing, the todo list
   * advancing) and an agent's `patch_send_to` have to say anything.
   *
   * It decides whether the turn SETTLING raises a chat-completion notification,
   * and nothing else: a `host` turn runs exactly like a `user` one.
   */
  origin?: TurnOrigin;
  /**
   * A person sent this — a surface composer, a voice turn, a fork or side
   * message — rather than a job fire, an agent, or the host itself (spec/04
   * § Hidden). A person's message does NOT take a chat out of Hidden. Separate
   * from `origin`, which is about the completion doorbell: a job's fire is a
   * `user` turn there (spec/09 § Whose turn it was) but not a person here.
   */
  fromUser?: boolean;
  /**
   * Another agent wrote this via `patch_send_to`. Like a person's message it
   * brings the chat back to the main list — out of Hidden, out of a snooze, out
   * of Archived — because a chat that has been written to should be seen
   * (spec/04 § Hidden). Unlike `fromUser` it makes no claim that a person sent it.
   */
  fromAgent?: boolean;
  /**
   * This turn is a job's own fire into the chat (spec/08 § Action — a
   * `continue`/`message` action's fire into an EXISTING chat), not something
   * the user typed. Set only by the server's job dispatcher via
   * `chat.input.source.kind === 'job'` (index.ts). Rides onto the persisted
   * user `chat.message` as `jobTrigger` so a surface renders it as transcript
   * furniture (spec/14 § Job trigger turn) instead of a user bubble, whichever
   * turn of the chat it lands on — unlike `fromUser`, which only ever decides
   * Hidden membership.
   */
  jobTrigger?: boolean;
  /**
   * This turn is a `block` resubmit the host fired because an
   * `agent_response` hook asked the agent to redo its answer
   * (`handleHookAgentResponseOutcome`, spec/20-hooks.md § On the agent's
   * response). Rides onto the persisted `chat.message` as `hookTrigger` so a
   * surface renders it as the same quiet transcript furniture as a job
   * trigger turn. Never set by a surface — only the host's own
   * `handleHookAgentResponseOutcome`.
   */
  hookTrigger?: HookTriggerInfo;
  /**
   * This turn is a `not_met` resubmit the host fired because the chat's goal
   * evaluator judged the condition not yet satisfied (spec/04 § Goals —
   * `maybeEvaluateGoal`). Rides onto the persisted `chat.message` as
   * `goalTrigger` so a surface renders it as the same quiet transcript
   * furniture as a hook's `block` resubmit. Never set by a surface — only the
   * host's own `maybeEvaluateGoal`.
   */
  goalTrigger?: GoalTriggerInfo;
  /**
   * Hold this message until the running turn has finished, instead of handing
   * it over at the next tool boundary ("Send, wait until agent finished").
   * Behind an idle chat it changes nothing: the turn starts at once.
   */
  afterTurn?: boolean;
  /**
   * This turn has ALREADY been drawn as a user bubble once and is being re-sent
   * by the host on the user's behalf — a restart resume, or a rung of the
   * SDK-error ladder (spec/12 § A turn is owed until it settles). The value is
   * the seq of the ORIGINAL user message, which rides out on this attempt's
   * `chat.message` as `retryOfSeq` so the surfaces fold it into the bubble
   * already on screen instead of drawing the same message again.
   *
   * Set by the host's own re-send paths, and by a surface's Retry on a turn
   * (`chat.input.retryOfSeq`, spec/12 § Retry in place). A user retyping the
   * same thing is still a new turn, not an attempt at an old one.
   */
  retryOfSeq?: number;
  /**
   * The turn's message is ALREADY in the record at this seq and the provider
   * never received it (plan decision 22, `owedTurnInput`): it is delivered to
   * the provider now without writing it again, so the chat shows it once and
   * the existing entry is the one the model answers.
   */
  deliverDrawn?: number;
  /**
   * The host is re-sending a turn it accepted under this SAME `localId`
   * before a restart (`resumeInterruptedTurns`). The chat's accepted localIds
   * outlive the process (they are in its history log), so without this the
   * duplicate guard would take the re-send for a surface redelivery and drop
   * it. Never set by a surface.
   */
  redeliver?: boolean;
  /**
   * Address this input at a specific branch (spec/04 § Branching). Absent
   * means the chat's active branch — today's behaviour, unchanged. Naming a
   * non-active branch routes to `sendToBranch`'s own independent pump.
   */
  branchId?: string;
}

/** {@link SendInputOptions.hookTrigger} — mirrors the wire's `ChatMessageEvent.hookTrigger`. */
export interface HookTriggerInfo {
  hooks: Array<{ hookId: string; hookName: string }>;
}

/** {@link SendInputOptions.goalTrigger} — mirrors the wire's `ChatMessageEvent.goalTrigger`. */
export interface GoalTriggerInfo {
  reason: string;
}

/** The fork point a forked turn resumes its parent session at (spec/04 § Branching). */
export interface ForkRun {
  throughNativeId: string | null;
  /**
   * The session the fork resumes: the one the kept entry's `nativeRef` names.
   * A provider may give a forked session's messages new ids, so an entry a
   * branch inherited is forked from the session that wrote it. Absent: the
   * branch's own session.
   */
  fromSessionId?: string;
}

/** Metadata for a stored attachment (spec § Composer). */
export interface StoredAttachment {
  path: string;
}

/**
 * One persisted track of a chat's branch graph (spec/04 § Branching). Same
 * shape as the wire `ChatBranch` plus the daemon-internal `sessionId` — the
 * Claude session backing that track, which never leaves the host.
 */
type PersistedBranch = NonNullable<ChatMeta['branches']>[number];

/**
 * A turn the chat still owes the agent, as persisted to meta.json's
 * `pendingTurns`. `localId` is optional here (unlike {@link QueuedTurn}) because
 * a daemon-originated turn — a spawn's opening prompt, a self-wake — has none.
 */
type PendingTurn = NonNullable<ChatMeta['pendingTurns']>[number];

/** A user turn parked in a chat's queue (spec/04 ## Message queueing). */
interface QueuedTurn {
  message: string;
  /** When it joined the queue, for the stalled-tool check. */
  queuedAt: number;
  /** The originating `chat.input.localId` — keys chat.queued/dequeued/unqueue. */
  localId: string;
  /** Its `chat.queued` position, re-announced unchanged when the text is edited. */
  queueSeq: number;
  /** Set when this queued turn is a fork's first turn (spec/04 § Branching). */
  fork?: ForkRun;
  /**
   * Who started this turn (spec/09 § Whose turn it was). Carried through the
   * queue so a turn that lands behind a running one is still attributed to
   * whoever started IT — a user turn queued behind a wake tick is still the
   * user's, and vice versa.
   */
  origin?: TurnOrigin;
  /** {@link SendInputOptions.retryOfSeq} — carried through the queue with the turn. */
  retryOfSeq?: number;
  /** {@link SendInputOptions.jobTrigger} — carried through the queue with the turn. */
  jobTrigger?: boolean;
  /** {@link SendInputOptions.hookTrigger} — carried through the queue with the turn. */
  hookTrigger?: HookTriggerInfo;
  /** {@link SendInputOptions.goalTrigger} — carried through the queue with the turn. */
  goalTrigger?: GoalTriggerInfo;
  /** {@link SendInputOptions.afterTurn} — carried through the queue with the turn. */
  afterTurn?: boolean;
  /**
   * The text as the user typed it — what `chat.queued` announces, and the part
   * an edit replaces (spec/04 ## Message queueing § Edit).
   */
  text: string;
  /**
   * Rebuild the prompt around replacement typed text, keeping everything the
   * host folded around the original when it accepted the turn. Absent when
   * the typed text cannot be separated from the prompt, which makes the turn
   * uneditable.
   */
  compose?: (text: string) => string;
}

/**
 * A spawn named no model on a host that has never read a model catalogue
 * successfully (spec/04 § Spawn). NO FALLBACK: running it on a hard-coded model
 * id would silently pick a model nobody chose.
 */
export class NoModelCatalogueError extends Error {
  readonly code = 'no_model_catalogue' as const;
  /**
   * `reason` is supplied when the catalogue could not be READ just now (a model
   * change has to check the id against it — spec/04 § Model), as against the
   * spawn case, where the host has simply never read one. Both leave the
   * caller with no list to pick from, so they share a code, but the provider's
   * own complaint is worth carrying when there is one.
   */
  constructor(hostId: string, reason?: string) {
    super(
      reason === undefined
        ? `host ${hostId} has never read a model catalogue, so it has no last-used model; ` +
            `name a model on the spawn or connect the backend credential on that host`
        : `host ${hostId} could not read its model catalogue, so the model could not be ` +
            `checked: ${reason}`,
    );
    this.name = 'NoModelCatalogueError';
  }
}

/**
 * A model change named a model this host's catalogue does not offer (spec/04 §
 * Model). NO FALLBACK: the chat stays on the model it was already running,
 * rather than being rounded to a near match or dropped onto the host's
 * last-used model, either of which would run the next turn on a model the user
 * did not pick while the surface showed the one they did.
 */
export class UnknownModelError extends Error {
  readonly code = 'unknown_model' as const;
  constructor(hostId: string, model: string) {
    super(`host ${hostId} offers no model with id: ${model}`);
    this.name = 'UnknownModelError';
  }
}

/**
 * A `chat.model_request` named a model of another provider (spec/04 § Model,
 * § Provider switches). A chat keeps one provider for its life: a switch
 * starts a new chat linked to this one, drafted by the server. The chat stays
 * on the model it was on. The Manager and Speakers are the exception: they
 * change provider in place, on a fresh session (spec/06).
 */
export class ProviderSwitchNeedsNewChatError extends Error {
  readonly code = 'provider_switch_needs_new_chat' as const;
  constructor(chatId: string, from: string, to: string) {
    super(
      `chat ${chatId} runs on ${from}; ${to} is another provider, so switching starts a new linked chat`,
    );
    this.name = 'ProviderSwitchNeedsNewChatError';
  }
}

/**
 * A `chat.effort_request` landed on a chat whose current model is not on the
 * Claude backend (spec/04 § Effort). NO FALLBACK: Codex has no equivalent
 * option, so there is nothing to round the request to — the chat's effort is
 * left exactly as it was.
 */
/** Whether a starting turn holds chat state that only it can release. */
interface TurnStartGuard {
  held: boolean;
}

/**
 * A request for something the chat's provider does not declare (spec/02 §
 * Provider adapters). Features follow declared capability: the host refuses
 * rather than doing a lesser version of it.
 */
export class CapabilityUnsupportedError extends Error {
  readonly code = 'capability_unsupported' as const;
  constructor(
    readonly chatId: string,
    readonly capability: ProviderCapability,
  ) {
    super(`${CAPABILITY_ACTION[capability]} is not supported by this chat's provider`);
    this.name = 'CapabilityUnsupportedError';
  }
}

/** How each capability is named when a request for it is refused. */
const CAPABILITY_ACTION: Record<ProviderCapability, string> = {
  resume: 'resuming the session',
  editAtMessage: 'editing a message',
  rewind: 'rewinding the chat',
  branchAtTurn: 'a side thread',
  disableNativeTools: "switching off the provider's native tools",
  interrupt: 'interrupting a turn',
  steer: 'adding input to a running turn',
  systemPrompt: 'a system prompt',
};

export class EffortNotSupportedError extends Error {
  readonly code = 'effort_not_supported' as const;
  constructor(chatId: string, model: string | undefined) {
    super(`chat ${chatId} is on model ${model ?? '(none)'}, which has no effort levels`);
    this.name = 'EffortNotSupportedError';
  }
}

/**
 * Why a file-browser create / rename / delete was refused (spec/03 § Files —
 * `patch.file_op.response`). Every one of these reaches the user as itself;
 * none of them is recoverable by guessing at what was meant.
 */
export type FileOpCode =
  | 'chat_not_found'
  | 'path_escape'
  | 'not_found'
  | 'exists'
  | 'not_empty'
  | 'missing_target'
  | 'internal';

export type FileOpOutcome =
  | { ok: true; path: string }
  | { ok: false; code: FileOpCode; message: string };

class FileOpRejection extends Error {
  constructor(
    readonly code: FileOpCode,
    message: string,
  ) {
    super(message);
    this.name = 'FileOpRejection';
  }
}

function asFileOpRejection(err: unknown): { code: FileOpCode; message: string } {
  if (err instanceof FileOpRejection) return { code: err.code, message: err.message };
  // Anything else came off node:fs. Map the codes that are really the user's
  // answer, and sanitise the rest — an errno string carries the absolute host
  // path, which is not the surface's to know.
  const errno = (err as NodeJS.ErrnoException).code;
  if (errno === 'ENOENT') return { code: 'not_found', message: 'no such file or directory' };
  if (errno === 'EEXIST') return { code: 'exists', message: 'already exists' };
  if (errno === 'ENOTEMPTY') return { code: 'not_empty', message: 'directory is not empty' };
  return { code: 'internal', message: 'operation failed on disk' };
}

/**
 * Does `target` (already lexically inside `root`) reach outside it through a
 * symlink? Looks at the nearest part of the path that exists — the file itself,
 * else its closest existing ancestor — and checks where that REALLY lives. A
 * symlink that dangles counts as an escape: writing through it would create its
 * target, wherever that is.
 */
function escapesViaSymlink(root: string, target: string): boolean {
  let probe = target;
  while (probe !== root && probe.startsWith(root + sep)) {
    try {
      lstatSync(probe);
    } catch {
      probe = dirname(probe);
      continue;
    }
    let real: string;
    try {
      real = realpathSync(probe);
    } catch {
      return true;
    }
    return real !== root && !real.startsWith(root + sep);
  }
  return false;
}

/**
 * Resolve a chat-folder-relative path to an absolute one inside `root`, or
 * refuse. The same guard `writeFile` applies, plus the one it does not need:
 * a path whose nearest EXISTING ancestor is a symlink out of the folder is an
 * escape that lexical resolution alone cannot see, and delete/rename act on
 * what is already there rather than creating it.
 *
 * `root` itself is never a legal target — deleting or renaming the chat's own
 * folder from its file browser is not an operation this offers.
 */
function resolveInChatFolder(root: string, rel: string): string {
  if (rel.startsWith('/')) {
    throw new FileOpRejection('path_escape', 'path must be relative to the chat folder');
  }
  const target = pathResolve(join(root, rel));
  if (target === root || !target.startsWith(root + sep)) {
    throw new FileOpRejection('path_escape', 'path escapes chat folder');
  }
  let probe = dirname(target);
  while (probe !== root && probe.startsWith(root + sep) && !existsSync(probe)) {
    probe = dirname(probe);
  }
  if (!existsSync(probe)) {
    throw new FileOpRejection('not_found', `no such directory: ${dirname(rel)}`);
  }
  const realProbe = realpathSync(probe);
  if (realProbe !== root && !realProbe.startsWith(root + sep)) {
    throw new FileOpRejection('path_escape', 'path escapes chat folder');
  }
  return target;
}

/**
 * spec/14 § Document editor — the doc view/action RPCs' own error shape.
 * `path_escape`/`not_found` are raised by `resolveInChatFolder` itself (a
 * `FileOpRejection`, translated below); `conflict` is `DocConflictError`
 * (`docSidecar.ts`) — a suggestion whose `find` no longer uniquely matches.
 */
type DocErrorCode =
  | 'chat_not_found'
  | 'path_escape'
  | 'not_found'
  | 'conflict'
  | 'internal'
  // Word import/export (spec/14 § Document editor, step 3 of 3):
  | 'invalid'
  | 'browser_missing';
class DocActionRejection extends Error {
  constructor(
    readonly code: DocErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DocActionRejection';
  }
}
function asDocActionRejection(err: unknown): { code: DocErrorCode; message: string } {
  if (err instanceof DocActionRejection) return { code: err.code, message: err.message };
  if (err instanceof FileOpRejection) {
    const code = err.code === 'path_escape' || err.code === 'not_found' ? err.code : 'internal';
    return { code, message: err.message };
  }
  if (err instanceof DocConflictError) return { code: 'conflict', message: err.message };
  return { code: 'internal', message: err instanceof Error ? err.message : String(err) };
}

/** The directory a new path will land in must already exist — see `not_found`. */
function requireExistingParent(target: string, rel: string): void {
  const parent = dirname(target);
  if (!existsSync(parent) || !statSync(parent).isDirectory()) {
    throw new FileOpRejection(
      'not_found',
      `no such directory: ${dirname(rel) === '.' ? '/' : dirname(rel)}`,
    );
  }
}

/**
 * The four operations. Nothing here overwrites and nothing recurses: `create`
 * and `rename` refuse an occupied destination, and `delete` refuses a
 * directory with anything in it.
 */
function runFileOp(args: {
  op: 'create' | 'create_dir' | 'delete' | 'rename';
  root: string;
  target: string;
  rel: string;
  to?: string | undefined;
}): string {
  const { op, root, target, rel } = args;
  if (op === 'create') {
    requireExistingParent(target, rel);
    // `wx` is the race-free form of "only if it is not already there" — an
    // existsSync check leaves a window in which the file appears between the
    // look and the write, and the write would then blank it.
    writeFileSync(target, '', { encoding: 'utf8', mode: 0o644, flag: 'wx' });
    return rel;
  }
  if (op === 'create_dir') {
    requireExistingParent(target, rel);
    // Deliberately not recursive: a mistyped intermediate directory would
    // otherwise be created silently and the real one never made.
    mkdirSync(target);
    return rel;
  }
  if (op === 'delete') {
    const stat = lstatSync(target);
    if (stat.isDirectory()) {
      if (readdirSync(target).length > 0) {
        throw new FileOpRejection(
          'not_empty',
          `directory is not empty: ${rel} — delete its contents first`,
        );
      }
      rmdirSync(target);
      return rel;
    }
    unlinkSync(target);
    return rel;
  }
  const to = args.to;
  if (to === undefined) {
    throw new FileOpRejection('missing_target', 'rename needs a destination');
  }
  const dest = resolveInChatFolder(root, to);
  if (dest === target) return rel;
  const stat = lstatSync(target);
  requireExistingParent(dest, to);
  if (existsSync(dest)) {
    throw new FileOpRejection('exists', `already exists: ${to}`);
  }
  if (stat.isDirectory()) {
    renameSync(target, dest);
    return to;
  }
  // For a file, link+unlink rather than rename: POSIX `rename()` replaces an
  // existing destination file silently, so the existsSync above would be the
  // only thing standing between a rename and someone else's file. `link()`
  // fails with EEXIST instead, which closes that window.
  linkSync(target, dest);
  unlinkSync(target);
  return to;
}

/**
 * spec/20-hooks.md § On the agent's response — loop guard. After this many
 * CONSECUTIVE `block` resubmits on one chat with no genuine turn in between,
 * the host stops resubmitting and surfaces the chat instead, so a hook
 * cannot loop forever. Declared in code, not configurable — the point is a
 * hard ceiling a hook cannot talk its way past.
 */
const HOOK_BLOCK_LOOP_LIMIT = 3;

/**
 * Visible prefix on a `block`-resubmit turn (spec/20-hooks.md § On the
 * agent's response — "the row is visible and is what the agent receives, no
 * invisible injection"). Same idea as `TODO_PREFIX`'s `[todo]` marker: the
 * marker and the hook's own analysis/suggestion ARE the message, verbatim,
 * not a hidden wrapper around different visible text.
 */
const HOOK_BLOCK_PREFIX = '[hook: blocked]';

/**
 * One or more deferred `agent_response` hook notes — `advise` outcomes,
 * failed/timed-out hooks, or both — formatted as a note prepended to whichever
 * turn carries them (spec/20-hooks.md § On the agent's response — "passed to
 * the agent with its next turn"). Labelled "Hook advice", or "Hook failed" when
 * any failed, and recorded as its own `chat.note` entry like every other note,
 * so the row is exactly what the agent received. A failed hook is never
 * resubmitted (there is nothing to redo), but still draws this same visible
 * note rather than failing silently.
 */
function buildHookAdviceBlock(notes: HookAdviceNote[]): string {
  const lines = notes.map((n) => {
    if (n.failed) return `"${n.hookName}" failed to run: ${n.analysis}`;
    const suggestion = n.suggestion !== undefined ? `\nSuggestion: ${n.suggestion}` : '';
    return `"${n.hookName}": ${n.analysis}${suggestion}`;
  });
  const intro = notes.some((n) => n.failed)
    ? 'One or more agent_response hooks could not be run on your last reply (never resubmitted — nothing to redo):'
    : 'One or more agent_response hooks advised on your last reply (they did not block it):';
  return noteBlock(
    notes.some((n) => n.failed) ? 'Hook failed' : 'Hook advice',
    `${intro}\n\n${lines.join('\n\n')}`,
  );
}

/** The message a `block` resubmit sends — the hook's own analysis, verbatim. */
function buildHookBlockMessage(
  results: Array<{ hookName: string; analysis?: string; suggestion?: string }>,
): string {
  const lines = results.map((r) => {
    const suggestion = r.suggestion !== undefined ? `\nSuggestion: ${r.suggestion}` : '';
    return `"${r.hookName}": ${r.analysis ?? '(no analysis given)'}${suggestion}`;
  });
  return `${HOOK_BLOCK_PREFIX}\n${lines.join('\n\n')}`;
}

/**
 * spec/04 § Goals — how long to wait before re-checking whether a chat's
 * `patch_watch` tasks have finished, once evaluation has deferred to them.
 */
const GOAL_WATCH_POLL_MS = 15_000;

/** Visible prefix on a goal's `not_met` resubmit (mirrors `HOOK_BLOCK_PREFIX`). */
const GOAL_NOT_MET_PREFIX = '[goal: not met]';

/** The message a goal's `not_met` resubmit sends — the evaluator's own reason, verbatim. */
function buildGoalNotMetMessage(condition: string, reason: string): string {
  return `${GOAL_NOT_MET_PREFIX}\nGoal: ${condition}\n\n${reason}`;
}

/** Visible marker row for a goal that has just resolved (spec/04 § Goals). */
function buildGoalOutcomeMessage(outcome: 'met' | 'impossible', reason: string): string {
  return `[goal: ${outcome}]\n${reason}`;
}

const SETTLED_ECHO_CAP = 200;

/** spec/14 § Tool runs — a chat's open run of groupable calls, and its live narration state. */
interface ToolRunState {
  calls: Array<{
    callId: string;
    tool: string;
    args: unknown;
    failed?: boolean;
    outcome?: string;
  }>;
  /** A live narration is being generated for this run; at most one at a time. */
  narrating?: boolean;
  /** The run grew while `narrating`, so one more narration is owed when it lands. */
  narrationStale?: boolean;
  /** Set when the run closes, so a late live narration is dropped, not stamped over the final label. */
  closed?: boolean;
}

export class Daemon {
  readonly chatState: ChatStateMap;
  private readonly opts: Required<
    Pick<HostOptions, 'now' | 'generateChatId' | 'discoverMcpServers' | 'secrets'>
  > &
    Omit<HostOptions, 'now' | 'generateChatId' | 'discoverMcpServers' | 'secrets'>;

  /** Active AbortControllers for in-flight queries, keyed by chatId. */
  private readonly aborters = new Map<string, AbortController>();
  /**
   * A declared `question` ("needs you") is NOT cleared by the user sending a
   * message: the message may be a side remark. It is cleared when the turn that
   * message started settles WITHOUT re-declaring. chatId -> the declared
   * question pending when the user wrote (compared by identity, so a
   * re-declare is never mistaken for it).
   */
  private readonly questionPendingAtUserTurn = new Map<string, object>();
  /**
   * spec/04 ## Message queueing — per-chat FIFO of turns waiting behind the
   * in-flight turn (parity with Claude Code's type-ahead). Drained serially by
   * the pump in arrival order once the current turn finishes.
   */
  private readonly turnQueues = new Map<string, QueuedTurn[]>();
  /** The Manager prompt (`managerPrompt`); unset until the first settings snapshot. */
  private managerPrompt: string | undefined;
  /** A Manager folder waiting for the Manager to be idle (`setManagerFolder`). */
  private wantedManagerFolder: string | undefined;
  /**
   * Chats with an active serial pump — a turn is running OR its queue is
   * draining. This is the SINGLE guard that gates "enqueue behind the running
   * turn" vs "run now": set synchronously before the pump's first `await`, so
   * concurrent `sendInput` calls can't both start a turn (no race).
   */
  private readonly pumping = new Set<string>();
  /**
   * Chats whose current drain has run at least one `user` turn. The chat reports
   * one continuous `running` period across a drain (spec/04 § Message queueing),
   * so the frame that settles it is the whole drain ending, not the last turn
   * ending — and spec/09 § Whose turn it was makes that frame's `turnOrigin` the
   * thing that decides whether the user is told. A user message anywhere in the
   * drain means the user IS waiting, even when a self-wake or a `send_to`
   * happened to queue in behind it and run last. Cleared with the pump.
   */
  private readonly drainHadUserTurn = new Set<string>();
  /**
   * Chats whose running turn was started by a person (a typed or spoken
   * message), or had one delivered into it. A loop wake, a job, a hook, a goal
   * or another agent's send is not one. Read once at the turn's end.
   */
  private readonly personTurns = new Set<string>();
  /** Callers waiting for an input to be accepted (`submitInput`), by chat and localId. */
  private readonly inputAcceptWaiters = new Map<string, () => void>();
  /**
   * spec/04 § Goals — deadlock guard. A goal keeps going until the evaluator judges
   * it met or impossible; the one thing that stops it earlier is the agent
   * declining this many times IN A ROW. Settings → Goals.
   */
  private goalRefusalLimit = DEFAULT_GOAL_REFUSAL_LIMIT;
  /**
   * The turn currently being run by the pump, keyed by chatId — the head of
   * "what this chat still owes the agent", with `turnQueues` as the tail. Held
   * separately from `turnQueues` because a running turn has already been shifted
   * off the queue, and `persistPendingTurns` needs both halves to write a
   * complete picture to meta.json.
   */
  private readonly runningTurn = new Map<string, PendingTurn>();
  /** Per-chat monotonic queue position, for stable `chat.queued` ordering. */
  private readonly queueSeqCounter = new Map<string, number>();
  /**
   * Group 20: in-flight permission requests keyed by `${chatId}:${requestId}`.
   * Tracks the absolute file path the agent wants to edit and the user's
   * approved-with-edits payload (when present). dirtyFilePaths() reads
   * this for the file browser's ● dirty marker; permission_response
   * resolves it.
   */
  private readonly pendingPermissions = new Map<
    string,
    {
      chatId: string;
      requestId: string;
      tool: string;
      absPath: string;
      originalArgs: Record<string, unknown>;
      /** Set once the surface emits `chat.permission_response`. */
      response?: {
        decision: 'approve' | 'deny' | 'approve_with_edits' | 'approve_with_session_allow';
        editedNewString?: string;
      };
    }
  >();
  /**
   * G2-d1: the full, still-unresolved `chat.permission_request` wire event per
   * chat (keyed by `${chatId}:${requestId}`). A permission is recorded in the
   * SDK transcript as a plain assistant `tool_use` block (Claude Code's shape),
   * so the request itself is kept here until it is resolved: it decides whether
   * the chat is paused on a decision, and it is re-sent with its current
   * deadline when one changes, so every surface still renders the permission
   * card. Covers EVERY permission tool (not just file edits, unlike
   * `pendingPermissions` which is edit-specific). Cleared on resolution.
   */
  private readonly pendingPermissionEvents = new Map<string, ChatPermissionRequestEvent>();
  /**
   * The echo each recently settled request went out with, by requestId, so a
   * surface redelivering an answer that already landed is told the same
   * outcome again. Bounded; oldest out.
   */
  private readonly settledPermissionEchoes = new Map<string, WireEvent>();
  /**
   * Resolves the SDK's `canUseTool` callback (sdkBackend.ts) once the matching
   * `chat.permission_response` arrives, keyed identically to
   * `pendingPermissionEvents` (`${chatId}:${requestId}`). `onPermissionRequest`
   * is wired for every turn regardless of effective permission mode, so a gate
   * can be created here for ANY mode — including `auto` and
   * `bypassPermissions`, which the SDK normally resolves itself without
   * reaching here but can still escalate through this same path for a rare
   * safety-check case (spec/02 § Permission mode).
   */
  private readonly permissionGates = new Map<
    string,
    {
      resolve: (result: {
        approve: boolean;
        updatedInput?: Record<string, unknown>;
        denyMessage?: string;
        /** "Yes, allow all `tool` during this session" was picked — see `requestPermission`. */
        sessionAllow?: boolean;
      }) => void;
      /** Cleared when the surface answers, so an answered question never expires. */
      expiry?: NodeJS.Timeout;
    }
  >();
  /**
   * Which chat each surface last said it has open (`chat.focus_change`,
   * forwarded from the server with `forSurfaceId` stamped on). `null` is a
   * real value — "nothing open" — same as the wire event itself. Used only to
   * tell a focus TRANSITION from a repeat, so a pending question's expiry can
   * be given a fresh window on the edge that touches it (`resetQuestionExpiry`)
   * without resetting on every navigation elsewhere in the app.
   */
  private readonly surfaceFocusChat = new Map<string, string | null>();
  /** Seen (chatId, localId) tuples for dedup. */
  private readonly seenLocalIds = new Map<string, Set<string>>();
  /** Seen spawn-request localIds → returned chatId, for spawn idempotency. */
  private readonly seenSpawnLocalIds = new Map<string, string>();
  /** Per-chat run promise — used so stopChat can await teardown deterministically in tests. */
  private readonly runs = new Map<string, Promise<unknown>>();
  /** Chats whose `chat.stopped` is owed but not yet emitted (`announceStopped`). */
  private readonly stopAnnouncePending = new Set<string>();
  /** Chats whose owed `chat.stopped` is a promote's interruption, not a Stop (`promoteInput`). */
  private readonly promoteStopPending = new Set<string>();
  /**
   * Per-chat in-flight streaming-text accumulator. When the SDK streams
   * `assistant_delta` chunks (real backend, `includePartialMessages`), the
   * FIRST delta of a turn reserves the seq the finalising `chat.message` will
   * carry (via `bumpSeq`) and records the accumulated text here. Each delta
   * fans out a live `chat.message_delta {messageSeq, delta}`; the matching
   * final `assistant` envelope emits the durable `chat.message` at the SAME
   * reserved seq, then clears this entry. If a turn produces NO deltas (e.g. a
   * backend without partial streaming) this stays unset and the final
   * `assistant` envelope allocates its seq the normal way.
   */
  private readonly pendingDelta = new Map<string, { seq: number; text: string }>();
  /**
   * The mode to restore once a mid-conversation Plan Mode exits (spec/02 §
   * Permission mode — the agent's own `EnterPlanMode`/`ExitPlanMode` tools,
   * DISTINCT from the plan-mode-substitution exception `recordAutomaticPermissionModeChange`
   * already handles for a chat whose CONFIGURED mode the SDK silently
   * downgraded at query start). This is the agent choosing, mid-turn, to slow
   * down and plan — the chat's own configured mode (`bypassPermissions`, say)
   * is what should be showing again once it's done, not whatever Plan Mode
   * happened to leave behind. In-memory only: a host restart mid-plan-mode
   * leaves the chat reading `plan` until the agent calls `ExitPlanMode` again
   * or the user changes it by hand — an acceptable edge case for a state that
   * is inherently transient within one turn's tool-call sequence.
   */
  private readonly planModeRestore = new Map<string, SdkPermissionMode>();
  /**
   * spec/14 § File browser — live updates: a file-editing tool call
   * (Edit/Write/NotebookEdit) recorded at `tool_use` time, so the MATCHING
   * `tool_result` — which carries only a callId + the tool's return value,
   * never its args — can still say WHICH path just changed when it lands
   * without error. Keyed on `${chatId}:${callId}` (callIds are only unique
   * within a turn); each entry is consumed (deleted) the moment its result
   * arrives, successful or not, so this never grows past one turn's
   * in-flight edit tool calls.
   */
  private readonly pendingEditToolCalls = new Map<string, string>();
  /**
   * Chats restored from disk via `hydrate()` (or lazy-hydrated in
   * `resumeChat`) — i.e. pre-existing chats from before a host restart. For
   * these, the next query is a RESUME and MUST carry a `sessionId`; a
   * missing/empty one means the resume is broken and the chat is marked
   * `errored` rather than silently starting a fresh contextless session
   * (spec/04 line 46 — NO FALLBACK, F1).
   *
   * Chats created live this process (via `spawnChat`, or a special-thread
   * bootstrap) are NOT in this set, so their legitimate FIRST query correctly
   * runs with `resumeSessionId: undefined` (spec/04 behaviour 3). Once such a
   * chat captures a session id, later turns resume normally; if it is later
   * hydrated after a restart it joins this set.
   */
  private readonly hydratedFromDisk = new Set<string>();
  /** Chats whose log held a turn the previous process never ended (closed `interrupted` at hydrate). */
  private readonly interruptedAtHydrate = new Set<string>();
  /** Chats whose last turn was cut off and not yet continued (`markInterrupted`). */
  private readonly interruptedChats = new Set<string>();
  /**
   * Chats being moved to another host (spec/04 § Moving a chat to another
   * host): exported, and not yet retired or released. A new turn is refused
   * while a chat is here, so nothing lands in a copy that is about to stop
   * being the chat.
   */
  private readonly movingOut = new Set<string>();
  /**
   * Chats with a turn the previous host left (a runner on disk, or an owed
   * turn) while start-up work waits for `host.reconciled` (spec/02 § Host
   * restarts). A message, wake or job reaching one of them in that window is
   * queued behind the turn the host is about to reattach, never started over
   * it: a turn starting on a chat whose runner is still on disk retires that
   * runner, which SIGTERMs a turn that survived the restart (2026-11-23, a
   * message held by the server across a self-update).
   */
  private readonly awaitingRecovery = new Set<string>();
  private deferredStartupWork:
    | {
        metas: ChatMeta[];
        lastTurnOutcomeByChatId: Map<string, TurnOutcome | null>;
        lastTurnLocalIdByChatId: Map<string, string | undefined>;
      }
    | undefined;
  /**
   * Chats already told that their permission mode was degraded to fit their
   * model, keyed by (chat, model, from, to) so a later model change announces
   * again rather than staying quiet about a new degrade.
   */
  private readonly announcedModeDegrades = new Set<string>();
  /**
   * Chats a title generation has already been kicked off for. Guards the
   * once-per-chat guarantee (spec/04 § Name): after the first successful turn
   * fires the summariser, later turns never regenerate — even if that first
   * attempt returned null / is still in flight.
   */
  private readonly titleGenerated = new Set<string>();
  private readonly sessionProbe: SessionProbe;
  /** Where the provider keeps sessions shared across chats; absent means its own default. */
  private readonly sessionStoreRoot: string | undefined;
  /** The chats' own history log and seq authority (spec/04 § History). */
  readonly chatLog: ChatLog;
  /** Active branch per chat, as records are stamped with it. Dropped when the track changes. */
  private readonly branchIds = new Map<string, string>();
  /** The branch each running turn started on. */
  private readonly turnBranches = new Map<string, string>();
  /** The native id of the harness message being handled, while `handleEnvelope` runs. */
  private readonly envelopeRefs = new Map<string, NativeRef>();
  /** A running turn whose history append failed — it ends `history_write_failed`. */
  private readonly historyFailures = new Map<string, HistoryWriteError>();
  /** Usage the harness reported for the running turn, for its `turn.end`. */
  private readonly turnUsage = new Map<string, Record<string, unknown>>();
  /** The fork each running turn opened, so its new session is recorded as one. */
  private readonly runningForks = new Map<string, ForkRun>();
  /**
   * spec/14 § Tool runs — per chat, the run of groupable tool calls currently
   * open (by the rule surfaces fold runs with, `isGroupableToolCall`) and the
   * prose it sits in, which is what its summary is written from.
   */
  private readonly toolRuns = new Map<string, ToolRunState>();
  /**
   * spec/20-hooks.md § On the agent's response — a deterministic (no model
   * call) per-chat tally of the CURRENT turn's tool calls by tool name,
   * always tracked (unlike `toolRuns` above, which only runs when
   * `summarizeToolRun` is configured) since an `agent_response` hook's
   * `toolCallsSummary` must not depend on that optional feature. Read and
   * cleared by `maybeCheckAgentResponseHooks` at turn settle.
   */
  private readonly hookToolTally = new Map<string, Map<string, number>>();
  /**
   * spec/04 § Goals — armed while evaluation is deferred on a chat with
   * running `patch_watch` tasks, so it can re-check once they finish instead
   * of leaving the goal silently un-evaluated until the next real turn.
   */
  /** Chats whose current goal-evaluation deferral has already been logged. */
  private readonly goalDeferLogged = new Set<string>();
  private readonly goalWatchPollTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Timed holds (spec/04 § Goals — blocked): wakes a goal held until a stated time. */
  private readonly goalHoldTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** OAuth gate run before every query. See HostOptions.resolveOAuth. */
  private readonly resolveOAuth: NonNullable<HostOptions['resolveOAuth']>;
  /**
   * Per-chat record of the resume argument handed to the SDK on the MOST
   * RECENT query (spec/02 ## Host restart behaviour, spec/04 ## Resume).
   * `resumeSessionId` is the value of `options.resume` passed to `query()` —
   * `undefined` for a chat's genuine first turn, the persisted
   * `meta.sessionId` for every resumed turn. Surfaced via
   * `lastQueryDiagnostics()` on the host control UDS so the resume guarantee
   * is OBSERVABLE on the running app (D3-6), not only via the mock SDK's
   * in-process `lastOptions()` hook. Diagnostics only — never gates behaviour.
   */
  private readonly lastQuery = new Map<
    string,
    { resumeSessionId: string | undefined; at: number }
  >();

  constructor(options: HostOptions) {
    this.resumeAdmitTimeoutMs = options.resumeAdmitTimeoutMs ?? 30_000;
    this.opts = {
      ...options,
      now: options.now ?? (() => Date.now()),
      generateChatId: options.generateChatId ?? (() => ulid()),
      discoverMcpServers: options.discoverMcpServers ?? (() => []),
      secrets: options.secrets ?? (() => undefined),
      sharedMcp:
        options.sharedMcp ?? (options.sdkBackendKind === 'real' ? new SharedMcpPool() : undefined),
    };
    // Build the OAuth gate. `resolveOAuth` wins; otherwise wrap the static
    // token into an always-ok resolver (test convenience). NO FALLBACK:
    // neither supplied is a programming error, surfaced loudly.
    if (options.resolveOAuth) {
      this.resolveOAuth = options.resolveOAuth;
    } else if (options.oauthAccessToken !== undefined) {
      const token = options.oauthAccessToken;
      this.resolveOAuth = () => ({ ok: true, accessToken: token });
    } else {
      throw new Error('Daemon: one of resolveOAuth / oauthAccessToken is required');
    }
    this.chatState = new ChatStateMap();
    // spec/02 § Chat loading: a chat nobody has asked for is not in memory;
    // the first thing that names it opens it.
    this.chatState.setLoader(
      (chatId) => this.openChat(chatId),
      () => this.opts.metaStore.ids(),
    );
    this.liveChats = new LiveChats(
      join(dirname(dirname(dirname(options.metaStore.pathFor('_')))), 'live-chats.json'),
      options.logger,
    );
    // A chat gaining work joins the live list the moment its meta says so.
    options.metaStore.observeWrites?.((m) => {
      if (metaHasLiveWork(m)) this.liveChats.add(m.chatId);
    });
    this.chatLog =
      options.chatLog ??
      new ChatLog({
        chatDir: (chatId) => dirname(options.metaStore.pathFor(chatId)),
        // pathFor → <home>/chats/<id>/meta.json, so <home>/blobs sits beside chats/.
        blobsDir: join(dirname(dirname(dirname(options.metaStore.pathFor('_')))), 'blobs'),
        logger: options.logger,
        now: this.opts.now,
      });
    // spec/01 § Chat record — a turn's start and end reach the server's record
    // the moment the log writes them, including the end a restart writes for a
    // turn its process left open.
    this.chatLog.onRecord((chatId, record) => {
      this.sendTurnBoundary(chatId, record);
      this.sendSideBranchEntry(chatId, record);
    });
    this.sessionStoreRoot = options.sessionStoreRoot;
    this.sessionProbe =
      options.sessionProbe ??
      harnessTraitsForModel(undefined).defaultSessionProbe(this.sessionStoreRoot);
    // spec/02 § Self-wake: the host owns durable per-chat timers. On fire it
    // re-invokes the SAME chat (resuming its Claude session) — the agent declares
    // intent via patch_wake_me and ends its turn; the host does the waiting.
    this.wake = new WakeScheduler({
      deliver: (chatId, message) => this.deliverWake(chatId, message),
      dirForChat: (chatId) => dirname(this.opts.metaStore.pathFor(chatId)),
      allChatIds: () => this.liveChatIds(),
      onPersisted: (chatId) => this.liveChats.add(chatId),
      // spec/02 § Self-wake — "count the interval from the end of the turn":
      // a loop tick due while the chat's pump is occupied is absorbed rather
      // than queued (see wake.ts `fire`/`onTurnEnd`).
      isBusy: (chatId) => this.pumping.has(chatId),
      isLimited: (chatId) => this.isWaitingOnCredit(chatId),
      now: () => this.opts.now(),
      logger: this.opts.logger,
    });
    // patch_watch (background-task reliability overhaul, part 1): the host
    // itself owns the spawn, so it holds a real pid/pgid a native
    // Bash/Agent-run_in_background call never gives it (backgroundTaskStats.ts).
    this.watch = new WatchScheduler({
      deliver: (chatId, message) => this.deliverWatch(chatId, message),
      dirForChat: (chatId) => dirname(this.opts.metaStore.pathFor(chatId)),
      allChatIds: () => this.liveChatIds(),
      onPersisted: (chatId) => this.liveChats.add(chatId),
      now: () => this.opts.now(),
      logger: this.opts.logger,
      checkIn: () => this.watchCheckIn,
    });
    // spec/02 § Browser: the agent browser, one real Chromium this host owns.
    // Rooted beside the meta store, same trick ChatLog's blobsDir above uses
    // to find `<home>` without a separate config field.
    this.browser =
      options.browser ??
      new BrowserManager({
        root: join(dirname(dirname(dirname(options.metaStore.pathFor('_')))), 'browser'),
        logger: options.logger.child({ component: 'browser' }),
        ...(options.webBotAuth ? { webBotAuth: options.webBotAuth } : {}),
        ...(options.appBrowser ? { appBrowser: options.appBrowser } : {}),
        onActivity: (chatId) => this.emitBrowserStatus(chatId),
      });
    this.browserHandoff_ = new BrowserHandoff({
      browser: this.browser,
      emit: (e) => this.emit(e),
      logger: options.logger.child({ component: 'browser-handoff' }),
      onWaitingChange: (chatId) => {
        if (this.chatState.get(chatId)) this.emitState(chatId);
      },
    });
    // Seed the mutable harness config from the initial opts (Task 3).
    if (options.harnessConfig) {
      this.harnessConfig = { ...options.harnessConfig };
    }
  }

  private readonly wake: WakeScheduler;
  private readonly watch: WatchScheduler;
  private readonly browser: BrowserManager;
  private readonly browserHandoff_: BrowserHandoff;

  /** Apply the shared optional identity to existing and future browser sessions. */
  setWebBotAuth(config: WebBotAuthConfig | undefined): void {
    this.browser.setWebBotAuth(config);
  }

  /**
   * Chats a permission prompt took out of Hidden (spec/04 § Hidden). If the
   * prompt then expires unanswered nobody saw it, so the chat goes back; any
   * person's involvement (an answer, a message, hiding or showing it) drops it.
   */
  private readonly rehideOnExpiry = new Set<string>();
  /** Per-chat snooze-expiry timers (spec/04 § Snooze). Re-armed on hydrate. */
  private readonly snoozeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** "Until done" time limit, per chat (spec/04 § Snooze). */
  private readonly snoozeLimitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Fires when a goal-held snooze has had nothing that could wake the chat for the grace period. */
  private readonly snoozeStrandedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Chats whose goal is being judged right now. */
  private readonly goalEvalsInFlight = new Set<string>();
  /**
   * Wall-clock backstop for snooze expiry. setTimeout counts monotonic time,
   * which pauses while the host sleeps, so a snooze armed over a
   * weekend fires hours or days late. This sweep compares `now()` instead.
   */
  private snoozeSweep: ReturnType<typeof setInterval> | null = null;
  /** Activity last seen for each snoozed chat, to spot a turn finishing or failing. */
  private readonly snoozeLastActivity = new Map<string, ChatActivity>();
  /** Snoozed chats that were already waiting on a person when the snooze began. */
  private readonly snoozeWaitingAtStart = new Set<string>();
  /** When each chat's current run began, from the first state emit that showed it running. */
  private readonly runningSince = new Map<string, number>();
  private queuedStallSweep: ReturnType<typeof setInterval> | null = null;
  private delegateOrphanSweep: ReturnType<typeof setInterval> | null = null;
  private delegateActivityRefresh: ReturnType<typeof setInterval> | null = null;
  /** Subagent chatId → host epoch ms of the last event it produced. */
  private readonly delegateLastActivity = new Map<string, number>();
  /** Subagent chatId → the last-activity value most recently sent to surfaces. */
  private readonly delegateActivitySent = new Map<string, number>();
  /** Unsettled subagents seen with no turn running on the previous sweep. */
  private readonly delegateOrphanSeen = new Set<string>();
  /** chatId → callId → start time of tool calls that have not returned yet. */
  private readonly toolsInFlight = new Map<string, Map<string, number>>();
  /** The goal judge's view of tool work: args by callId while in flight, then the latest finished calls per chat. */
  private readonly goalToolArgs = new Map<string, unknown>();
  private readonly goalToolActivity = new Map<string, ToolActivityEntry[]>();
  /** Spots an agent re-running the same failing tool call (repeatFailureGuard.ts). */
  private readonly repeatFailures = new RepeatFailureGuard();

  /**
   * Per-chat auto-resume timers: when a turn fails with a rate limit error and
   * `autoResumeRateLimit` is on, the host parks the user message here and fires
   * it again once the limit resets (or after a 60s backoff). Cleared when the
   * timer fires, is cancelled, or the host shuts down.
   */
  private readonly rateLimitTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * ms-epoch when each chat's rate-limit auto-resume is scheduled. Carried into
   * `chat.state` so surfaces can show "paused — resuming at HH:MM".
   */
  private readonly rateLimitResumingAt = new Map<string, number>();
  /**
   * Why each blocked chat is blocked, in figures.
   *
   * Held beside `rateLimitResumingAt` and cleared with it, because they are one
   * fact: "paused until 10:40" is unreadable without "because work's 5-hour
   * window is spent", and Anthropic's own sentence supplies neither reliably.
   */
  private readonly limitBlocks = new Map<string, NonNullable<ChatStateEvent['limitBlock']>>();

  /**
   * Whether the scheduled auto-resume is for a rate-limit or an overload.
   * Cleared alongside `rateLimitResumingAt`.
   */
  private readonly resumeKindMap = new Map<string, 'rate_limit' | 'overloaded'>();

  /**
   * Pending turn info for rate-limit auto-resume — the original user message
   * and its localId, so the retry can re-send the exact same turn. Cleared
   * when the timer fires or the resume is cancelled.
   */
  private readonly rateLimitPendingTurns = new Map<
    string,
    { message: string; localId?: string; retryOfSeq?: number }
  >();

  /**
   * What a turn does after it pauses on a temporary limit (spec/10 § When an
   * account hits a limit). The shared `limitBehaviour`, set by
   * `setLimitBehaviour`; read in the runQuery catch block.
   */
  private limitBehaviour: LimitBehaviour = DEFAULT_LIMIT_BEHAVIOUR;
  /**
   * What releases each paused chat, as surfaces are told it (`limitNext` on
   * `chat.state`). Cleared with the pause.
   */
  private readonly limitNext = new Map<string, LimitNext>();
  /**
   * Chats stopped for credit on which credit has since been seen. Patch does not
   * run their turn again (decision 25); the surface offers Continue.
   */
  private readonly creditReturned = new Set<string>();
  /** Settings → token use: whether the one-shot title / status summaries run at all. */
  private titleGenerationEnabled = true;
  private statusGenerationEnabled = true;

  /**
   * This host's question-expiry setting (spec/02 § Questions are not
   * approvals). Set by `setQuestionExpiry`, read when a question request is
   * armed. `enabled: false` means a question waits indefinitely — an APPROVAL
   * is unaffected either way: it has its own fixed window, and the setting the
   * user is offered is about questions.
   */
  private questionExpiry: { enabled: boolean; seconds: number; expiredPrompt: string } = {
    enabled: true,
    seconds: QUESTION_EXPIRY_SECONDS_DEFAULT,
    expiredPrompt: DEFAULT_QUESTION_EXPIRED_PROMPT,
  };

  /**
   * Set the question-expiry window. THROWS on a window outside the wire's
   * bounds rather than clamping it: a clamp would leave the host running one
   * number while Settings showed another, which is the silent disagreement
   * spec/12 forbids.
   */
  setQuestionExpiry(next: { enabled?: boolean; seconds?: number; expiredPrompt?: string }): void {
    if (next.seconds !== undefined) {
      if (
        !Number.isInteger(next.seconds) ||
        next.seconds < QUESTION_EXPIRY_SECONDS_MIN ||
        next.seconds > QUESTION_EXPIRY_SECONDS_MAX
      ) {
        throw new Error(
          `question expiry must be a whole number of seconds between ${QUESTION_EXPIRY_SECONDS_MIN} and ${QUESTION_EXPIRY_SECONDS_MAX}, got ${next.seconds}`,
        );
      }
      this.questionExpiry.seconds = next.seconds;
    }
    if (next.enabled !== undefined) this.questionExpiry.enabled = next.enabled;
    if (next.expiredPrompt !== undefined) this.questionExpiry.expiredPrompt = next.expiredPrompt;
  }

  /** What this host currently holds, for `host.host`. */
  questionExpirySetting(): { enabled: boolean; seconds: number } {
    return { enabled: this.questionExpiry.enabled, seconds: this.questionExpiry.seconds };
  }

  /** Toggle auto-resume and emit updated `host.host` if available. */
  /**
   * Every chat parked waiting for a limit to reset, run again NOW.
   *
   * Called when an account is added or reconnected: the thing they were waiting
   * for has been overtaken by a person putting credit in, and "these
   * conversations should continue once I put a new key in" is the whole point of
   * holding a second account.
   *
   * Cancels the pending reset timer first — otherwise the turn would run here
   * AND again when the timer fires, delivering it twice. Returns how many were
   * resumed so the caller can log a number rather than an intention.
   */
  /**
   * The id a re-sent parked turn travels under. A FRESH one, every time.
   *
   * This is load-bearing, and it is not obvious. `sendInput` keeps a permanent
   * per-chat set of every localId it has ever accepted (`seenLocalIds`) and
   * silently re-acks — without running — anything it has seen before. That
   * guard exists for ONE thing: a surface blindly redelivering a message it
   * never got an ack for (spec/12 § Guaranteed input delivery).
   *
   * A parked turn's localId is by definition already in that set — the turn was
   * accepted under it, ran, and failed. Re-sending it under its own id
   * therefore did not resume the chat at all: it took the duplicate branch,
   * logged "duplicate localId, re-acked without re-running", and the turn was
   * dropped. Every in-process resume path did this, so the parked half of the
   * credit machinery was a no-op end to end — which is exactly the reported
   * symptom, a chat that never picks back up while the errored ones (which have
   * always minted a fresh id, see `offerErroredOnExhaustedAccount`) do.
   *
   * Nothing is lost by re-identifying it. The surface drops its optimistic
   * localId the moment the turn's `chat.message` lands, which happens BEFORE
   * the SDK query that later failed (see the note on `userMessageSeq`), so by
   * the time a park can happen no client is still holding that id.
   *
   * The RESTART path is the deliberate exception and keeps the original id
   * (`resumeInterruptedTurns`): a new process has an empty `seenLocalIds`, so
   * there is no guard to trip, and a surface reconnecting across the restart
   * may still be holding the id.
   */
  private resumeLocalId(kind: 'manual' | 'acct' | 'rl', chatId: string): string {
    return `${kind}-resume-${chatId}-${this.opts.now()}`;
  }

  /**
   * Run ONE parked chat's turn now, abandoning the wait.
   *
   * The owed turn is re-sent through `sendInput` like any other, so it resolves
   * an account afresh — which is the point, since the reason to press this is
   * usually that the account situation has changed. Returns false when the chat
   * owes nothing, so the caller can say nothing happened rather than imply it
   * did.
   */
  resumeRateLimitedNow(chatId: string): boolean {
    // A limit nobody parked is offered the same control (spec/12): auto-resume
    // decides whether a TIMER was set, not whether the turn is still owed. The
    // owed turn is the parked one — written by the limit path itself, and by the
    // retry ladder before it gave up — or, after a restart, the one meta.json
    // still lists.
    const pending =
      this.rateLimitPendingTurns.get(chatId) ??
      // A chat offered Continue because credit came back owes the turn on disk
      // even when no pause is in memory (an errored chat, a restart).
      (this.limitBlocks.has(chatId) || this.creditReturned.has(chatId)
        ? (this.parkedTurns.get(chatId) ?? this.opts.metaStore.read(chatId)?.pendingTurns?.[0])
        : undefined);
    const timer = this.rateLimitTimers.get(chatId);
    if (!pending && !timer) {
      // Nobody presses this button at a chat that is not showing a pause, so a
      // press with nothing parked means the SURFACE's copy of the pause has
      // outlived the host's. Clear it and emit, rather than returning in
      // silence: a control that does nothing, visibly, is indistinguishable
      // from a broken one, and it was pressed nine times in a row on the
      // strength of that.
      this.rateLimitResumingAt.delete(chatId);
      this.limitBlocks.delete(chatId);
      this.clearLimitWait(chatId);
      this.resumeKindMap.delete(chatId);
      this.emitState(chatId);
      this.opts.logger.info(
        { chatId },
        'resume-now with nothing parked — cleared a stale usage-limit pause',
      );
      return false;
    }
    if (timer) clearTimeout(timer);
    this.rateLimitTimers.delete(chatId);
    this.rateLimitResumingAt.delete(chatId);
    this.limitBlocks.delete(chatId);
    this.clearLimitWait(chatId);
    this.resumeKindMap.delete(chatId);
    this.rateLimitPendingTurns.delete(chatId);
    this.unparkTurn(chatId);
    // The account that ran out is eligible again for this attempt: the user is
    // asserting the situation changed, and the alternative — refusing to try
    // the only account there is — is how this gets stuck.
    this.failoverTriedAccounts.delete(chatId);
    this.anyAccountChats.add(chatId);
    // Before the re-send, not after it and not only on the empty path: a
    // `sendInput` that re-acks a duplicate localId emits no state, and the pause
    // is over either way.
    this.emitState(chatId);
    if (!pending) return true;
    const state = this.chatState.get(chatId);
    // A turn the provider already holds continues with a visible message (on
    // whichever model it now runs); one it never received is delivered once
    // under the entry it already has (`owedTurnInput`).
    const input = this.owedTurnInput(chatId, pending.message, pending.retryOfSeq, 'limit');
    void this.sendInput({
      chatId,
      message: input.message,
      localId: this.resumeLocalId('manual', chatId),
      // Waiting out a limit does not change whose turn it was (spec/09).
      ...(state?.turnOrigin === 'machine' ? { origin: 'machine' as const } : {}),
      // spec/12 § A turn is owed until it settles — a re-sent prompt folds onto
      // the bubble already on screen from the attempt the limit killed.
      ...(input.deliverDrawn !== undefined ? { deliverDrawn: input.deliverDrawn } : {}),
    });
    return true;
  }

  /**
   * Parked chats waiting for their turn to be released, in the order they were
   * parked. Resume is STAGGERED (`drainResumeBacklog`): a limit reset that
   * released every parked chat in the same tick started dozens of turns at once
   * on a box that runs a few, and each one died on its first call (15:00, 12 Oct).
   * The next is admitted once the one in front has got past the provider's
   * limit check, never once its whole turn has finished: agent turns run for
   * tens of minutes, and six chats released at 20:30 ran one after another
   * until 22:10 on an account with credit the whole time (20 Nov).
   */
  private readonly resumeBacklog: Array<{
    chatId: string;
    /** Starts the owed turn and resolves when the chat's turn has settled. */
    start: () => Promise<void> | undefined;
  }> = [];
  private resumeDraining = false;
  /**
   * Released chats waiting to be told the provider accepted their turn: the
   * first model output of the turn, or its end. The resume line admits the next
   * chat on it (`drainResumeBacklog`).
   */
  private readonly resumeAdmits = new Map<string, () => void>();
  /** How long the line waits for the head's first model output before admitting the next anyway. */
  private readonly resumeAdmitTimeoutMs: number;
  /**
   * Chats whose current pump is re-sending a turn that is OWED (released from a
   * park, an errored sweep or a restart), as opposed to one a person just
   * typed. Only these are restarted fresh when the session they resume has no
   * transcript: for a typed turn a lost session is reported (spec/04 line 46).
   */
  private readonly owedResend = new Set<string>();

  /**
   * The head turn a restart put back, from the moment it is re-sent until the
   * run records itself in `runningTurn`. The resume clears `pendingTurns` before
   * re-sending (so a turn that takes the host down is not retried forever), but
   * between that clear and `runQuery` setting `runningTurn` there are awaited
   * steps (session load, a dark-wake hold, credential resolution): a failure or
   * another restart in that window used to lose the turn with nothing on disk to
   * say it was ever owed. Persisted with the rest of `pendingTurns` meanwhile.
   */
  private readonly resumeOwed = new Map<string, PendingTurn>();

  /** Put a chat's owed turn at the back of the resume line, once. */
  private enqueueResume(chatId: string, start: () => Promise<void> | undefined): void {
    if (!this.resumeBacklog.some((e) => e.chatId === chatId)) {
      this.resumeBacklog.push({ chatId, start });
    }
    // Also when it was already in line: that is how a held line is restarted.
    void this.drainResumeBacklog();
  }

  /**
   * Release the owed turns one by one, staggered. The next is admitted once the
   * one in front has got past the provider's limit check: its turn produced
   * model output (the provider accepted it), or ended, or a short while passed
   * with no refusal. Never when it was refused again: a chat that is parked
   * again, or blocked on credit, means the provider is still refusing, and
   * releasing the next chat would only feed it to the same wall. The line then
   * HOLDS — nothing is dropped, every chat stays parked on disk — and the next
   * credit event, reset timer or manual resume carries on from the front.
   */
  private async drainResumeBacklog(): Promise<void> {
    if (this.resumeDraining) return;
    this.resumeDraining = true;
    try {
      while (this.resumeBacklog.length > 0) {
        const head = this.resumeBacklog.shift()!;
        let timer: NodeJS.Timeout | undefined;
        const admitted = new Promise<void>((resolve) => {
          this.resumeAdmits.set(head.chatId, resolve);
          timer = setTimeout(resolve, this.resumeAdmitTimeoutMs);
        });
        let settled: Promise<void> | undefined;
        try {
          settled = head.start();
        } catch (err) {
          this.opts.logger.error({ err, chatId: head.chatId }, 'resume: turn failed to start');
        }
        await Promise.race([
          admitted,
          (settled ?? Promise.resolve()).catch((err: unknown) => {
            this.opts.logger.error({ err, chatId: head.chatId }, 'resume: turn failed to start');
          }),
        ]);
        clearTimeout(timer);
        this.resumeAdmits.delete(head.chatId);
        if (this.rateLimitPendingTurns.has(head.chatId) || this.limitBlocks.has(head.chatId)) {
          this.resumeBacklog.unshift(head);
          this.opts.logger.warn(
            { chatId: head.chatId, waiting: this.resumeBacklog.length },
            'resume: the first turn in line was refused by the provider again — holding the rest',
          );
          return;
        }
      }
    } finally {
      this.resumeDraining = false;
    }
  }

  /** The provider accepted this chat's released turn, or the turn is over: let the line move. */
  private admitResume(chatId: string): void {
    const admit = this.resumeAdmits.get(chatId);
    if (!admit) return;
    this.resumeAdmits.delete(chatId);
    admit();
  }

  /** Lift one parked chat's pause and re-send its owed turn. */
  private releaseParkedChat(chatId: string, kind: 'acct' | 'rl'): Promise<void> | undefined {
    const pending = this.rateLimitPendingTurns.get(chatId);
    if (!pending) return undefined;
    const timer = this.rateLimitTimers.get(chatId);
    if (timer) clearTimeout(timer);
    this.rateLimitTimers.delete(chatId);
    this.rateLimitResumingAt.delete(chatId);
    this.limitBlocks.delete(chatId);
    this.clearLimitWait(chatId);
    this.resumeKindMap.delete(chatId);
    this.rateLimitPendingTurns.delete(chatId);
    this.unparkTurn(chatId);
    // Every account is eligible again for this attempt when credit came back
    // somewhere: the set of keys this chat already tried is a record of the
    // situation that has just ended.
    if (kind === 'acct') this.failoverTriedAccounts.delete(chatId);
    // The pause is lifted here, and a `sendInput` that takes the
    // duplicate-localId branch emits no state, so the bubble would survive the
    // thing it is describing.
    this.emitState(chatId);
    const state = this.chatState.get(chatId);
    this.owedResend.add(chatId);
    const input = this.owedTurnInput(chatId, pending.message, pending.retryOfSeq, 'limit');
    return this.sendInput({
      chatId,
      message: input.message,
      localId: this.resumeLocalId(kind, chatId),
      // Waiting out a limit does not change whose turn it was (spec/09).
      ...(state?.turnOrigin === 'machine' ? { origin: 'machine' as const } : {}),
      // spec/12 § A turn is owed until it settles.
      ...(input.deliverDrawn !== undefined ? { deliverDrawn: input.deliverDrawn } : {}),
    });
  }

  /**
   * Is a chat parked on credit with no reset timer armed and nothing running?
   * After a restart that is every credit park, and nothing else wakes them.
   */
  hasOrphanedCreditParks(): boolean {
    for (const chatId of this.rateLimitPendingTurns.keys()) {
      if (!this.rateLimitTimers.has(chatId) && !this.runs.has(chatId)) return true;
    }
    return false;
  }

  /** Is any chat parked on credit, whether or not a reset timer is armed for it? */
  hasCreditParks(): boolean {
    return (
      this.rateLimitPendingTurns.size > 0 ||
      [...this.parkedTurns.values()].some((t) => t.waitingFor === 'credit')
    );
  }

  /**
   * Credit is back somewhere: a stated reset passed, a key was added or signed
   * in again, or a reading found credit. Each parked chat is released or not by
   * what it is waiting for (spec/10 § Limits):
   *
   *   resume_at_reset, other_account   released: the owed turn runs on whichever
   *                                    account it may use has credit now.
   *   switch_provider                  not: the user chooses.
   *   ask                              not: out of credit stops and asks. It is
   *                                    offered Continue instead (`creditReturned`).
   *
   * A park restored from an older host with no `limitNext` follows the current
   * setting, as it would have before.
   *
   * Returns how many chats are owed a turn and now in the resume line.
   */
  resumeAllRateLimited(): number {
    let owed = 0;
    for (const chatId of [...this.rateLimitPendingTurns.keys()]) {
      if (!harnessTraitsForModel(this.chatState.get(chatId)?.model).rateLimitSweeps) continue;
      const next = this.limitNext.get(chatId) ?? this.limitBehaviour;
      if (next === 'ask') {
        this.offerCreditReturned(chatId);
        continue;
      }
      if (next === 'switch_provider') continue;
      owed += 1;
      this.enqueueResume(chatId, () => this.releaseParkedChat(chatId, 'acct'));
    }
    return owed;
  }

  /**
   * Chats that ERRORED on a spent account, told that credit is back.
   *
   * Distinct from the parked ones above: a turn blocked on credit whose failure
   * said nothing about a limit (a killed `claude`, a dropped socket on a host
   * whose every key is spent) is parked by the tail, in `parkedTurns` and NOT in
   * `rateLimitPendingTurns`, so `resumeAllRateLimited` cannot see it.
   *
   * These used to be re-sent here. Out of credit now stops and asks (decision
   * 25): the turn stays owed on disk, the chat shows that credit is back, and
   * Continue re-sends it. The failure is read off META first because a credit
   * park keeps its lifecycle status `active`, and a persisted `lastError` is only
   * rehydrated for a chat whose stored status says errored.
   *
   * Returns how many chats were newly offered Continue.
   */
  offerErroredOnExhaustedAccount(maxAgeMs: number = STALE_RETRY_CUTOFF_MS): number {
    const now = this.opts.now();
    let offered = 0;
    let skippedStale = 0;
    for (const state of this.chatState.list()) {
      if (!harnessTraitsForModel(state.model).rateLimitSweeps) continue;
      // Anything the PARKED sweep owns is not also this sweep's.
      if (this.rateLimitPendingTurns.has(state.chatId)) continue;
      if (this.rateLimitTimers.has(state.chatId)) continue;
      // Nothing to offer: a turn is already running or waiting to.
      if (this.runs.has(state.chatId) || this.hasQueuedTurns(state.chatId)) continue;
      const meta = this.opts.metaStore.read(state.chatId);
      // Disk first, memory second — see this method's note.
      const last = (meta?.lastError as ChatLastError | undefined) ?? state.lastError;
      if (!last || last.outOfCredit !== true) continue;
      // Nothing ancient is offered again: a turn that failed days ago is about
      // a world that has moved on. It stays errored and visible.
      if (now - last.at > maxAgeMs) {
        skippedStale += 1;
        continue;
      }
      if (meta?.pendingTurns?.[0] === undefined) continue;
      // Out of credit stops and asks (decision 25): the turn is NOT re-sent.
      // The chat is told credit is back and offers Continue, which re-sends it
      // (`resumeRateLimitedNow`).
      if (this.offerCreditReturned(state.chatId)) offered += 1;
    }
    if (skippedStale > 0) {
      this.opts.logger.info(
        { skippedStale, cutoffHours: Math.round(maxAgeMs / 3_600_000) },
        'credit returned: left stale failed turns alone — too old to offer again',
      );
    }
    return offered;
  }

  /** Settings: turn the AI chat-title one-shot on or off; takes effect on the next message. */
  setTitleGenerationEnabled(enabled: boolean): void {
    this.titleGenerationEnabled = enabled;
  }

  /** Settings: turn the AI per-turn status summary on or off; takes effect after the next turn. */
  setStatusGenerationEnabled(enabled: boolean): void {
    this.statusGenerationEnabled = enabled;
  }

  setLimitBehaviour(behaviour: LimitBehaviour): void {
    this.limitBehaviour = behaviour;
  }

  /** The pause is over: forget what was to release it. */
  private clearLimitWait(chatId: string): void {
    this.limitNext.delete(chatId);
    this.limitHolds.delete(chatId);
    this.creditReturned.delete(chatId);
  }

  /**
   * The limit each held turn met, reported whole on every `chat.state` while
   * the turn is held (`limitHold`), and kept on the park so a restart reports
   * the same hold and can re-arm its reset.
   */
  private readonly limitHolds = new Map<string, TurnLimit>();

  /**
   * Arm the release of a parked turn at its reset, through the resume line:
   * every chat parked on the same reset has a timer firing at the same instant.
   */
  private armLimitResetTimer(chatId: string, at: number): void {
    const existing = this.rateLimitTimers.get(chatId);
    if (existing) clearTimeout(existing);
    this.rateLimitResumingAt.set(chatId, at);
    const timer = setTimeout(
      () => {
        this.rateLimitTimers.delete(chatId);
        // The pause bubble is lifted when the turn is released.
        if (!this.rateLimitPendingTurns.has(chatId)) {
          this.rateLimitResumingAt.delete(chatId);
          this.limitBlocks.delete(chatId);
          this.clearLimitWait(chatId);
          this.resumeKindMap.delete(chatId);
          this.unparkTurn(chatId);
          this.emitState(chatId);
          return;
        }
        this.enqueueResume(chatId, () => this.releaseParkedChat(chatId, 'rl'));
      },
      Math.min(Math.max(0, at - this.opts.now()), 2_147_483_000),
    );
    this.rateLimitTimers.set(chatId, timer);
  }

  /**
   * After a restart, once the accounts are known (spec/10 § Limits): each park
   * the restart carried over, which nothing would otherwise wake, is released
   * through the resume line at once when its behaviour lets the host release it
   * and it may run now (its stated reset has passed, or an account it may use
   * has credit); a park whose reset is still ahead has its reset re-armed. A
   * park waiting for the user (`switch_provider`, `ask`) is left for the user.
   * Returns what it did, for the log.
   */
  releaseRestoredParks(): { released: string[]; armed: string[] } {
    const released: string[] = [];
    const armed: string[] = [];
    const now = this.opts.now();
    for (const chatId of [...this.rateLimitPendingTurns.keys()]) {
      if (this.rateLimitTimers.has(chatId) || this.runs.has(chatId)) continue;
      const next = this.limitNext.get(chatId) ?? this.limitBehaviour;
      if (next === 'ask' || next === 'switch_provider') continue;
      const resetsAt = this.limitHolds.get(chatId)?.resetsAt;
      const model = this.chatState.get(chatId)?.model;
      // Where the host can say whether any account it may use has credit, it is
      // asked; where it cannot, the provider is: a refusal parks the turn again.
      const credit =
        !harnessTraitsForModel(model).hostCreditAggregate ||
        this.opts.hostOutOfCredit?.(chatId) !== true;
      // A reset still ahead with credit elsewhere is tried now too: the turn
      // runs on whichever account it may use has credit, and a refusal (its
      // only account still spent) parks it again, holding the line.
      if ((resetsAt !== undefined && resetsAt <= now) || credit) {
        released.push(chatId);
        this.enqueueResume(chatId, () => this.releaseParkedChat(chatId, 'acct'));
      } else if (resetsAt !== undefined) {
        armed.push(chatId);
        this.armLimitResetTimer(chatId, resetsAt);
        this.emitState(chatId);
      }
    }
    if (released.length + armed.length > 0) {
      this.opts.logger.info(
        { released, armed },
        'resume: parks carried over a restart — released where they may run, reset re-armed where it is ahead',
      );
    }
    return { released, armed };
  }

  /**
   * Credit is back somewhere, and this chat stopped for credit. It is told, not
   * re-run (decision 25: out of credit stops and asks): the surface turns its
   * pause into a Continue. Returns whether the chat changed.
   */
  private offerCreditReturned(chatId: string): boolean {
    if (this.creditReturned.has(chatId)) return false;
    this.creditReturned.add(chatId);
    if (!this.limitNext.has(chatId)) this.limitNext.set(chatId, 'ask');
    this.emitState(chatId);
    return true;
  }

  /** Per-host harness config (Task 3). Updated via `setHarnessConfig`. */
  private harnessConfig: {
    systemPrompt?: string;
    toolsPrompt?: string;
    skills?: string[] | 'all';
    memoryEnabled?: boolean;
    mcpServers?: McpServerConfig[];
    patchMcpEnabled?: boolean;
    agentToolGroupsOff?: ToolGroup[];
  } = {};

  /**
   * The tools a chat's agent loses this turn: what the user switched off for
   * the chat, plus every tool of a group whose Agent switch is off on this
   * host (spec/07 § Voice tools). A group off is a ceiling: a chat can switch
   * more off, never a tool of an off group back on.
   */
  private effectiveDisabledTools(chatOff: string[] | undefined): string[] | undefined {
    const groupOff = agentDisabledToolIds(this.harnessConfig.agentToolGroupsOff ?? []);
    if (groupOff.length === 0) return chatOff;
    return [...new Set([...(chatOff ?? []), ...groupOff])];
  }

  /** Update the per-host harness config — applies to the next turn. */
  setHarnessConfig(config: {
    systemPrompt?: string;
    toolsPrompt?: string;
    skills?: string[] | 'all';
    memoryEnabled?: boolean;
    mcpServers?: McpServerConfig[];
    patchMcpEnabled?: boolean;
    agentToolGroupsOff?: ToolGroup[];
  }): void {
    this.harnessConfig = config;
  }

  /**
   * Most recent `resetsAt` ms-epoch per chat and scope, from `onRateLimit`
   * events. Tracked separately so auto-resume picks the SOONEST relevant
   * window: a 5-hour session limit resets hours from now, not days.
   */
  private readonly lastResetsAtByScope = new Map<string, { session?: number; week?: number }>();

  /**
   * Per-chat overload retry count for exponential backoff (Task 2). Reset
   * when a non-overloaded error occurs or when a turn succeeds.
   */
  private readonly overloadRetryCount = new Map<string, number>();
  /**
   * The accounts a chat has ALREADY been failed over onto for the turn it is
   * currently trying to get through, cleared the moment a turn settles.
   *
   * Failover re-runs the turn on another account, and the re-run reports the
   * failure against the chat's PREFERENCE, not the account it actually ran on
   * (the preference is deliberately never rewritten). So a host whose accounts
   * are all spent read the same "account A is out, move to B" every time and
   * re-ran the turn forever: on 2026-09-07 three chats span a fresh `claude`
   * process every second for hours, none of which could ever succeed. A turn
   * gets ONE go on each account; when the next one has already been tried it is
   * not a failover any more, and the turn falls through to the rate-limit park
   * that waits for the reset.
   */
  private readonly failoverTriedAccounts = new Map<string, Set<string>>();

  /**
   * Chats the user told to run now. A chat locked to an account (a child agent
   * inherits its parent's) stays on it through a pause, so resuming it would
   * re-run on the spent key and park again. Resuming by hand lifts the lock for
   * this turn: it runs on the first account in the order that has credit. The
   * lock itself is untouched. Cleared when the turn settles or is stopped.
   */
  private readonly anyAccountChats = new Set<string>();

  /** Is this chat running past its account lock because it was resumed by hand? */
  runsOnAnyAccount(chatId: string): boolean {
    return this.anyAccountChats.has(chatId);
  }

  /**
   * Chats whose turn is being re-run on another account. The chat sits idle for
   * a moment between the failed run and the re-run, but its work is not done —
   * so a snooze "until complete" must not read that gap as completion.
   */
  private readonly failoverRerunPending = new Set<string>();
  /**
   * The account each chat's most recent turn resolved onto, as `resolveOAuth`
   * reported it. Set as that turn starts, and left standing after it — a usage
   * reading that lands late still belongs to the turn that produced it.
   *
   * Deliberately not chat state and never persisted: a chat has no account
   * (spec/10 § Backend credentials — multiple accounts), only a turn does, and
   * the next turn resolves the host's keys again from the top. It exists so a
   * failure can be attributed to the key that actually spent.
   */
  private readonly runningOnAccount = new Map<string, string>();
  /**
   * Consecutive generic `sdk_error` retries per chat, for the backoff in the
   * catch below. Cleared by a settled turn, so it counts a run of failures
   * rather than a chat's lifetime total.
   */
  private readonly sdkRetryCount = new Map<string, number>();
  /** Consecutive session aborts per chat; cleared by a settled turn. */
  private readonly sessionAbortCount = new Map<string, number>();
  /** Armed generic-error retries, so shutdown can cancel them. */
  private readonly sdkRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Chats whose turn is held until the host is fully awake, and since when. */
  private readonly waitingForWakeSince = new Map<string, number>();
  /** Set once the host starts going down; see `beginShutdown`. */
  private stopping = false;
  /** Keeps each sleep re-send's localId unique, however fast they come. */
  private sleepRetrySeq = 0;
  /**
   * Turns parked waiting for a retry — a rate-limit reset or a backoff step.
   * Held here as well as in the timer's closure so `persistPendingTurns` can
   * write them to meta.json: a park can last hours, every deploy restarts the
   * host, and a timer does not survive that. On the way back up
   * `resumeInterruptedTurns` re-sends them like any other interrupted turn.
   */
  private readonly parkedTurns = new Map<string, PendingTurn>();

  /** Stop background timers. Call before letting the host go out of scope in tests. */
  /**
   * The host is going down. From here on a turn that errors or ends is the
   * restart's doing, not the work finishing, so it must not end an
   * until-complete snooze (spec/04 § Snooze): the next host resumes the turn.
   */
  beginShutdown(): void {
    this.stopping = true;
  }

  /** The chat's extra MCP servers, as URLs of the host's shared copies when a pool is configured. */
  private async shareMcp(servers: McpServerConfig[], folder: string): Promise<ExtraMcpServer[]> {
    const pool = this.opts.sharedMcp;
    if (servers.length === 0) return [];
    if (pool) await pool.listen();
    return servers.map((s): ExtraMcpServer => {
      if ('url' in s) {
        // A remote server is reached directly, with its token read from Secrets now.
        const headers = mcpHttpHeaders(s, this.opts.secrets);
        return {
          name: s.name,
          url: s.url,
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
        };
      }
      return pool ? { name: s.name, url: pool.urlFor(s, folder) } : s;
    });
  }

  shutdown(): void {
    this.beginShutdown();
    void this.opts.sharedMcp?.close().catch((err: unknown) => {
      this.opts.logger.error({ err }, 'shutdown: shared MCP pool close failed');
    });
    for (const t of this.snoozeTimers.values()) clearTimeout(t);
    this.snoozeTimers.clear();
    for (const t of this.snoozeLimitTimers.values()) clearTimeout(t);
    this.snoozeLimitTimers.clear();
    for (const t of this.snoozeStrandedTimers.values()) clearTimeout(t);
    this.snoozeStrandedTimers.clear();
    if (this.snoozeSweep !== null) clearInterval(this.snoozeSweep);
    this.snoozeSweep = null;
    if (this.liveTrimTimer !== null) clearInterval(this.liveTrimTimer);
    this.liveTrimTimer = null;
    if (this.queuedStallSweep !== null) clearInterval(this.queuedStallSweep);
    this.queuedStallSweep = null;
    if (this.delegateOrphanSweep !== null) clearInterval(this.delegateOrphanSweep);
    this.delegateOrphanSweep = null;
    if (this.delegateActivityRefresh !== null) clearInterval(this.delegateActivityRefresh);
    this.delegateActivityRefresh = null;
    for (const t of this.rateLimitTimers.values()) clearTimeout(t);
    this.rateLimitTimers.clear();
    for (const t of this.sdkRetryTimers.values()) clearTimeout(t);
    this.sdkRetryTimers.clear();
    this.sdkRetryCount.clear();
    this.sessionAbortCount.clear();
    // NOT persisted away on shutdown: a parked turn is still owed, and
    // meta.json is exactly how the next host finds out about it.
    this.parkedTurns.clear();
    this.rateLimitResumingAt.clear();
    this.limitBlocks.clear();
    this.rateLimitPendingTurns.clear();
    this.lastResetsAtByScope.clear();
    this.overloadRetryCount.clear();
    this.resumeKindMap.clear();
    // Disarm in-memory wake timers (the persisted wake.json files remain, so a
    // restart re-adds them — spec/02 § Self-wake durability).
    this.wake.dispose();
    // Disarm goal-evaluation watch-deferral polls (spec/04 § Goals). The goal
    // itself is persisted, so a restart just stops polling until this chat's
    // next real turn re-evaluates it.
    for (const t of this.goalWatchPollTimers.values()) clearTimeout(t);
    this.goalWatchPollTimers.clear();
    for (const t of this.goalHoldTimers.values()) clearTimeout(t);
    this.goalHoldTimers.clear();
    // Stop the resident watch poll. Persisted watch records (and any process
    // they still name) are untouched — a fresh host re-attaches on hydrate.
    this.watch.dispose();
    // Close every open browser tab/context and this manager's own Xvfb.
    // Fire-and-forget: shutdown() is sync (tests call it to go out of scope
    // without awaiting), and a slow Playwright teardown must never block it.
    this.browserHandoff_.dispose();
    void this.browser.dispose().catch((err: unknown) => {
      this.opts.logger.error({ err }, 'shutdown: browser dispose failed');
    });
    try {
      this.trimLiveChats();
    } catch (err) {
      this.opts.logger.error({ err }, 'shutdown: live-chats list trim failed');
    }
    // Make the history log durable and release its descriptors.
    try {
      this.flushHistory();
    } catch (err) {
      this.opts.logger.error({ err }, 'shutdown: history log flush failed');
    }
  }

  /**
   * Give a chat restored from disk a mode of its own if it was persisted before
   * chats carried one (spec/02 § Permission mode). It adopts the host default in
   * force at the moment it is first loaded, and that is WRITTEN to its meta — a
   * one-off adoption, not a read-time fallback, so the next change to the host
   * default leaves it alone like every other chat.
   */
  private stampMissingPermissionMode(chatId: string): void {
    const state = this.chatState.get(chatId);
    if (!state || state.permissionMode !== undefined) return;
    const mode = this.permissionModeDefault();
    state.permissionMode = mode;
    this.opts.metaStore.update(chatId, (m) => ({ ...m, permissionMode: mode }));
    this.opts.logger.info(
      { chatId, permissionMode: mode },
      'chat had no permission mode; adopted the host default once',
    );
  }

  /**
   * Record on the chat whether its folder still exists (spec/04 § Resume).
   * Archived/deleted chats are flagged quietly in their own meta — no log, no
   * status change, nothing brought back. Any other chat is also marked errored
   * with `folder_missing` now, so the user sees why input fails before typing.
   */
  private reconcileFolder(m: ChatMeta): ChatMeta {
    const missing = !existsSync(m.folder);
    if (!missing) {
      if (!m.folderMissing) return m;
      return this.opts.metaStore.update(m.chatId, (x) => {
        const { folderMissing: _drop, ...rest } = x;
        return rest;
      });
    }
    if (m.status === 'archived' || m.status === 'deleted') {
      if (m.folderMissing) return m;
      return this.opts.metaStore.update(m.chatId, (x) => ({ ...x, folderMissing: true }));
    }
    this.opts.logger.warn(
      { chatId: m.chatId, folder: m.folder },
      'hydrate: folder no longer exists; chat marked errored (folder_missing)',
    );
    const message = `chat folder no longer exists: ${m.folder}`;
    return this.opts.metaStore.update(m.chatId, (x) => ({
      ...x,
      folderMissing: true,
      status: 'errored',
      lastError:
        x.status === 'errored' && x.lastError
          ? x.lastError
          : { code: 'folder_missing', message, at: this.opts.now() },
    }));
  }

  /**
   * Hydrate chat_state from disk on startup — only the chats with live or owed
   * work (spec/02 § Chat loading). Every other chat is opened when something
   * names it (`openChat`).
   *
   * The chats to load come from the live list the host keeps. A host that has
   * none (first start since the list existed) builds it once with a full scan.
   */
  hydrate(options: { deferWorkUntilReconciled?: boolean } = {}): void {
    const started = Date.now();
    const metas = this.metasToLoadAtStart();
    const { lastTurnOutcomeByChatId, lastTurnLocalIdByChatId } = this.loadChats(metas);
    this.opts.logger.info(
      { count: metas.length, tookMs: Date.now() - started },
      'chat_state hydrated from disk (chats with live or owed work)',
    );
    this.startLiveListTrim();
    // spec/02 § Self-wake: re-arm persisted self-wakes; fire any that came due
    // while the host was down (restart catch-up). Runs after chat hydrate so
    // deliveries resolve against in-memory state.
    if (options.deferWorkUntilReconciled) {
      this.deferredStartupWork = { metas, lastTurnOutcomeByChatId, lastTurnLocalIdByChatId };
      const onDisk = new Set(this.opts.durableTurns ? listTurnDirs(this.opts.durableTurns) : []);
      for (const m of metas) {
        if (onDisk.has(m.chatId) || (m.pendingTurns?.length ?? 0) > 0) {
          this.awaitingRecovery.add(m.chatId);
        }
      }
    } else {
      this.startHydratedWork(metas, lastTurnOutcomeByChatId, lastTurnLocalIdByChatId);
    }
  }

  private readonly liveChats: LiveChats;
  private liveTrimTimer: ReturnType<typeof setInterval> | null = null;
  /** Chats being opened right now, so opening one that names itself does not recurse. */
  private readonly opening = new Set<string>();

  /** The chats start-up loads: the live list's, or — with no list yet — a full scan builds it. */
  private metasToLoadAtStart(): ChatMeta[] {
    const listed = this.liveChats.load();
    if (listed !== undefined) {
      const metas: ChatMeta[] = [];
      for (const chatId of listed) {
        const m = this.readMetaForOpen(chatId);
        if (m) metas.push(m);
      }
      return metas;
    }
    this.opts.logger.warn(
      {},
      'no live-chats list yet: scanning every chat once to build it (first start with lazy chat loading)',
    );
    const all = this.opts.metaStore.list();
    for (const u of this.opts.metaStore.unreadable()) {
      this.opts.logger.error(
        { chatId: u.chatId, path: u.path, error: u.error },
        'hydrate: meta.json unreadable; chat not loaded (fix or remove the file, then restart the host)',
      );
    }
    const live = all.filter(
      (m) =>
        metaHasLiveWork(m) || this.wake.peek(m.chatId) !== null || this.watch.count(m.chatId) > 0,
    );
    this.liveChats.reset(live.map((m) => m.chatId));
    return live;
  }

  /** A chat's meta for loading, or undefined if it has none; an unreadable one is logged, not thrown. */
  private readMetaForOpen(chatId: string): ChatMeta | undefined {
    try {
      return this.opts.metaStore.read(chatId);
    } catch (err) {
      this.opts.logger.error(
        { chatId, err: (err as Error).message },
        'hydrate: meta.json unreadable; chat not loaded (fix or remove the file, then restart the host)',
      );
      return undefined;
    }
  }

  /**
   * Open one chat nothing had asked for yet (the loader behind
   * `chatState.get`). It is loaded exactly as at start-up, and anything it owed
   * is resumed: a chat the live list missed does not lose its work.
   */
  private openChat(chatId: string): ChatState | undefined {
    if (this.opening.has(chatId)) return undefined;
    const meta = this.readMetaForOpen(chatId);
    if (!meta) return undefined;
    this.opening.add(chatId);
    try {
      const maps = this.loadChats([meta]);
      if (!this.chatState.loaded(chatId)) return undefined;
      if (metaHasLiveWork(meta)) {
        this.opts.logger.warn(
          { chatId },
          'chat with owed work was not on the live list; loaded on demand and resumed',
        );
      }
      this.startHydratedWork(
        [meta],
        maps.lastTurnOutcomeByChatId,
        maps.lastTurnLocalIdByChatId,
        true,
      );
      return this.chatState.loaded(chatId);
    } finally {
      this.opening.delete(chatId);
    }
  }

  /** Is this chat holding work the host must keep an eye on? */
  private hasLiveWork(chatId: string): boolean {
    if (this.aborters.has(chatId) || this.pumping.has(chatId)) return true;
    if (this.owedResend.has(chatId) || this.parkedTurns.has(chatId)) return true;
    const meta = this.readMetaForOpen(chatId);
    if (!meta) return false;
    return metaHasLiveWork(meta) || this.wake.peek(chatId) !== null || this.watch.count(chatId) > 0;
  }

  /** Drop chats from the live list that no longer have work. */
  trimLiveChats(): void {
    for (const chatId of this.liveChats.list()) {
      if (!this.hasLiveWork(chatId)) this.liveChats.remove(chatId);
    }
  }

  private startLiveListTrim(): void {
    if (this.liveTrimTimer !== null) return;
    this.liveTrimTimer = setInterval(() => {
      try {
        this.trimLiveChats();
      } catch (err) {
        this.opts.logger.error({ err }, 'live-chats list trim failed');
      }
    }, 30_000);
    this.liveTrimTimer.unref();
  }

  /** Chats start-up and the wake and watch timers look after: the live list, plus anything loaded. */
  private liveChatIds(): string[] {
    return this.liveChats.list();
  }

  /** Load these chats' state and history positions. Returns what start-up work needs from their logs. */
  private loadChats(metas: ChatMeta[]): {
    lastTurnOutcomeByChatId: Map<string, TurnOutcome | null>;
    lastTurnLocalIdByChatId: Map<string, string | undefined>;
  } {
    for (let i = 0; i < metas.length; i++) metas[i] = this.reconcileFolder(metas[i]!);
    this.chatState.hydrate(metas);
    // Mark every restored chat as hydrated-from-disk: its next query is a
    // RESUME and must carry a sessionId (F1).
    for (const m of metas) this.hydratedFromDisk.add(m.chatId);
    for (const m of metas) this.stampMissingPermissionMode(m.chatId);
    // Resume each chat's seq above everything any store remembers
    // (spec/02-host.md § Sequence durability): its history log, the meta
    // mirror, and the legacy `seq` file older hosts wrote after every emit.
    // Replay must never reuse a seq. Opening the log also repairs a torn last
    // record and closes a turn the previous process never ended.
    const repaired: Array<{ chatId: string; droppedBytes: number }> = [];
    // `pendingTurns` (meta.json) and the chat's own log can disagree about
    // whether the turn meta.json still calls owed actually settled — a crash
    // between the log's own turn.end (fsynced) and the later meta.json rewrite
    // that would have cleared it leaves the stale entry behind. The log is
    // read here, once, while it is open anyway; `resumeInterruptedTurns` below
    // is what actually acts on it.
    const lastTurnOutcomeByChatId = new Map<string, TurnOutcome | null>();
    const lastTurnLocalIdByChatId = new Map<string, string | undefined>();
    for (const m of metas) {
      const state = this.chatState.get(m.chatId);
      if (!state) continue;
      const persisted = this.opts.metaStore.readSeq(m.chatId);
      const floor = Math.max(state.nextSeq, persisted ?? 0);
      try {
        const opened = this.chatLog.hydrate(m.chatId, floor);
        state.nextSeq = opened.nextSeq;
        lastTurnOutcomeByChatId.set(m.chatId, opened.lastTurnOutcome);
        lastTurnLocalIdByChatId.set(m.chatId, opened.lastTurnLocalId);
        if (opened.interruptedTurnId !== null) this.interruptedAtHydrate.add(m.chatId);
        if (opened.repaired) {
          repaired.push({ chatId: m.chatId, droppedBytes: opened.repaired.droppedBytes });
        }
        // Finished chats are cold storage. Hydration still checks and repairs
        // the durable tail (so corruption is reported at boot), but retaining
        // a ChatLog state for every historical chat is unnecessary. A replay
        // or future append lazily reopens that one chat. Owed turns remain hot
        // because restart recovery needs their just-read terminal outcome.
        if ((m.pendingTurns?.length ?? 0) === 0) this.chatLog.close(m.chatId);
      } catch (err) {
        // One unreadable log must not keep every other chat from loading. The
        // chat still loads; its next write fails loudly (history_write_failed).
        state.nextSeq = floor;
        this.opts.logger.error(
          { chatId: m.chatId, err: (err as Error).message },
          'hydrate: history log could not be opened',
        );
      }
    }
    // Say so in the chat: a record was lost, and the reader should know.
    for (const r of repaired) {
      this.emit({
        type: 'chat.message',
        chatId: r.chatId,
        role: 'system',
        content:
          'The end of this chat’s history was cut short by an unclean shutdown; ' +
          `an incomplete last record (${r.droppedBytes} bytes) was dropped.`,
        error: true,
        seq: this.bumpSeq(r.chatId),
        createdAt: this.opts.now(),
      });
    }
    // G2-d4 backfill: chats persisted before `preview` existed (or any chat
    // whose first turn predates this field) have a null preview but a transcript
    // on disk. Recover a one-line snippet of the first user message so the
    // archived sidebar can label them distinctly instead of repeating the folder
    // basename. Read-only best-effort: a chat whose transcript can't be read
    // simply keeps its folder-derived label.
    for (const m of metas) {
      const state = this.chatState.get(m.chatId);
      if (!state || state.preview !== null) continue;
      const snippet = this.firstUserPreviewFromHistory(m.chatId);
      if (snippet === null) continue;
      state.preview = snippet;
      this.opts.metaStore.update(m.chatId, (meta) => ({
        ...meta,
        preview: snippet,
        updatedAt: meta.updatedAt,
      }));
    }
    // spec/04 § Snooze: re-arm live snoozes; a snooze that lapsed while the
    // host was down clears now, so the chat is simply back in the list.
    for (const m of metas) {
      const state = this.chatState.get(m.chatId);
      if (!state || state.snoozedUntil === null) continue;
      // An until-complete snooze is left exactly as it was: a restart is not a
      // reason to bring a chat back. It ends the normal way, when its work does.
      if (state.snoozedUntil === SNOOZE_UNTIL_COMPLETE) {
        this.armSnoozeLimit(m.chatId);
        continue;
      }
      if (state.snoozedUntil <= this.opts.now()) {
        this.lapseSnooze(m.chatId);
      } else this.armSnoozeTimer(m.chatId, state.snoozedUntil);
    }
    return { lastTurnOutcomeByChatId, lastTurnLocalIdByChatId };
  }

  /** Release work after the server has retired chats taken over while offline. */
  resumeAfterReconciliation(): void {
    const pending = this.deferredStartupWork;
    if (!pending) return;
    this.deferredStartupWork = undefined;
    this.startHydratedWork(
      pending.metas,
      pending.lastTurnOutcomeByChatId,
      pending.lastTurnLocalIdByChatId,
    );
  }

  private startHydratedWork(
    metas: ChatMeta[],
    lastTurnOutcomeByChatId: Map<string, TurnOutcome | null>,
    lastTurnLocalIdByChatId: Map<string, string | undefined>,
    onDemand = false,
  ): void {
    const owned = metas.filter((m) => this.chatState.loaded(m.chatId));
    // A chat cut off before an earlier restart is still interrupted until its
    // user continues it.
    for (const m of owned) {
      if (m.interrupted !== true) continue;
      this.interruptedChats.add(m.chatId);
      this.emitState(m.chatId);
    }
    this.hideArchivedWithLiveWork(owned);
    // Interrupted turns first: re-sending (or reattaching) one marks the chat
    // busy synchronously, so an overdue wake loaded after it is held until that
    // turn ends. Loaded first, the wake's own turn started ahead of the resend,
    // took the reattach marker for itself and killed the surviving runner
    // (2026-11-12, Mac restart).
    // Held chats are released first so the resend below is not itself held;
    // what was queued meanwhile then runs behind the reattached turn.
    const held = onDemand ? [] : [...this.awaitingRecovery];
    if (!onDemand) this.awaitingRecovery.clear();
    this.resumeInterruptedTurns(owned, lastTurnOutcomeByChatId, lastTurnLocalIdByChatId, !onDemand);
    for (const chatId of held) this.runHeldHead(chatId, 'startup recovery');
    const ownedIds = owned.map((m) => m.chatId);
    this.wake.loadAll(ownedIds);
    this.watch.loadAll(ownedIds);
    this.flagUnresumedInterruptions(owned);
    this.resumeDeferredGoalEvaluations(owned);
    this.ensureDelegateOrphanSweep();
  }

  /**
   * spec/04 § Goals — a goal's evaluation deferred on a running `patch_watch`
   * is re-checked by an in-memory poll timer (`armGoalWatchPoll`), which a
   * restart loses. The watch itself re-attaches, but with the turn long since
   * settled nothing would ever call `maybeEvaluateGoal` again, leaving the goal
   * "Working" with no checks until a human spoke. Re-arm the poll for every
   * active-goal chat still waiting on background work. A chat with a turn owed
   * again needs nothing: that turn settles into `maybeEvaluateGoal` itself.
   */
  private resumeDeferredGoalEvaluations(metas: ChatMeta[]): void {
    for (const m of metas) {
      const state = this.chatState.get(m.chatId);
      if (!state || state.goal === null || state.status !== 'active') continue;
      if (this.owedResend.has(m.chatId) || this.parkedTurns.has(m.chatId)) continue;
      if (this.watch.count(m.chatId) === 0 && !this.hasRunningDelegates(m.chatId)) continue;
      this.armGoalWatchPoll(m.chatId);
    }
  }

  /**
   * A chat hydrates `idle`, which every surface reads as "done". A turn the
   * previous process was cut off in the middle of, and that nothing re-sent
   * (no owed turn was recorded, or it was dropped), would therefore look like
   * it finished. Say it stopped partway instead (spec/12 § No fallbacks).
   */
  private flagUnresumedInterruptions(metas: ChatMeta[]): void {
    const interrupted = new Set(this.interruptedAtHydrate);
    this.interruptedAtHydrate.clear();
    for (const m of metas) {
      if (!interrupted.has(m.chatId) || m.status === 'deleted') continue;
      if (this.owedResend.has(m.chatId) || this.parkedTurns.has(m.chatId)) continue;
      // Known loss, said so (spec/12 § Continue): Interrupted with a Continue
      // action, not a failure and not an idle chat that reads as done.
      this.markInterrupted(m.chatId);
    }
  }

  /**
   * The chat's last turn was cut off because its process died with the machine
   * (spec/12 § Continue). Said in the chat as an inline line where the turn
   * stopped, kept across further restarts, and reported to the server as a
   * fact on `chat.state` so it shows Interrupted with a Continue action.
   */
  private markInterrupted(chatId: string): void {
    if (this.interruptedChats.has(chatId)) return;
    this.interruptedChats.add(chatId);
    this.opts.metaStore.update(chatId, (meta) => ({ ...meta, interrupted: true }));
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: RESTART_INTERRUPTION_MARKER,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
    });
    this.emitState(chatId);
    this.opts.logger.info({ chatId }, 'resume: the turn was cut off; the chat is interrupted');
    this.continueUnattendedChild(chatId);
  }

  /**
   * A background child (`patch_agent`) has no person watching it: its Interrupted
   * state is withheld from every surface and its parent is waiting on a result
   * that would never come. So a child cut off by a restart is continued here, the
   * same way Continue does, rather than left idle and silent (spec/12 § Continue).
   * A finished or user-paused child is left alone.
   */
  private continueUnattendedChild(chatId: string): void {
    const sub = this.chatState.get(chatId)?.subagent ?? this.opts.metaStore.read(chatId)?.subagent;
    if (!sub || sub.outcome !== undefined || sub.userPaused) return;
    this.opts.logger.info(
      { chatId },
      'resume: continuing a background child cut off by the restart',
    );
    void this.continueChat(chatId);
  }

  private clearInterrupted(chatId: string): void {
    if (!this.interruptedChats.delete(chatId)) return;
    this.opts.metaStore.update(chatId, (meta) => {
      const { interrupted: _gone, ...rest } = meta;
      return rest;
    });
  }

  /**
   * The ONE decision every path that sends an owed turn again goes through
   * (plan decision 22): Patch never re-sends what the provider already has.
   *
   * The provider holds the turn's prompt when the session the turn would
   * resume took it and answered: something the provider produced after the
   * turn's user message at `anchorSeq` (its reply, a tool call or result, its
   * thinking) carries a `nativeRef` naming the chat's current session, or, for
   * entries recorded before provider ids were kept, the provider produced
   * output after it while the chat still has a session. Then the turn
   * continues with a short visible message instead, and that message is an
   * ordinary entry of its own. Otherwise — refused before the provider took
   * it, or a session that has since been retired — the prompt is delivered
   * once more WITHOUT a second entry: the one already in the record is what
   * the model answers (`deliverDrawn`). Either way the record holds the
   * original message once.
   */
  private owedTurnInput(
    chatId: string,
    prompt: string,
    anchorSeq: number | undefined,
    cause: OwedTurnCause,
  ): { message: string; deliverDrawn?: number; continued: boolean } {
    if (anchorSeq === undefined || !this.providerHoldsTurn(chatId, anchorSeq)) {
      // Never received: delivered once more, under the entry it already has
      // (a turn never drawn is drawn now, as any first attempt is).
      return {
        message: prompt,
        ...(anchorSeq !== undefined ? { deliverDrawn: anchorSeq } : {}),
        continued: false,
      };
    }
    // Kept so a continue that lands on a session the provider has since lost
    // can still give the original prompt to the fresh one.
    this.continuedTurns.set(chatId, { prompt, anchorSeq });
    this.opts.logger.info(
      { chatId, anchorSeq, cause },
      'owed turn: the provider already has its prompt — continuing with a visible message instead of re-sending it',
    );
    return {
      message: continueOwedTurnMessage(cause, this.deliveredTail(chatId, anchorSeq)),
      continued: true,
    };
  }

  /** The end of the last assistant message recorded after `anchorSeq`: what the user actually saw. */
  private deliveredTail(chatId: string, anchorSeq: number): string | undefined {
    const meta = this.opts.metaStore.read(chatId);
    if (!meta) return undefined;
    const records = readTrackRecords(
      this.chatLog,
      chatId,
      meta,
      meta.activeBranchId ?? this.branchIdFor(chatId),
      anchorSeq - 1,
    );
    let text: string | undefined;
    for (const record of records) {
      if (record.seq <= anchorSeq) continue;
      const ev = record.rec.k === 'event' ? record.rec.event : undefined;
      if (ev?.type === 'chat.message' && ev.role === 'assistant' && ev.content.trim() !== '') {
        text = ev.content;
      }
    }
    return text === undefined ? undefined : text.trimEnd().slice(-DELIVERED_TAIL_CHARS);
  }

  /** Does the chat's current session already hold the turn drawn at `anchorSeq`? */
  private providerHoldsTurn(chatId: string, anchorSeq: number): boolean {
    const sessionId = this.chatState.get(chatId)?.sessionId;
    const meta = this.opts.metaStore.read(chatId);
    if (sessionId === undefined || !meta) return false;
    const records = readTrackRecords(
      this.chatLog,
      chatId,
      meta,
      meta.activeBranchId ?? this.branchIdFor(chatId),
      anchorSeq - 1,
    );
    for (const record of records) {
      if (record.seq < anchorSeq) continue;
      // A user message's id is the one Patch gave it before sending, so it says
      // nothing about whether the provider took the turn; only what the
      // provider produced does.
      const ev = record.rec.k === 'event' ? record.rec.event : undefined;
      if (ev?.type === 'chat.message' && ev.role === 'user') continue;
      if (record.nativeRef) {
        if (record.nativeRef.sessionId === sessionId) return true;
        continue;
      }
      if (!ev) continue;
      if (
        record.seq > anchorSeq &&
        ((ev.type === 'chat.message' && ev.role === 'assistant') ||
          ev.type === 'chat.tool_call' ||
          ev.type === 'chat.tool_result')
      )
        return true;
    }
    return false;
  }

  /**
   * Turns sent on as a continue message, by chat: the original prompt and its
   * bubble, for when the session it relied on turns out to be gone.
   */
  private readonly continuedTurns = new Map<string, { prompt: string; anchorSeq: number }>();

  /** `deliverDrawn` by `chatId\0localId`, from `sendInput` to the turn's run. */
  private readonly drawnDeliveries = new Map<string, number>();

  /**
   * Continue on an interrupted chat (`chat.continue_request`, spec/12 §
   * Continue): a visible message asking the agent to carry on, which reads in
   * the chat like any other message. A chat that is not interrupted (already
   * continued from another surface, or the turn was resumed) is left alone.
   */
  async continueChat(chatId: string): Promise<boolean> {
    if (!this.interruptedChats.has(chatId)) {
      this.opts.logger.info({ chatId }, 'continue: the chat is not interrupted; ignored');
      return false;
    }
    // Not awaited: `sendInput` settles when the whole turn does, and Continue
    // has done its part once the message is in. A start that fails is said in
    // the chat, not only in the log (spec/12 § No fallbacks).
    void this.sendInput({ chatId, message: CONTINUE_MESSAGE, localId: randomUUID() }).catch(
      (err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err);
        this.opts.logger.error({ chatId, err }, 'continue: the turn could not be started');
        this.failPreflight(chatId, 'sdk_error', `Continue could not start the turn: ${reason}`);
      },
    );
    return true;
  }

  /**
   * Chats archived before archiving meant stopped (2026-09-28) may still own
   * work — a pending self-wake, a running watch, an owed turn. Under the old
   * rules archived meant only "out of the way", which is what Hidden is now
   * (spec/04 § Hidden), so they move there. Runs before the wakes are re-armed:
   * an overdue wake fires on boot, and firing into an archived chat would put
   * it in the active list rather than back out of the way.
   *
   * Nothing written under the new rules can match — archiving stops all of it —
   * so on a host that has already run once this finds nothing.
   */
  private hideArchivedWithLiveWork(metas: ChatMeta[]): void {
    for (const m of metas) {
      const state = this.chatState.get(m.chatId);
      if (!state || state.status !== 'archived') continue;
      const live =
        this.wake.peek(m.chatId) !== null ||
        this.watch.count(m.chatId) > 0 ||
        (m.pendingTurns?.length ?? 0) > 0;
      if (!live) continue;
      state.status = 'active';
      state.archivedAt = null;
      state.hidden = true;
      this.opts.metaStore.update(m.chatId, (meta) => ({
        ...meta,
        status: 'active',
        archivedAt: null,
        hidden: true,
        updatedAt: meta.updatedAt,
      }));
      this.opts.logger.info({ chatId: m.chatId }, 'archived chat with live work moved to Hidden');
    }
  }

  /**
   * Restart catch-up for turns, the counterpart to the self-wake one above: put
   * back every turn the previous host was still running or holding in a queue
   * when it died (`pendingTurns`, written by `persistPendingTurns`).
   *
   * A host restart — which is the last thing every deploy does — kills the SDK
   * query mid-turn. The server sees the link drop and resolves those chats to
   * `errored` / `daemon_unavailable` ("Connection to the host was lost.
   * Message will resend."), and this is what makes that promise true — without
   * it the work simply stopped and waited for a human to notice and retype.
   *
   * A head turn the restart cut off is not re-sent: the chat shows it
   * Interrupted and Continue (or the automatic setting) carries it on with a
   * visible message. Any other owed turn goes through `owedTurnInput`: one the
   * provider already holds continues with a visible message, one it never
   * received is delivered under the entry it already has. Turns that were only
   * ever queued never began, so they go as they were.
   *
   * The head entry is trusted only as far as the chat's own log backs it up.
   * `persistPendingTurns` writes meta.json separately from (and after) the
   * log's own `turn.end` for the same turn, so a process killed between the
   * two — the log durably shows the turn finished, meta.json's clearing
   * rewrite never landed — leaves a stale head behind: the previous host's
   * `finally` block had already reached `completed`/`stopped` before it died,
   * meta.json just never heard about it. Resending that head as `'Carry on'`
   * would reprompt a conversation this chat's own transcript already shows as
   * finished, so it is dropped instead of resent. A `failed` outcome is not
   * this case — a turn parked for retry (`parkTurn`) closes its attempt as
   * `failed` and stays legitimately owed — and an unsettled (`interrupted`,
   * or no turn yet) outcome means the head really was cut off, so both resend
   * as before. Anything still queued behind a dropped head never ran either,
   * and goes out exactly as it would if it had been queue position two all
   * along — verbatim, no reminder.
   *
   * `completed`/`stopped` is not always THAT stale head, though: the same
   * `finally` that reaches a terminal outcome also re-persists `pendingTurns`
   * with the settled turn gone — so a crash in the gap between a turn
   * settling and `drainQueue` actually starting the one queued behind it
   * leaves THAT turn, never the settled one, sitting at `recorded[0]`. Both
   * cases read identically off `lastTurnOutcomeByChatId` alone (pendingTurns
   * non-empty, log says completed/stopped), so dropping `recorded[0]`
   * unconditionally loses a genuinely owed turn forever: nothing else will
   * ever resend it, and the chat is left showing whatever activity it last
   * broadcast — stuck "working" with nothing running (seen live 2026-10-15,
   * Mac Host Offline Issues chat, stuck 68 minutes). `recorded[0].localId` is
   * compared against the `localId` the log's own `turn.start` recorded for
   * the settled turn (`lastTurnLocalIdByChatId`): a match is the true stale
   * head and is dropped as before; a mismatch means `recorded[0]` is the
   * queued turn and goes out — like every other queued entry, verbatim, no
   * cut-off framing, since it never actually ran.
   */
  private resumeInterruptedTurns(
    metas: ChatMeta[],
    lastTurnOutcomeByChatId: Map<string, TurnOutcome | null>,
    lastTurnLocalIdByChatId: Map<string, string | undefined>,
    retireLeftovers = true,
  ): void {
    const durable = this.opts.durableTurns;
    // Every turn directory the previous host left. Each is claimed below by the
    // chat whose head turn it is, and whatever is left over is retired.
    const unclaimed = new Set(durable ? listTurnDirs(durable) : []);
    try {
      this.resumeEach(metas, lastTurnOutcomeByChatId, lastTurnLocalIdByChatId, unclaimed);
    } finally {
      // A chat opened on demand claims only its own turn: the directories left
      // over belong to chats it knows nothing about, and are live runners.
      if (!retireLeftovers) unclaimed.clear();
      for (const chatId of unclaimed) {
        this.opts.logger.warn(
          { chatId },
          'resume: a durable turn on disk belongs to no owed turn; ending it',
        );
        if (!durable) continue;
        // One unreadable folder must not stop the rest being retired.
        try {
          retireTurn(turnDirFor(durable, chatId));
        } catch (err) {
          this.opts.logger.error(
            { chatId, dir: turnDirFor(durable, chatId), err },
            'resume: could not retire a leftover durable turn (unreadable turn files); it is left on disk',
          );
        }
      }
    }
  }

  private resumeEach(
    metas: ChatMeta[],
    lastTurnOutcomeByChatId: Map<string, TurnOutcome | null>,
    lastTurnLocalIdByChatId: Map<string, string | undefined>,
    unclaimed: Set<string>,
  ): void {
    for (const m of metas) {
      const recorded = m.pendingTurns;
      if (!recorded || recorded.length === 0) continue;
      const waitingHead = recorded[0]?.waitingFor;
      if (waitingHead === 'credit') {
        const [head] = recorded;
        if (head) {
          this.parkedTurns.set(m.chatId, head);
          this.rateLimitPendingTurns.set(m.chatId, head);
          if (head.limitNext !== undefined) this.limitNext.set(m.chatId, head.limitNext);
          // The same hold as before the restart: the limit, its account and reset.
          if (head.limit !== undefined) this.limitHolds.set(m.chatId, head.limit);
          // The turns queued behind it were owed too; put them back in order.
          for (const q of recorded.slice(1)) {
            this.enqueueQueued(
              m.chatId,
              q.message,
              q.localId ?? randomUUID(),
              q.fork,
              q.origin,
              q.retryOfSeq,
              q.jobTrigger,
              undefined,
              undefined,
              { text: q.message },
            );
          }
        }
        this.opts.logger.info(
          { chatId: m.chatId, turns: recorded.length },
          'resume: credit-blocked turn remains parked; restart did not interrupt it',
        );
        continue;
      }
      // `waitingFor: 'retry'` falls through to the re-send below: the turn was
      // parked for a 10s/30s/90s transient-error retry, and a host that went
      // down inside that window (a reboot) owes it just as much as one cut off
      // mid-query. Its failed attempt never produced a reply, so it goes back
      // verbatim (`headIsInterrupted` below), not with the cut-off framing.
      // Hosts predating `waitingFor` persisted every parked attempt in the
      // same shape as a genuinely running turn. The chat log is the durable
      // discriminator: a process killed mid-query leaves `interrupted` (or no
      // turn.end), whereas a retry/credit attempt that had already ended is
      // `failed`. A restart did not interrupt that failed attempt, so do not
      // manufacture a new attempt merely because the host came back up.
      // Clear the legacy owed marker; current hosts persist an explicit reason
      // and credit waits take the branch above.
      if (waitingHead === undefined && lastTurnOutcomeByChatId.get(m.chatId) === 'failed') {
        this.opts.metaStore.update(m.chatId, (meta) => ({
          ...meta,
          pendingTurns: [],
          updatedAt: this.opts.now(),
        }));
        this.opts.logger.info(
          { chatId: m.chatId },
          'resume: legacy failed turn left failed; restart did not interrupt it',
        );
        continue;
      }
      // Clear the marker BEFORE re-sending: each resumed turn re-persists itself
      // the moment it starts running, so a second interruption is still caught,
      // while a turn that somehow takes the host down with it is not retried
      // forever.
      this.opts.metaStore.update(m.chatId, (meta) => ({
        ...meta,
        pendingTurns: [],
        updatedAt: this.opts.now(),
      }));
      if (m.status === 'deleted') {
        this.opts.logger.info(
          { chatId: m.chatId, turns: recorded.length },
          'resume: chat was deleted while running; dropping its interrupted turns',
        );
        continue;
      }
      const settledOutcome = lastTurnOutcomeByChatId.get(m.chatId);
      // The log showing `completed`/`stopped` only makes `recorded[0]` a stale
      // resend when it IS the turn that settled — true of the ORIGINAL crash
      // this guards (meta.json's clearing rewrite lost a race with the log's
      // own turn.end) but false whenever that rewrite WON the race and then a
      // later crash caught the chat between dispatching that settled turn and
      // starting the one queued behind it: `persistPendingTurns` already
      // dropped the settled turn from the list, so `recorded[0]` is that
      // queued turn — a different one — and must go out, not be dropped.
      // `settledLocalId === undefined` (no matching `turn.start` found, or a
      // chat predating `localId`) falls back to the old, conservative read.
      const settledLocalId = lastTurnLocalIdByChatId.get(m.chatId);
      const settledTerminally = settledOutcome === 'completed' || settledOutcome === 'stopped';
      const headAlreadySettled =
        settledTerminally &&
        (settledLocalId === undefined || recorded[0]?.localId === settledLocalId);
      const pending = headAlreadySettled ? recorded.slice(1) : recorded;
      if (headAlreadySettled) {
        this.opts.logger.info(
          { chatId: m.chatId, outcome: settledOutcome },
          'resume: the recorded head turn already settled per the chat log; dropping the stale resend',
        );
      }
      if (pending.length === 0) continue;
      this.opts.logger.info(
        { chatId: m.chatId, turns: pending.length },
        'resume: re-sending turns interrupted by the previous host',
      );
      // pendingDecisions.ts: a question or permission the cut-off turn was
      // blocked on died with its process. The record is cleared, not turned
      // into hidden text for the agent (spec/12 § Continue): nothing is added to
      // a turn unseen, and the user sees the turn stopped where it did.
      const chatDir = dirname(this.opts.metaStore.pathFor(m.chatId));
      // spec/02 § Turns outlive the host — the head turn may still be running
      // under its runner. Then it is carried on, not cut off: it goes back
      // verbatim and reattaches, and a permission it was waiting on is asked
      // again by the reattached turn itself.
      let reattach = false;
      // The id the head turn is re-sent under. A turn that never had one (a
      // spawn prompt) gets it here, once, so the reattach marker names the very
      // id the re-send runs with.
      const resendLocalId = pending[0]?.localId ?? randomUUID();
      const turnsConfig = this.opts.durableTurns;
      if (
        turnsConfig &&
        unclaimed.has(m.chatId) &&
        !headAlreadySettled &&
        waitingHead !== 'retry'
      ) {
        let disk: ReturnType<typeof inspectTurnDir>;
        try {
          disk = inspectTurnDir(turnDirFor(turnsConfig, m.chatId));
        } catch (err) {
          // A corrupt turn file: this chat's turn is treated as cut off, and the
          // folder stays in `unclaimed` so it still gets a retire attempt.
          this.opts.logger.error(
            { chatId: m.chatId, dir: turnDirFor(turnsConfig, m.chatId), err },
            'resume: the durable turn folder is unreadable; treating the turn as cut off',
          );
          disk = undefined;
        }
        const head = pending[0];
        if (disk && disk.state !== 'lost' && disk.localId === head?.localId) {
          unclaimed.delete(m.chatId);
          stampTurnLocalId(disk.dir, resendLocalId);
          this.durableAttach.set(m.chatId, { consumed: disk.consumed, localId: resendLocalId });
          if (disk.accountId !== undefined) this.durableAccount.set(m.chatId, disk.accountId);
          reattach = true;
          this.opts.logger.info(
            { chatId: m.chatId, state: disk.state },
            'resume: the turn survived the restart; reattaching to it',
          );
        } else {
          this.opts.logger.warn(
            { chatId: m.chatId, state: disk?.state, diskLocalId: disk?.localId },
            'resume: the durable turn on disk is not carried on (runner gone or another turn); it was cut off',
          );
        }
      }
      // A request the previous process was holding open died with it (its gate
      // was an in-memory promise). The server keeps a request open until its
      // host says it is resolved, so say so now: without this the chat reads
      // "waiting on you" forever for a question nobody can answer.
      for (const rec of readPendingDecisions(chatDir)) {
        this.emit({
          type: 'chat.permission_response',
          chatId: m.chatId,
          requestId: rec.requestId,
          approve: false,
          decision: 'deny',
        });
      }
      clearAllPendingDecisions(chatDir);
      // `pending[0]` is the genuinely-interrupted head only when the chat log
      // shows no terminal outcome at all for the last turn — a crash really
      // did cut it off mid-flight. Whenever the log instead shows the last
      // turn ending `completed`/`stopped`, `pending[0]` never began: either
      // the stale head WAS dropped above (this is what was queued behind it)
      // or it survived the drop because it is a genuinely different, queued
      // turn (the race `headAlreadySettled` now accounts for) — both go back
      // verbatim, not with the cut-off framing.
      const headIsInterrupted = !settledTerminally && waitingHead !== 'retry' && !reattach;
      for (const [i, turn] of pending.entries()) {
        // The cut-off turn is not re-sent, with a hidden reminder or otherwise:
        // the chat shows it Interrupted and the user (or the automatic
        // setting) continues it with a visible message (spec/12 § Continue).
        if (i === 0 && headIsInterrupted) {
          this.markInterrupted(m.chatId);
          continue;
        }
        // A turn the provider already holds (a head that was waiting on a
        // retry when the host stopped) continues with a visible message; one
        // only queued has no bubble yet and goes as it was. A reattached turn
        // is the same turn still running and goes verbatim to reattach.
        const input: { message: string; deliverDrawn?: number; retryOfSeq?: number } = reattach
          ? {
              message: turn.message,
              ...(turn.retryOfSeq !== undefined ? { retryOfSeq: turn.retryOfSeq } : {}),
            }
          : this.owedTurnInput(m.chatId, turn.message, turn.retryOfSeq, 'restart');
        const message = input.message;
        // Deliberately not awaited, and deliberately issued in one synchronous
        // pass: `sendInput` sets the chat's `pumping` guard before its first
        // await, so the second and later turns here see a live pump and queue
        // behind the first in their original order — exactly where they were.
        this.owedResend.add(m.chatId);
        if (i === 0) {
          this.resumeOwed.set(m.chatId, turn);
          this.persistPendingTurns(m.chatId);
        }
        void this.sendInput({
          chatId: m.chatId,
          message,
          localId: i === 0 ? resendLocalId : (turn.localId ?? randomUUID()),
          // The chat's accepted localIds are in its history log, so this
          // original id is already "seen" — say it is a re-send, not a
          // surface redelivery (see `SendInputOptions.redeliver`).
          redeliver: true,
          ...(turn.fork ? { fork: turn.fork } : {}),
          // spec/09 § Whose turn it was — the turn is resumed as what it was
          // when the previous host died. A self-wake killed mid-tick by a
          // deploy must not come back as a user turn and ring the doorbell.
          ...(turn.origin ? { origin: turn.origin } : {}),
          // spec/12 § A turn is owed until it settles — this turn already has a
          // bubble on every surface, from the attempt the dead host drew, so
          // the re-send NAMES it rather than asking for a second one. Absent
          // only on a turn interrupted before its `chat.message` ever landed
          // (nothing was drawn, so there is nothing to fold into).
          // EXCEPT a turn the restart cut off: retry-in-place is for a person
          // choosing to re-run a turn. Folding a restart's re-send into the
          // original bubble hid everything between attempts behind the pager
          // (spec/12 § Restart interruptions), so it draws as its own message.
          ...(input.retryOfSeq !== undefined ? { retryOfSeq: input.retryOfSeq } : {}),
          ...(input.deliverDrawn !== undefined ? { deliverDrawn: input.deliverDrawn } : {}),
          // spec/14 § Job trigger turn — resumed as what it was, same as `origin`.
          ...(turn.jobTrigger ? { jobTrigger: turn.jobTrigger } : {}),
        }).catch((err: unknown) => {
          // Said in the chat, not only in the log: the turn was owed and did not
          // start, and a chat left idle with no word is indistinguishable from
          // one that finished.
          const reason = err instanceof Error ? err.message : String(err);
          this.opts.logger.error(
            { chatId: m.chatId, err },
            'resume: interrupted turn could not be re-sent',
          );
          this.failPreflight(
            m.chatId,
            'sdk_error',
            `The turn cut off by the host restart could not be restarted: ${reason}`,
          );
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Self-wake (spec/02 § Self-wake)

  /**
   * Schedule (or REPLACE) a self-wake for a chat: deliver `message` back into
   * THIS chat after a delay. Exactly one of `in` (relative duration), `at`
   * (absolute ISO timestamp), or `every` alone (recurring — see below) fixes
   * the first fire. Optional `notAfter` (ISO) bounds validity — a wake that
   * would fire past it is dropped. Returns the resolved fire time.
   *
   * `every` (relative duration, same grammar as `in`) makes this a LOOP
   * (`patch_loop`, spec/02 § Self-wake): the host re-arms `fireAt = now +
   * every` on every fire instead of clearing the record, so the cadence does
   * not depend on the agent (or a surface) re-arming it each tick. `every` may
   * be given alone (first fire after one interval) or alongside `in`/`at` (an
   * explicit first fire, then that cadence thereafter).
   */
  scheduleWake(
    chatId: string,
    opts: {
      in?: string | number;
      at?: string;
      every?: string | number;
      message: string;
      notAfter?: string;
    },
  ): { fireAt: number; unchanged?: true; replaced?: WakeRecord } {
    if (!this.chatState.get(chatId) && !this.opts.metaStore.read(chatId)) {
      throw new ChatNotFoundError(chatId);
    }
    const message = opts.message.trim();
    if (!message) throw new Error('scheduleWake: message is required');
    const hasIn = opts.in !== undefined && opts.in !== '';
    const hasAt = opts.at !== undefined && opts.at !== '';
    const hasEvery = opts.every !== undefined && opts.every !== '';
    if (hasIn && hasAt) {
      throw new Error("scheduleWake: provide exactly one of 'in' or 'at'");
    }
    if (!hasIn && !hasAt && !hasEvery) {
      throw new Error("scheduleWake: provide exactly one of 'in' or 'at'");
    }
    const every = hasEvery ? parseDelayMs(opts.every!) : undefined;
    // A loop needs an interval. Zero (or a fraction that rounds to it) is not
    // one: its record fails its own schema when the timer reads it back, and
    // the loop is dropped without ever firing after being reported as armed.
    if (every !== undefined && every <= 0) {
      throw new Error(`scheduleWake: 'every' must be longer than zero, got ${String(opts.every)}`);
    }
    let fireAt: number;
    if (hasIn) {
      fireAt = this.opts.now() + parseDelayMs(opts.in!);
    } else if (hasAt) {
      const t = Date.parse(opts.at!);
      if (Number.isNaN(t)) throw new Error(`scheduleWake: invalid 'at' timestamp: ${opts.at}`);
      fireAt = t;
    } else {
      // `every` alone: the first fire is one interval out, same as every
      // subsequent one.
      fireAt = this.opts.now() + every!;
    }
    let notAfter: number | undefined;
    if (opts.notAfter !== undefined && opts.notAfter !== '') {
      const na = Date.parse(opts.notAfter);
      if (Number.isNaN(na)) throw new Error(`scheduleWake: invalid 'notAfter': ${opts.notAfter}`);
      notAfter = na;
    }
    const prior = this.wake.peek(chatId);
    // Re-arming the identical loop (same message, cadence, cutoff; no explicit
    // first fire) must not push the next fire time forward — an agent that
    // re-arms to "confirm" would otherwise starve the loop for ever.
    if (
      prior &&
      every !== undefined &&
      !hasIn &&
      !hasAt &&
      prior.every === every &&
      prior.message === message &&
      prior.notAfter === notAfter
    ) {
      return { fireAt: prior.fireAt, unchanged: true };
    }
    const rec: WakeRecord = {
      chatId,
      message,
      fireAt,
      createdAt: this.opts.now(),
      ...(notAfter !== undefined ? { notAfter } : {}),
      ...(every !== undefined ? { every } : {}),
    };
    this.wake.schedule(rec);
    this.opts.logger.info({ chatId, fireAt, notAfter, every }, 'wake: scheduled');
    // Surfaces show the pending wake as a bar above the chat, so an armed (or
    // replaced) wake must reach them immediately — not at the next unrelated
    // state change (spec/02 § Self-wake, "Visible, never invisible").
    this.emitState(chatId);
    return prior ? { fireAt, replaced: prior } : { fireAt };
  }

  /**
   * Is this chat stalled on credit, so a self-wake delivered now would only
   * stack behind the turn that failed?
   *
   * Three shapes: blocked by a limit, parked with a turn owed, or ERRORED on a
   * spent account (`lastError.outOfCredit`, no park or timer). The third was
   * missing: a loop's wakes kept landing in such a chat, one per tick, and
   * were all replayed at once when credit returned — the agent saw a pile of
   * identical wake turns and ended its own loop.
   */
  private isWaitingOnCredit(chatId: string): boolean {
    if (
      this.limitBlocks.has(chatId) ||
      this.rateLimitPendingTurns.has(chatId) ||
      this.rateLimitTimers.has(chatId)
    ) {
      return true;
    }
    if (this.runs.has(chatId)) return false;
    const last =
      (this.opts.metaStore.read(chatId)?.lastError as ChatLastError | undefined) ??
      this.chatState.get(chatId)?.lastError;
    // Same cutoff as the resume sweep: a failure older than that is never
    // resumed, so holding wakes for it would hold them for ever.
    return last?.outOfCredit === true && this.opts.now() - last.at <= STALE_RETRY_CUTOFF_MS;
  }

  /** Cancel a chat's pending self-wake (stop the loop). Returns whether one existed. */
  cancelWake(chatId: string): boolean {
    const had = this.wake.cancel(chatId);
    // Re-emit so the wake bar clears on every surface the moment the loop stops.
    this.emitState(chatId);
    return had;
  }

  /** The chat's pending self-wake, or null (introspection / tests). */
  peekWake(chatId: string): WakeRecord | null {
    return this.wake.peek(chatId);
  }

  /**
   * Deliver a fired wake into its chat as a new user turn. Lazy-hydrates a chat
   * that's on disk but not in memory; drops silently if the chat was deleted.
   * The `[wake]` prefix rides in the message (data, not directive) so the agent
   * knows the turn came from its own timer, not the user.
   */
  private async deliverWake(chatId: string, message: string): Promise<void> {
    if (!this.chatState.get(chatId)) {
      const meta = this.opts.metaStore.read(chatId);
      if (!meta) {
        this.opts.logger.warn({ chatId }, 'wake: chat gone, dropping');
        return;
      }
      this.chatState.hydrate([meta]);
      this.hydratedFromDisk.add(chatId);
      this.stampMissingPermissionMode(chatId);
    }
    // The wake file is already cleared by the time we get here (one-shot), so
    // this emit is what takes the bar down as the woken turn lands.
    this.emitState(chatId);
    // spec/09 § Whose turn it was — the chat woke ITSELF. This is the loop that
    // checks something every few minutes, and it is the reason the rule exists:
    // the turn runs normally, it just does not ring the doorbell when it ends.
    await this.sendInput({ chatId, message, localId: randomUUID(), origin: 'machine' });
  }

  /**
   * Start a durable background task for a chat (patch_watch). `cwd` defaults
   * to the chat's own folder when omitted — the common case, since most
   * watched commands are just "keep building/testing in this chat's project".
   */
  startWatch(
    chatId: string,
    opts: {
      command: string;
      description: string;
      timeoutSec: number;
      checkInSec?: number;
      wakeOnMatch?: string;
      rerunOnReboot?: boolean;
      cwd?: string;
    },
  ): WatchRecord {
    const state = this.chatState.get(chatId);
    const meta = this.opts.metaStore.read(chatId);
    if (!state && !meta) throw new ChatNotFoundError(chatId);
    const cwd = opts.cwd && opts.cwd.length > 0 ? opts.cwd : (state?.folder ?? meta?.folder);
    if (!cwd) {
      throw new Error(`startWatch: could not resolve a cwd for chat ${chatId}`);
    }
    const rec = this.watch.start({
      chatId,
      command: opts.command,
      description: opts.description,
      cwd,
      timeoutSec: opts.timeoutSec,
      ...(opts.checkInSec !== undefined ? { checkInSec: opts.checkInSec } : {}),
      ...(opts.wakeOnMatch !== undefined ? { wakeOnMatch: opts.wakeOnMatch } : {}),
      ...(opts.rerunOnReboot !== undefined ? { rerunOnReboot: opts.rerunOnReboot } : {}),
    });
    this.opts.logger.info({ chatId, taskId: rec.taskId }, 'watch: started');
    // spec/02 § Background task completions — a launch starts work the turn
    // will not wait for, so the sidebar's count (chat.state.backgroundTasks,
    // now read straight off watch.count) must move NOW, not at the next turn
    // settle: a chat that goes idle before this is announced would show the
    // finished tick while the watched command is still running.
    this.emitState(chatId);
    return rec;
  }

  /** The periodic background-task check-in: how often, and the prompt the owning agent is sent. */
  private watchCheckIn = { intervalMs: DEFAULT_CHECK_IN_MS, prompt: DEFAULT_CHECK_IN_PROMPT };

  setWatchCheckIn(cfg: { intervalMs: number; prompt: string }): void {
    if (!(cfg.intervalMs > 0) || cfg.prompt.trim() === '') {
      throw new Error('setWatchCheckIn: intervalMs must be positive and prompt non-empty');
    }
    this.watchCheckIn = cfg;
  }

  /** Every watch this chat has running or recently ended (patch_watch_list). */
  listWatch(chatId: string): (WatchRecord & WatchProgress & { nextCheckInAt?: number })[] {
    return this.watch.list(chatId).map((rec) => ({
      ...rec,
      ...readProgress(rec.outputFile),
      ...(rec.status === 'running' ? { nextCheckInAt: this.watch.nextCheckInAt(rec) } : {}),
    }));
  }

  /** A task's combined stdout+stderr (patch_watch_output). */
  watchOutput(chatId: string, taskId: string, tail?: number): string {
    return this.watch.output(chatId, taskId, tail);
  }

  /** Change how often a running task's owning agent is checked in with (the bar's control). */
  setWatchTaskCheckIn(chatId: string, taskId: string, checkInSec: number): boolean {
    return this.watch.setCheckIn(chatId, taskId, checkInSec);
  }

  /** Kill a running task's whole process group (patch_watch_stop). */
  stopWatch(chatId: string, taskId: string): boolean {
    const stopped = this.watch.stop(chatId, taskId);
    // Mirrors startWatch: the count must drop the moment a kill actually
    // lands, not wait for the chat's next turn to settle.
    if (stopped) this.emitState(chatId);
    return stopped;
  }

  // ---- Browser (spec/02 § Browser, spec/06 § Browser tools) ---------------
  // Thin passthroughs to BrowserManager, same shape as the watch methods
  // above. `chatId` is carried through to the tab (BrowserManager's
  // `ownerChatId`) for a future "Browsing <site>" status row — this step
  // emits no new chat state itself.

  /** `patch_browser_open`. */
  async browserOpen(chatId: string, url: string, profile?: BrowserProfile): Promise<OpenResult> {
    return this.browser.open({ url, ...(profile ? { profile } : {}), chatId });
  }

  /** `patch_browser_read`. */
  browserRead(tabId: string, opts?: Parameters<BrowserManager['read']>[1]): Promise<ReadResult> {
    return this.browser.read(tabId, opts);
  }

  /** The chat's browser, as its surfaces show it beside Watch and Stop (`patch.browser_view.status`). */
  private emitBrowserStatus(chatId: string): void {
    const st = this.browser.statusForChat(chatId);
    this.emit({
      type: 'patch.browser_view.status',
      chatId,
      active: st.active,
      ...(st.action ? { action: st.action } : {}),
      tabs: st.tabs.map(({ tabId, url, handedOff, driver, cursor, appTarget }) => ({
        tabId,
        url,
        handedOff,
        ...(driver === 'user' ? { driver } : {}),
        ...(cursor ? { cursor } : {}),
        ...(appTarget ? { appTarget } : {}),
      })),
      ...(st.openedAt !== undefined ? { since: st.openedAt } : {}),
    });
  }

  /** `patch.browser_view.stop` from a surface: the user stops this chat's browsing. */
  async browserViewStop(chatId: string): Promise<void> {
    try {
      await this.browser.stopChat(chatId);
    } catch (err) {
      this.opts.logger.warn({ chatId, err }, 'browser: stop for chat failed');
    }
  }

  /** `patch_browser_navigate`. */
  browserNavigate(tabId: string, action: 'goto' | 'back' | 'forward' | 'reload', url?: string) {
    return this.browser.navigate(tabId, action, url);
  }

  /** `patch_browser_switch_tab`. */
  browserSwitchTab(tabId: string) {
    return this.browser.switchTo(tabId);
  }

  /** `patch_browser_wait`. */
  browserWait(tabId: string, c: Parameters<BrowserManager['waitFor']>[1]) {
    return this.browser.waitFor(tabId, c);
  }

  /** `patch_browser_interact`. */
  browserInteract(tabId: string, req: Parameters<BrowserManager['interact']>[1]) {
    return this.browser.interact(tabId, req);
  }

  /** `patch_browser_dialog`. */
  browserDialog(tabId: string, req: { accept?: boolean; promptText?: string }) {
    return this.browser.dialog(tabId, req);
  }

  /** `patch_browser_downloads`. */
  browserDownloads(tabId: string | undefined, waitMs?: number) {
    return this.browser.downloadsOf(tabId, waitMs);
  }

  /** `patch_browser_state`. */
  browserState(
    tabId: string,
    req:
      | { action: 'get'; domain?: string }
      | {
          action: 'set';
          cookies?: Array<Record<string, unknown>>;
          origins?: StorageState['origins'];
          localStorage?: Record<string, string>;
        }
      | { action: 'save'; path: string; domain?: string }
      | { action: 'load'; path: string }
      | { action: 'clear'; cookies?: boolean; localStorage?: boolean },
  ): Promise<unknown> {
    switch (req.action) {
      case 'get':
        return this.browser.stateGet(tabId, req.domain);
      case 'set': {
        const { action: _a, ...state } = req;
        return this.browser.stateSet(tabId, state);
      }
      case 'save':
        return this.browser.stateSave(tabId, req.path, req.domain);
      case 'load':
        return this.browser.stateLoad(tabId, req.path);
      case 'clear':
        return this.browser.stateClear(tabId, req).then(() => ({}));
    }
  }

  /** `patch_browser_eval`. */
  browserEval(tabId: string, expression: string, frameUrl?: string) {
    return this.browser.evaluate(tabId, expression, frameUrl ? { frameUrl } : {});
  }

  /** `patch_browser_console`. */
  browserConsole(tabId: string, opts: Parameters<BrowserManager['consoleMessages']>[1]) {
    return this.browser.consoleMessages(tabId, opts);
  }

  /** `patch_browser_network`. */
  async browserNetwork(
    tabId: string,
    opts: Parameters<BrowserManager['networkRequests']>[1] & { bodyOf?: number },
  ) {
    if (opts?.bodyOf !== undefined)
      return { body: await this.browser.responseBody(tabId, opts.bodyOf) };
    return { requests: this.browser.networkRequests(tabId, opts) };
  }

  /** `patch_browser_viewport`. */
  browserViewport(tabId: string, req: Parameters<BrowserManager['setViewport']>[1]) {
    return this.browser.setViewport(tabId, req);
  }

  /** `patch_browser_click`. */
  browserClick(tabId: string, ref: string): Promise<void> {
    return this.browser.click(tabId, ref);
  }

  /** `patch_browser_type`. */
  browserType(tabId: string, ref: string, text: string, submit?: boolean): Promise<void> {
    return this.browser.type(tabId, ref, text, submit !== undefined ? { submit } : undefined);
  }

  /** `patch_browser_fill_form`. */
  browserFillForm(tabId: string, fields: { ref: string; value: string }[]): Promise<void> {
    return this.browser.fillForm(tabId, fields);
  }

  /** `patch_browser_select`. */
  browserSelect(tabId: string, ref: string, value: string): Promise<void> {
    return this.browser.select(tabId, ref, value);
  }

  /** `patch_browser_upload`. */
  browserUpload(tabId: string, filePaths: string[], ref?: string): Promise<void> {
    return this.browser.upload(tabId, filePaths, ref);
  }

  /** `patch_browser_screenshot`. */
  browserScreenshot(
    tabId: string,
    opts?: { ref?: string; fullPage?: boolean },
  ): Promise<{ data: string; mimeType: string }> {
    return this.browser.screenshot(tabId, opts);
  }

  /**
   * Computer use is off by default. A standing "Always allow" (host.json) lets
   * every chat through; otherwise the first use in a chat asks Deny / Allow /
   * Always allow ("Always allow" arrives as the permission card's
   * session-allow, and is stored for the whole host rather than the session).
   * Allow covers the rest of THIS chat. Deny throws, so the tool call fails
   * with the reason — no fallback to acting anyway.
   */
  private async requireComputerUse(chatId: string): Promise<void> {
    if (this.opts.computerUse?.alwaysAllowed()) return;
    if (this.computerUseAllowedChats.has(chatId)) return;
    const result = await this.requestPermission(
      chatId,
      COMPUTER_USE_TOOL,
      {},
      'Let this chat click, drag, scroll and press keys in the agent browser by screen position.',
    );
    if (!result.approve) {
      throw new Error(
        result.denyMessage ?? 'Computer use was denied by the user. Do not retry; ask them first.',
      );
    }
    this.computerUseAllowedChats.add(chatId);
    if (result.sessionAllow === true) this.opts.computerUse?.setAlwaysAllowed();
  }

  private readonly computerUseAllowedChats = new Set<string>();

  /** `patch_browser_mouse` — acts, then returns a fresh screenshot plus its viewport size. */
  async browserMouse(
    chatId: string,
    tabId: string,
    req: PointerRequest,
  ): Promise<{ data: string; mimeType: string; width: number; height: number }> {
    await this.requireComputerUse(chatId);
    await this.browser.pointer(tabId, req);
    return this.browserScreenshotWithSize(tabId);
  }

  /** `patch_browser_key` — acts, then returns a fresh screenshot plus its viewport size. */
  async browserKey(
    chatId: string,
    tabId: string,
    keys: string[],
  ): Promise<{ data: string; mimeType: string; width: number; height: number }> {
    await this.requireComputerUse(chatId);
    await this.browser.pressKeys(tabId, keys);
    return this.browserScreenshotWithSize(tabId);
  }

  private async browserScreenshotWithSize(
    tabId: string,
  ): Promise<{ data: string; mimeType: string; width: number; height: number }> {
    const shot = await this.browser.screenshot(tabId);
    return { ...shot, ...(await this.browser.viewport(tabId)) };
  }

  /**
   * `patch_browser_handoff` — the user takes the tab over. Resolves with the
   * outcome and an address stripped of its query; nothing the user sees or
   * types is returned.
   */
  browserHandoff(args: {
    chatId: string;
    tabId: string;
    reason: string;
    callbackPort?: number;
    timeoutMs?: number;
  }): Promise<HandoffResult> {
    return this.browserHandoff_.request(args);
  }

  /** `patch_browser_handoff` with `share`: the user reviews the tab; the agent is not blocked. */
  browserShare(args: { chatId: string; tabId: string; reason: string }): Promise<ShareResult> {
    return this.browserHandoff_.share(args);
  }

  /** `patch.browser_view.watch` from a surface. */
  browserViewWatch(
    chatId: string,
    tabId: string | undefined,
    watch: boolean,
    view: { viewerId?: string; viewport?: { width: number; height: number; scale: number } } = {},
  ): void {
    this.browserHandoff_.watch(chatId, tabId, watch, view);
  }

  /** `patch.browser_view.input` from a surface: the user's own input, never logged. */
  browserViewInput(chatId: string, tabId: string, input: BrowserViewInput): Promise<void> {
    return this.browserHandoff_.viewInput(chatId, tabId, input);
  }

  /** `patch.browser_view.open` from a surface: a tab the person drives, at the address they typed. */
  async browserViewOpen(chatId: string, address: string): Promise<void> {
    try {
      await this.browserHandoff_.open(chatId, address);
    } catch (err) {
      this.opts.logger.warn({ chatId, err }, 'browser view: could not open the typed address');
    }
  }

  /** `patch.browser_view.drive` from a surface: Take over / Hand back. */
  browserViewDrive(chatId: string, tabId: string, driver: 'agent' | 'user'): void {
    try {
      this.browserHandoff_.drive(chatId, tabId, driver);
    } catch (err) {
      this.opts.logger.warn({ chatId, tabId, err }, 'browser view: drive failed');
    }
  }

  /** `patch.browser_handoff.input` from a surface. */
  browserHandoffInput(
    chatId: string,
    handoffId: string,
    input: BrowserHandoffInput,
  ): Promise<void> {
    return this.browserHandoff_.input(chatId, handoffId, input);
  }

  /** `patch.browser_handoff.control` from a surface. */
  browserHandoffControl(chatId: string, action: 'done' | 'cancel', handoffId: string): void {
    this.browserHandoff_.control(chatId, action, handoffId);
  }

  /** `patch_browser_tabs`. */
  browserTabs(): Promise<TabInfo[]> {
    return this.browser.tabs();
  }

  /** Settings → Computer use: is the agent driving this host right now? */
  computerUseStatus(): ComputerUseStatus {
    return this.browser.status();
  }

  /** Settings → Computer use → Stop. Returns how many windows it closed. */
  computerUseStop(): Promise<number> {
    return this.browser.stop();
  }

  /** `patch_browser_close`. */
  browserClose(tabId: string): Promise<void> {
    return this.browser.close(tabId);
  }

  /** Release Patch-owned browser renderers once a chat has no turn left to run. */
  private closeBrowserWork(chatId: string): void {
    void this.browser.closeOwnedByChat(chatId).catch((err: unknown) => {
      this.opts.logger.warn({ chatId, err }, 'browser: failed to close completed chat work');
    });
  }

  /**
   * Deliver a watch's completion into its chat as a new user turn. Mirrors
   * `deliverWake` exactly — lazy-hydrates a chat that's on disk but not in
   * memory; drops silently if the chat was deleted.
   */
  private async deliverWatch(chatId: string, message: string): Promise<void> {
    if (!this.chatState.get(chatId)) {
      const meta = this.opts.metaStore.read(chatId);
      if (!meta) {
        this.opts.logger.warn({ chatId }, 'watch: chat gone, dropping completion');
        return;
      }
      this.chatState.hydrate([meta]);
      this.hydratedFromDisk.add(chatId);
      this.stampMissingPermissionMode(chatId);
    }
    // A chat the user hid to wait for this event comes back when it happens,
    // whether or not the agent remembers to say so (spec/04 § Hidden).
    if (
      this.chatState.get(chatId)?.hidden &&
      this.opts.metaStore.read(chatId)?.hiddenByUser === true
    ) {
      await this.setHidden(chatId, false);
    }
    await this.sendInput({ chatId, message, localId: randomUUID(), origin: 'machine' });
  }

  /**
   * Read the first user message of a chat's persisted transcript and return a
   * cleaned one-line preview snippet, or null if none is readable. Used to
   * backfill `preview` for chats created before the field existed (G2-d4).
   */
  private firstUserPreviewFromHistory(chatId: string): string | null {
    try {
      const hist = this.readHistory({ chatId, fromSeq: 0, limit: 20 });
      for (const ev of hist.events) {
        if (ev.type !== 'chat.message') continue;
        if ((ev as { role?: string }).role !== 'user') continue;
        const content = (ev as { content?: unknown }).content;
        if (typeof content !== 'string') continue;
        const snippet = makePreviewSnippet(content);
        if (snippet !== null) return snippet;
      }
    } catch {
      // Unreadable transcript — keep the folder-derived label.
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Public action interface (server WS / CLI / cross-chat tools)

  async spawnChat(req: SpawnChatOptions): Promise<string> {
    // The "type a path" field (new chat, job editor) is typed the way a shell
    // accepts paths — `~/projects/x` — but `req.folder` never goes through a
    // shell, so expand it here before it reaches any fs call.
    const requestedFolder = expandHome(req.folder);
    if (!existsSync(requestedFolder) || !statSync(requestedFolder).isDirectory()) {
      throw new FolderNotFoundError(req.folder);
    }
    // Canonicalise the folder to its realpath. The Claude Agent SDK runs the
    // query with this path as `cwd` and encodes ITS realpath into the
    // `~/.claude/projects/<encoded>` transcript dir (e.g. macOS `/tmp` →
    // `/private/tmp`). The host's HistoryReader encodes the STORED folder, so
    // unless we store the same canonical path, history/replay can't find the
    // transcript the real SDK just wrote. Resolving here keeps both in lockstep
    // (a no-op on Linux where there's no symlink divergence).
    const folder = realpathSync(requestedFolder);
    // Spawn-request idempotency on localId.
    if (req.localId !== undefined) {
      const existing = this.seenSpawnLocalIds.get(req.localId);
      if (existing !== undefined) {
        this.opts.logger.info(
          { localId: req.localId, chatId: existing },
          'spawnChat: duplicate localId, returning existing chatId',
        );
        return existing;
      }
    }
    const chatId = req.chatId ?? this.opts.generateChatId();
    if (this.chatState.has(chatId)) {
      throw new Error(`spawnChat: chatId ${chatId} already exists`);
    }
    const now = this.opts.now();
    // A spawn is always active: it exists to run, and archived means stopped
    // (spec/04 § Lifecycle). A job whose runs are background noise spawns them
    // HIDDEN instead (spec/08 ## Action), which keeps them out of the inbox
    // until one needs the user.
    const status = 'active';
    const archivedAt = null;
    const hidden = req.hidden === true;
    // spec/04 § Spawn — model is optional at every spawn site and resolves ON
    // THE HOST: the model named, else the account default mirrored here. A
    // host with neither refuses the spawn saying so.
    //
    // Nothing is written BACK from here. The resolved model used to be recorded
    // as the host's last-used, which made the next model-less spawn inherit
    // it — so the default drifted with whatever anyone last ran, and every
    // unattended job drifted with it.
    let model = req.model;
    if (this.opts.defaultModel) {
      model = req.model ?? this.opts.defaultModel();
      if (model === undefined) {
        throw new NoModelCatalogueError(this.opts.hostId);
      }
    }
    // spec/02 § Permission mode — a chat is STAMPED with a mode at creation and
    // keeps it. The stamp is the spawn request's mode where it named one (a job
    // decides its own), otherwise the host default in force right now. It is not
    // re-derived later: a chat created today under `auto` stays on `auto` when
    // the host default is raised tomorrow.
    const permissionMode = req.permissionMode ?? this.permissionModeDefaultFor(model);
    const meta: ChatMeta = {
      chatId,
      folder,
      name: req.name ?? null,
      nextSeq: 0,
      pinned: false,
      pinnedAt: null,
      disabled: false,
      status,
      archivedAt,
      ...(hidden ? { hidden } : {}),
      // Persisted so the chat is still on this model after a host restart
      // (spec/04 § Model) — rehydrated by `chatStateFromMeta`.
      ...(model !== undefined ? { model } : {}),
      permissionMode,
      ...(req.preferredAccountId !== undefined
        ? { preferredAccountId: req.preferredAccountId }
        : {}),
      ...(req.subagent ? { subagent: { ...req.subagent } } : {}),
      ...(req.spawnedByChatId !== undefined ? { spawnedByChatId: req.spawnedByChatId } : {}),
      createdAt: now,
      updatedAt: now,
      lastUserActivity: now,
    };
    this.opts.metaStore.write(meta);
    this.chatState.set({
      chatId,
      name: meta.name,
      preview: meta.preview ?? null,
      goal: meta.goal ?? null,
      goalQueue: meta.goalQueue ?? [],
      goalReminderEvery: meta.goalReminderEvery ?? null,
      goalCheckInEvery: meta.goalCheckInEvery ?? null,
      goalReminderTurnsSince: 0,
      goalReminderLastAt: this.opts.now(),
      goalCheckInTurnsSince: 0,
      goalCheckInLastAt: this.opts.now(),
      goalProgress: null,
      lastGoal: meta.lastGoal ?? null,
      goalRefusalStreak: 0,
      goalEvalAwaitingWatches: false,
      reminder: meta.reminder ?? null,
      reminderEvery: null,
      reminderTurnsSince: 0,
      reminderLastAt: this.opts.now(),
      declaredStatus: null,
      statusSummary: null,
      statusKind: null,
      turnSummary: null,
      todos: [],
      lastFiredTodo: null,
      todosEditedBySurface: false,
      hiddenNotice: null,
      goalNotice: null,
      pendingHookAdvice: [],
      consecutiveHookBlocks: 0,
      pendingAgentResponseCheckId: null,
      turnWasHookResubmit: false,
      folder,
      activity: 'idle',
      // A brand-new chat has run no turn yet; its first one stamps the real
      // origin (spec/09 § Whose turn it was).
      turnOrigin: 'user',
      turnStopped: false,
      turnRetrying: false,
      lastMessages: [],
      lastUpdated: now,
      sessionId: undefined,
      model,
      // A brand-new chat has no effort override of its own (spec/04 §
      // Effort) — it runs at the model's own default until one is set.
      effort: undefined,
      permissionMode,
      ...(req.preferredAccountId !== undefined
        ? { preferredAccountId: req.preferredAccountId }
        : {}),
      disabledTools: undefined,
      nextSeq: 0,
      pinned: false,
      pinnedAt: null,
      disabled: false,
      status,
      archivedAt,
      snoozedUntil: null,
      snoozeRecords: [],
      hidden,
      createdAt: now,
      lastUserActivity: now,
      lastError: null,
      subagent: req.subagent ? { ...req.subagent } : undefined,
      ...(req.spawnedByChatId !== undefined ? { spawnedByChatId: req.spawnedByChatId } : {}),
    });

    if (req.localId !== undefined) {
      this.seenSpawnLocalIds.set(req.localId, chatId);
    }

    const spawned: ChatSpawnedEvent = {
      type: 'chat.spawned',
      chatId,
      hostId: this.opts.hostId,
      folder,
      ...(req.spawnedByChatId !== undefined ? { parentChatId: req.spawnedByChatId } : {}),
      ...this.parentNameField(req.spawnedByChatId),
      // The model the chat STARTS on (spec/04 § Spawn); it can be changed later
      // (§ Model), and a change is announced on `chat.state`, not by re-emitting
      // this. Absent when this host has no model catalogue support configured
      // at all (`model` stays `undefined` above rather than the resolved block).
      ...(model !== undefined ? { model } : {}),
    };
    this.emit(spawned);
    // Emit initial chat.state so surfaces have full sidebar info immediately.
    this.emitState(chatId);

    if (req.prompt !== undefined && req.prompt.length > 0) {
      // Kick off the first SDK run in the background; surface errors via
      // chat.error rather than rejecting spawnChat (the chat exists either way).
      // Routed through the pump so input arriving DURING the spawn turn queues
      // behind it instead of hitting the "already running" guard (spec/04).
      void this.runTurnsFrom(chatId, req.prompt).catch((err: unknown) => {
        this.opts.logger.error({ chatId, err }, 'spawn-prompt run failed');
      });
    }

    return chatId;
  }

  // ---------------------------------------------------------------------
  // Delegate: durable subagent primitive (spec/06 § Cross-chat tools —
  // patch_delegate). A subagent is an ordinary chat — same meta.json, same
  // SDK session, same restart-resume — carrying `meta.subagent`, which is
  // what makes `private emit()` withhold it from the server and what
  // `listWithFilter` excludes from every listing. Durability and parallelism
  // both fall out of that for free: nothing here is special-cased for restart
  // or for running several at once, because to the rest of the host a
  // subagent chat IS just a chat.

  /**
   * `patch_delegate` — create a subagent chat under `parentChatId`, start it
   * on `prompt`, and return immediately (mirrors `patch_watch`'s shape: the
   * caller does not await completion). Defaults the folder to the PARENT
   * chat's own, and the model to the account's `agentDefaultModel` (then the
   * parent's own). The label shown on the parent's tool row and in the
   * `[from <label>]` delivery is derived from the prompt, the same way a
   * chat's sidebar preview is.
   */
  async createDelegate(opts: {
    parentChatId: string;
    prompt: string;
    /** Short name for the agent; shown on its rows and its return. Defaults to a snippet of the prompt. */
    title?: string;
    model?: string;
    folder?: string;
    /**
     * A stored account id to lock the subagent to, already resolved by the
     * caller. Absent: it follows the parent's lock, or automatic routing.
     */
    preferredAccountId?: string;
    /** Tools withheld from this subagent (SDK tool names or `mcp__…` ids). */
    disallowedTools?: string[];
    /**
     * The caller blocks for the result: `result` resolves when the subagent
     * settles and the host does NOT also deliver it as a `[from]` turn.
     */
    wait?: boolean;
  }): Promise<{ id: string; label: string; result?: Promise<DelegateResult> }> {
    const parent = this.chatState.get(opts.parentChatId);
    if (!parent) throw new ChatNotFoundError(opts.parentChatId);
    const label = opts.title?.trim() || (makePreviewSnippet(opts.prompt) ?? 'subagent');
    // The id is allocated here, not inside spawnChat, so the waiter is
    // registered before the first turn can possibly settle.
    const chatId = this.opts.generateChatId();
    const result = opts.wait ? this.registerDelegateWaiter(chatId) : undefined;
    try {
      await this.spawnChat({
        chatId,
        folder: opts.folder ?? parent.folder,
        // explicit model > account agentDefaultModel > parent's model
        ...(opts.model !== undefined
          ? { model: opts.model }
          : this.opts.agentDefaultModel?.() !== undefined
            ? { model: this.opts.agentDefaultModel() as string }
            : parent.model !== undefined
              ? { model: parent.model }
              : {}),
        permissionMode: parent.permissionMode,
        // A parent locked to an account is on it for a reason (often a move off
        // a spent one); the child follows it. An unlocked parent leaves the
        // child on automatic routing, which skips exhausted accounts.
        ...(opts.preferredAccountId !== undefined
          ? { preferredAccountId: opts.preferredAccountId }
          : parent.preferredAccountId !== undefined
            ? { preferredAccountId: parent.preferredAccountId }
            : {}),
        prompt: opts.prompt,
        subagent: {
          parentChatId: opts.parentChatId,
          label,
          ...(opts.disallowedTools?.length ? { disallowedTools: opts.disallowedTools } : {}),
        },
      });
    } catch (err) {
      this.delegateWaiters.delete(chatId);
      throw err;
    }
    // Announce the child as running now, so the parent's agent row and strip
    // appear while it works (a waited call has no ack to key them on).
    this.emitDelegateUpdate(opts.parentChatId, chatId, label, 'running');
    if (this.chatState.has(opts.parentChatId)) this.emitState(opts.parentChatId);
    this.ensureDelegateOrphanSweep();
    return { id: chatId, label, ...(result ? { result } : {}) };
  }

  /** Subagent id → resolvers of callers blocked on it (`wait: true`). Live only: a restart drops the blocked call, so the delivery path takes over. */
  private readonly delegateWaiters = new Map<string, Array<(r: DelegateResult) => void>>();

  private registerDelegateWaiter(id: string): Promise<DelegateResult> {
    return new Promise<DelegateResult>((resolve) => {
      const list = this.delegateWaiters.get(id) ?? [];
      list.push(resolve);
      this.delegateWaiters.set(id, list);
    });
  }

  /**
   * The caller blocked on `id` (`wait: true`) is gone — its connection closed
   * before the result arrived. Drop its waiter so the subagent's settle takes
   * the delivery path and the result reaches the parent as a `[from]` turn;
   * left registered, it would be handed to a dead socket and lost.
   */
  abandonDelegateWait(id: string): void {
    this.delegateWaiters.delete(id);
  }

  /**
   * `patch_delegate_send` — a follow-up message to one of the caller's own
   * subagents. A settled one is re-armed (outcome cleared, running again) and
   * keeps its whole context; a running one queues the message behind its
   * current turn. Throws for an id that is not the caller's subagent — loudly,
   * unlike stop, since a message that goes nowhere is a bug to surface.
   */
  async sendToDelegate(opts: {
    parentChatId: string;
    id: string;
    message: string;
    wait?: boolean;
  }): Promise<{ id: string; result?: Promise<DelegateResult> }> {
    const meta = this.opts.metaStore.read(opts.id);
    if (!meta?.subagent || meta.subagent.parentChatId !== opts.parentChatId) {
      throw new Error(`${opts.id} is not a subagent of this chat`);
    }
    if (!this.chatState.has(opts.id)) this.chatState.hydrate([meta]);
    const result = opts.wait ? this.registerDelegateWaiter(opts.id) : undefined;
    this.rearmDelegate(opts.id);
    try {
      await this.sendInput({
        chatId: opts.id,
        message: opts.message,
        localId: randomUUID(),
        origin: 'machine',
      });
    } catch (err) {
      this.delegateWaiters.delete(opts.id);
      throw err;
    }
    return { id: opts.id, ...(result ? { result } : {}) };
  }

  /**
   * A settled subagent that starts another turn is running again, whoever woke
   * it (its parent, a background job it started, a timer): clear the outcome so
   * that turn's settle delivers its result to the parent. Without this the
   * later turn finishes with `outcome` still stamped and its report is dropped.
   */
  private rearmDelegate(chatId: string): void {
    const state = this.chatState.get(chatId);
    if (state?.subagent?.outcome === undefined) return;
    const { outcome: _o, finishedAt: _f, ...base } = state.subagent;
    const rest = { ...base, runStartedAt: this.opts.now(), followUp: true };
    state.subagent = rest;
    this.opts.metaStore.update(chatId, (m) => {
      if (!m.subagent) return m;
      const { outcome: _mo, finishedAt: _mf, ...mrest } = m.subagent;
      return {
        ...m,
        subagent: { ...mrest, runStartedAt: rest.runStartedAt, followUp: true },
      };
    });
    this.emitDelegateUpdate(rest.parentChatId, chatId, rest.label, 'running');
  }

  /**
   * True when `chatId` is a `patch_delegate` subagent. The outbound gate in
   * index.ts uses it to drop every frame addressed to a subagent — including
   * ones that never pass through `emit()` (notify/push, voice, auto-title).
   */
  isSubagent(chatId: string): boolean {
    return this.chatState.get(chatId)?.subagent !== undefined;
  }

  /**
   * `chatId`'s parent, if it is a `patch_delegate` subagent: sent with its
   * record (`host.record_import`'s `parentChatId`) so the server keeps the
   * transcript against the parent, the gate on the parent's read-only
   * transcript route (a subagent is never in the chat registry).
   */
  delegateParentOf(chatId: string): string | undefined {
    // Never loads the chat: the subagent import asks this of chats the host
    // is not holding (spec/02 § Chat loading).
    return (this.chatState.loaded(chatId)?.subagent ?? this.opts.metaStore.read(chatId)?.subagent)
      ?.parentChatId;
  }

  /** Every `patch_agent` subagent on this host, loaded or not, read from metas. */
  subagentIds(): string[] {
    return this.opts.metaStore
      .list()
      .filter((m) => m.subagent !== undefined)
      .map((m) => m.chatId);
  }

  /**
   * `patch_delegate_list` — every subagent `parentChatId` has created, newest first.
   *
   * Reads the in-memory chat states, never `metaStore.list()`: this used to
   * run once per chat on every reconnect, so a disk scan here was chats × chats file reads (the second time that froze a
   * 9,000-chat host). `state.subagent` mirrors `meta.subagent`.
   */
  /** `parentChatName` for a `chat.spawned` frame, when this host knows the parent. */
  private parentNameField(parentChatId: string | undefined): { parentChatName?: string } {
    const name = parentChatId === undefined ? undefined : this.chatState.get(parentChatId)?.name;
    return name ? { parentChatName: name } : {};
  }

  listDelegates(parentChatId: string): DelegateSummary[] {
    const out: DelegateSummary[] = [];
    for (const live of this.chatState.list()) {
      if (live.subagent?.parentChatId !== parentChatId) continue;
      const meta = {
        chatId: live.chatId,
        subagent: live.subagent,
        createdAt: live.createdAt,
        status: live.status,
      };
      // A subagent that ended without ever passing through `maybeSettleDelegate`
      // (its folder vanished, so the turn never started) has no outcome and
      // would read as running for ever. An errored chat that is not retrying,
      // not parked on credit and not mid-run is over: report it failed.
      const stranded =
        meta.subagent.outcome === undefined &&
        !this.aborters.has(meta.chatId) &&
        !this.limitBlocks.has(meta.chatId) &&
        !this.rateLimitPendingTurns.has(meta.chatId) &&
        live.activity === 'errored' &&
        !live.turnRetrying;
      const status: DelegateStatus =
        meta.subagent.outcome ??
        (stranded
          ? 'failed'
          : live.activity === 'awaiting-permission'
            ? 'awaiting-permission'
            : 'running');
      out.push({
        id: meta.chatId,
        label: meta.subagent.label,
        status,
        ...(meta.subagent.userPaused && meta.subagent.outcome === undefined
          ? { paused: true }
          : {}),
        createdAt: meta.createdAt,
        finishedAt: meta.subagent.finishedAt ?? null,
      });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * `patch_delegate_stop` — stop `id`, but only if it is really a subagent
   * `parentChatId` itself created (a chat cannot stop a sibling's, or
   * anything that isn't a delegate at all). Returns false, not an error, for
   * one already finished or unknown — mirrors `patch_watch_stop`.
   */
  async stopDelegate(parentChatId: string, id: string): Promise<boolean> {
    const meta = this.opts.metaStore.read(id);
    if (!meta?.subagent || meta.subagent.parentChatId !== parentChatId) return false;
    if (meta.subagent.outcome !== undefined) return false;
    if (!this.chatState.has(id)) this.chatState.hydrate([meta]);
    await this.stopChat(id);
    this.finishDelegate(id, 'stopped');
    return true;
  }

  /** Persist and mirror the user-pause flag on a subagent. */
  private setDelegatePaused(chatId: string, paused: boolean): void {
    const state = this.chatState.get(chatId);
    if (!state?.subagent) return;
    const { userPaused: _u, ...rest } = state.subagent;
    state.subagent = paused ? { ...rest, userPaused: true } : rest;
    this.opts.metaStore.update(chatId, (m) => {
      if (!m.subagent) return m;
      const { userPaused: _mu, ...mrest } = m.subagent;
      return { ...m, subagent: paused ? { ...mrest, userPaused: true } : mrest };
    });
  }

  /** The parent's own, unfinished subagent `id`; hydrated into chat state. Undefined for anything else. */
  private liveDelegateMeta(parentChatId: string, id: string): ChatMeta | undefined {
    const meta = this.opts.metaStore.read(id);
    if (!meta?.subagent || meta.subagent.parentChatId !== parentChatId) return undefined;
    if (!this.chatState.has(id)) this.chatState.hydrate([meta]);
    return meta;
  }

  /**
   * The user pauses a running subagent: its turn is interrupted but it is not
   * settled, so nothing is reported to the parent and it keeps its context.
   * False when it is not the parent's, or already finished.
   */
  async pauseDelegate(parentChatId: string, id: string): Promise<boolean> {
    const meta = this.liveDelegateMeta(parentChatId, id);
    if (!meta?.subagent || meta.subagent.outcome !== undefined) return false;
    if (this.chatState.get(id)?.subagent?.userPaused) return true;
    this.setDelegatePaused(id, true);
    await this.stopChat(id);
    this.emitDelegateUpdate(parentChatId, id, meta.subagent.label, 'running');
    return true;
  }

  /** The user resumes a paused subagent: it carries on from where it stopped. */
  async resumeDelegate(parentChatId: string, id: string): Promise<boolean> {
    const meta = this.liveDelegateMeta(parentChatId, id);
    if (!meta?.subagent || meta.subagent.outcome !== undefined) return false;
    if (!this.chatState.get(id)?.subagent?.userPaused) return false;
    // Not awaited: the call settles with the turn it starts, which is the
    // agent's whole next run, and the caller only asked for it to begin.
    void this.sendInput({
      chatId: id,
      message: 'You were paused. Carry on from where you stopped.',
      localId: randomUUID(),
      origin: 'machine',
    }).catch((err: unknown) => {
      this.opts.logger.error({ chatId: id, err }, 'patch_delegate: resume failed');
    });
    return true;
  }

  /**
   * The user spins a subagent off into a chat of its own: it stops being a
   * subagent (nothing it does is reported to the parent again) and becomes an
   * ordinary chat in the list, with its whole context and any run in flight.
   * Returns the chat id, or undefined when `id` is not the parent's subagent.
   */
  spinOffDelegate(parentChatId: string, id: string): string | undefined {
    const meta = this.liveDelegateMeta(parentChatId, id);
    const state = this.chatState.get(id);
    if (!meta?.subagent || !state?.subagent) return undefined;
    const { label } = meta.subagent;
    this.opts.metaStore.update(id, (m) => {
      const { subagent: _s, ...rest } = m;
      return {
        ...rest,
        spawnedByChatId: parentChatId,
        name: m.name ?? label,
        updatedAt: this.opts.now(),
      };
    });
    delete state.subagent;
    state.spawnedByChatId = parentChatId;
    state.name = state.name ?? label;
    this.pausedDelegates.delete(id);
    // A caller blocked on it gets an answer rather than waiting for ever.
    const waiters = this.delegateWaiters.get(id);
    this.delegateWaiters.delete(id);
    for (const w of waiters ?? []) {
      w({ status: 'stopped', reply: 'The user spun this agent off into its own chat.' });
    }
    this.emit({
      type: 'chat.spawned',
      chatId: id,
      hostId: this.opts.hostId,
      folder: state.folder,
      parentChatId,
      ...this.parentNameField(parentChatId),
      ...(state.model !== undefined ? { model: state.model } : {}),
    });
    this.emitState(id);
    this.emitDelegateUpdate(parentChatId, id, label, 'stopped', undefined, id);
    if (this.chatState.has(parentChatId)) this.emitState(parentChatId);
    return id;
  }

  /**
   * Stop every still-running subagent `parentChatId` has created — "archiving
   * or stopping the parent stops its subagents" (spec/06). Called from
   * `stopChat` itself so BOTH a plain stop and an archive (which stops the
   * chat first, see `stopAllWork`) cascade through one place. Recurses through
   * `stopChat`, so a delegate that itself delegated stops its own chain too.
   * A no-op scan (no matching meta) for the overwhelmingly common case of an
   * ordinary chat that never delegated anything.
   */
  private async stopDelegatesOf(parentChatId: string): Promise<void> {
    const delegates = this.opts.metaStore
      .list()
      .filter((m) => m.subagent?.parentChatId === parentChatId && m.subagent.outcome === undefined);
    await Promise.all(
      delegates.map(async (meta) => {
        if (!this.chatState.has(meta.chatId)) this.chatState.hydrate([meta]);
        await this.stopChat(meta.chatId);
        this.finishDelegate(meta.chatId, 'stopped');
      }),
    );
  }

  /**
   * Read a subagent's settled turn off `maybeSettleDelegate` (the ONLY
   * caller) and deliver it into its parent. Idempotent — `state.subagent`
   * is checked for an already-stamped `outcome` by the caller, but this is
   * re-checked here too since `stopDelegatesOf`/`stopDelegate` can reach the
   * same chat by a different path.
   */
  private finishDelegate(
    chatId: string,
    outcome: 'done' | 'failed' | 'stopped',
    failure?: string,
  ): void {
    const state = this.chatState.get(chatId);
    if (!state?.subagent || state.subagent.outcome !== undefined) return;
    const { parentChatId, label } = state.subagent;
    const finishedAt = this.opts.now();
    state.subagent = { ...state.subagent, outcome, finishedAt };
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      subagent: m.subagent ? { ...m.subagent, outcome, finishedAt } : m.subagent,
      updatedAt: finishedAt,
    }));
    // A stop the parent itself asked for (directly, or by archiving) already
    // told the parent what happened — nothing to deliver. A stop is also
    // never "failed": the subagent didn't fail, it was ended.
    const reply =
      outcome === 'done'
        ? lastAssistantMessage(state)?.content.trim() || '(no reply)'
        : outcome === 'failed'
          ? `FAILED — ${failure ?? state.lastError?.message ?? 'the turn ended in error'}`
          : 'stopped';
    // A caller blocked on this subagent (`wait: true`) gets the result as its
    // tool result, so it is not ALSO delivered as a turn.
    const waiters = this.delegateWaiters.get(chatId);
    this.delegateWaiters.delete(chatId);
    if (waiters?.length) {
      const ranOn = this.runningOnAccount.get(chatId);
      const account =
        ranOn !== undefined ? (this.opts.accountLabel?.(state.model, ranOn) ?? ranOn) : undefined;
      for (const w of waiters) {
        w({ status: outcome, reply, ...(account !== undefined ? { account } : {}) });
      }
    } else if (outcome !== 'stopped') {
      // A wake that adds no assistant message would re-send the same report.
      const last = outcome === 'done' ? lastAssistantMessage(state) : undefined;
      if (last === undefined || last.seq !== state.deliveredReportSeq) {
        if (last !== undefined) state.deliveredReportSeq = last.seq;
        this.deliverToParent(parentChatId, formatAgentReturn(label, chatId, reply));
      }
    }
    this.emitDelegateUpdate(parentChatId, chatId, label, outcome);
    if (this.chatState.has(parentChatId)) this.emitState(parentChatId);
  }

  /**
   * Checked at the end of EVERY turn a subagent chat runs (the `finally` in
   * `runQuery`/`runTurnsFrom` — same shape as `stampTurnSummary`'s hook). A
   * no-op for every ordinary chat (`state.subagent` unset) and for a subagent
   * mid-queue or still `awaiting-permission` — those settle later, from the
   * same hook on their own next finally. `turnStopped` wins over the activity
   * read: a stop lands the chat `idle` too, and without checking it first a
   * subagent the parent just stopped would be delivered as a normal success.
   */
  private maybeSettleDelegate(chatId: string): void {
    const state = this.chatState.get(chatId);
    if (!state?.subagent || state.subagent.outcome !== undefined) return;
    if (state.subagent.userPaused) {
      // The user paused it: the stop that ended this turn is not a settle. It
      // stays alive and unreported until a turn runs again or it is stopped.
      this.emitDelegateUpdate(state.subagent.parentChatId, chatId, state.subagent.label, 'running');
      return;
    }
    if (state.turnStopped) {
      this.finishDelegate(chatId, 'stopped');
    } else if (state.activity === 'idle') {
      // A turn that ends while the child's own background work is still pending
      // (a watch running, a wake armed) is a progress note, not the result: the
      // child carries on when that fires. Settling here would hand the parent
      // the note as the final report and drop the real one.
      if (this.delegateHasPendingWork(chatId)) {
        this.emitDelegateUpdate(
          state.subagent.parentChatId,
          chatId,
          state.subagent.label,
          'running',
        );
        return;
      }
      this.finishDelegate(chatId, 'done');
    } else if (state.activity === 'errored' && !state.turnRetrying) {
      // Out of credit is a state, not an error: parked or not, the chat is
      // resumable and settles later. Tell the parent it is waiting, never FAILED.
      if (this.limitBlocks.has(chatId) || this.rateLimitPendingTurns.has(chatId))
        this.announceDelegatePaused(chatId, state.subagent);
      else this.finishDelegate(chatId, 'failed');
    }
  }

  /** True while a child has a watch running or a wake armed: it will run another turn by itself. */
  private delegateHasPendingWork(chatId: string): boolean {
    return this.watch.count(chatId) > 0 || this.wake.peek(chatId) !== null;
  }

  /** Tell a delegate's parent the subagent is waiting on credit, not dead. */
  private announceDelegatePaused(
    chatId: string,
    subagent: NonNullable<ChatState['subagent']>,
  ): void {
    const block = this.limitBlocks.get(chatId);
    this.emitDelegateUpdate(
      subagent.parentChatId,
      chatId,
      subagent.label,
      'running',
      block?.resetsAt !== undefined ? { resetsAt: block.resetsAt } : {},
    );
    // A caller blocked on `wait: true` keeps waiting for the real result.
    if (this.delegateWaiters.get(chatId)?.length) return;
    const on = block?.accountLabel === undefined ? '' : ` on ${block.accountLabel}`;
    const resume =
      block?.resetsAt === undefined
        ? 'It waits for credit to return.'
        : `It resumes automatically at ${spokenTime(block.resetsAt, Date.now(), accountTimeZone())}.`;
    this.deliverToParent(
      subagent.parentChatId,
      formatAgentReturn(
        subagent.label,
        chatId,
        `OUT OF CREDIT (not an error) — usage limit reached${on}. ${resume} The agent is still alive: do not start a replacement.`,
      ),
    );
  }

  /** Deliver a host message into `parentChatId`, lazy-hydrating it from
   *  disk like `deliverWatch`/`deliverWake` do, dropping silently if the
   *  parent chat is gone. */
  private deliverToParent(parentChatId: string, message: string): void {
    if (!this.chatState.get(parentChatId)) {
      const meta = this.opts.metaStore.read(parentChatId);
      if (!meta) {
        this.opts.logger.warn(
          { parentChatId },
          'patch_delegate: parent chat gone, dropping delivery',
        );
        return;
      }
      this.chatState.hydrate([meta]);
      this.hydratedFromDisk.add(parentChatId);
      this.stampMissingPermissionMode(parentChatId);
    }
    void this.sendInput({
      chatId: parentChatId,
      message,
      localId: randomUUID(),
      origin: 'machine',
    }).catch((err: unknown) => {
      this.opts.logger.error({ parentChatId, err }, 'patch_delegate: delivery to parent failed');
    });
  }

  /** When the subagent's current run began, and whether it is a follow-up wake. Live statuses only. */
  private delegateRunFields(
    delegateId: string,
    status: DelegateStatus,
  ): { runStartedAt?: number; lastActivityAt?: number; followUp?: boolean } {
    if (status !== 'running' && status !== 'awaiting-permission') return {};
    const sub =
      this.chatState.get(delegateId)?.subagent ?? this.opts.metaStore.read(delegateId)?.subagent;
    const startedAt = sub?.runStartedAt ?? this.opts.metaStore.read(delegateId)?.createdAt;
    // Quiet since the run began counts as "last active at the start".
    const seen = this.delegateLastActivity.get(delegateId);
    const lastActivityAt =
      seen !== undefined && (startedAt === undefined || seen >= startedAt) ? seen : startedAt;
    if (lastActivityAt !== undefined) this.delegateActivitySent.set(delegateId, lastActivityAt);
    return {
      ...(startedAt !== undefined ? { runStartedAt: startedAt } : {}),
      ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
      ...(sub?.followUp ? { followUp: true } : {}),
    };
  }

  /** Live status ping for the parent's `patch_delegate` tool row (spec/14 §
   *  Main chat panel — Delegate tool row). Never withheld by `private emit()`
   *  — it is emitted under the PARENT's own chatId, which is never itself a
   *  subagent. */
  private emitDelegateUpdate(
    parentChatId: string,
    delegateId: string,
    label: string,
    status: DelegateStatus,
    outOfCredit?: { resetsAt?: number },
    spunOffChatId?: string,
  ): void {
    if (!this.chatState.has(parentChatId)) return;
    if (outOfCredit) this.pausedDelegates.add(delegateId);
    else this.pausedDelegates.delete(delegateId);
    if (status !== 'running' && status !== 'awaiting-permission') {
      this.delegateLastActivity.delete(delegateId);
      this.delegateActivitySent.delete(delegateId);
    }
    const userPaused =
      status === 'running' && this.chatState.get(delegateId)?.subagent?.userPaused === true;
    const delegateModel =
      this.chatState.get(delegateId)?.model ?? this.opts.metaStore.read(delegateId)?.model;
    const ev: ChatDelegateUpdateEvent = {
      type: 'chat.delegate_update',
      chatId: parentChatId,
      delegateId,
      label,
      status,
      ...(userPaused ? {} : this.delegateRunFields(delegateId, status)),
      ...(delegateModel !== undefined ? { model: delegateModel } : {}),
      ...(outOfCredit ? { outOfCredit } : {}),
      ...(userPaused ? { paused: true } : {}),
      ...(spunOffChatId !== undefined ? { spunOffChatId } : {}),
      seq: this.bumpSeq(parentChatId),
    };
    this.emit(ev);
  }

  /**
   * Resume a chat — ensures it's in chat_state (hydrating from disk if not in
   * memory), emits a fresh chat.state. Does NOT spawn an SDK session: that
   * happens lazily on the next user input via the stored sessionId
   * (per spec/04 ## Resume).
   */
  async resumeChat(chatId: string): Promise<ChatState> {
    let state = this.chatState.get(chatId);
    if (!state) {
      const meta = this.opts.metaStore.read(chatId);
      if (!meta) throw new ChatNotFoundError(chatId);
      this.chatState.hydrate([meta]);
      // Lazy-hydrated from disk: its next query is a RESUME (F1).
      this.hydratedFromDisk.add(chatId);
      this.stampMissingPermissionMode(chatId);
      state = this.chatState.get(chatId);
      if (!state) throw new ChatNotFoundError(chatId);
    }
    // Opening/resuming an archived chat must NOT un-archive it (patch/todo.md:
    // "Archive should remove it from the home screen"). Merely viewing a chat
    // is not a signal to bring it back onto the home screen — it stays archived
    // (still openable + sendable) until the user explicitly unarchives it.
    this.emitState(chatId);
    return state;
  }

  /** Pin/unpin a chat. Persists + emits chat.state. */
  async setPinned(chatId: string, pinned: boolean): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (state.pinned === pinned) {
      // Idempotent — re-emit so surfaces converge on stored state.
      this.emitState(chatId);
      return;
    }
    const now = this.opts.now();
    state.pinned = pinned;
    state.pinnedAt = pinned ? now : null;
    state.lastUpdated = now;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      pinned,
      pinnedAt: pinned ? now : null,
      updatedAt: now,
    }));
    this.emitState(chatId);
  }

  /**
   * Set (or clear, with `null`) a chat's goal (spec/04 § Goals — `/goal`).
   * Persists to meta.json + emits chat.state so every surface shows the goal at
   * the top of the chat. Idempotent re-emit when unchanged (surfaces converge).
   *
   * Setting a NEW goal (re-setting one chat can only ever have one — spec/04 §
   * Goals: "a new one replaces the old") starts its progress counters fresh;
   * clearing drops them. Neither touches `lastGoal` — that is written only
   * when a goal resolves met/impossible (`settleGoal` below), not on every
   * set/clear, so an in-progress goal abandoned by a new `/goal` or a bare
   * clear leaves the chat header showing whatever last actually FINISHED.
   */
  async setGoal(chatId: string, goal: string | null, plan: GoalPlan = {}): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const then = goal === null ? [] : (plan.then ?? []);
    const remindEvery = goal === null ? null : (plan.remindEvery ?? null);
    const checkInEvery =
      goal === null
        ? null
        : plan.checkInEvery === undefined
          ? DEFAULT_GOAL_CHECK_IN
          : plan.checkInEvery;
    if (
      state.goal === goal &&
      sameQueue(state.goalQueue, then) &&
      sameEvery(state.goalReminderEvery, remindEvery) &&
      sameEvery(state.goalCheckInEvery, checkInEvery)
    ) {
      this.emitState(chatId);
      return;
    }
    this.armGoal(chatId, goal, { then, remindEvery, checkInEvery });
  }

  /**
   * The agent asks to end its OWN goal as `met` or `impossible`. It is never
   * taken on trust: the goal judge is asked the same question with the claim
   * in front of it, and the goal only ends when the judge reaches the same
   * verdict. Otherwise the goal stays set and the judge's reason comes back to
   * the agent. NO FALLBACK: a judge that cannot answer refuses the claim.
   */
  async claimGoalOutcome(
    chatId: string,
    claimed: 'met' | 'impossible',
    claim: string,
  ): Promise<{ accepted: boolean; verdict?: string; reason: string }> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const condition = state.goal;
    if (condition === null) return { accepted: false, reason: 'This chat has no goal set.' };
    const evaluator = this.opts.evaluateGoal;
    if (!evaluator) {
      return {
        accepted: false,
        reason: 'No goal judge is configured, so the goal cannot be ended.',
      };
    }
    const turnsEvaluated = (state.goalProgress?.turnsEvaluated ?? 0) + 1;
    const claimBase = {
      condition,
      transcript: renderGoalTranscript(state.lastMessages),
      turnsEvaluated,
      folder: state.folder,
      ...(state.model ? { chatModel: state.model } : {}),
      background: this.describeBackgroundForGoal(chatId),
      recentTools: this.goalToolSummary(chatId),
      userScope: renderUserScope(state.lastMessages),
      agentStatement:
        `The agent is asking to end the goal as "${claimed}" and says: ${claim}\n` +
        'The transcript may not yet include its latest tool calls. Judge the claim yourself: ' +
        `answer "${claimed}" only if it is really true, otherwise answer not_met.\n\n` +
        renderAgentStatement(state.lastMessages),
    };
    const first = await evaluator({ chatId, ...claimBase });
    const result = first ? await this.reviewImpossibleVerdict(chatId, first, claimBase) : null;
    if (result === null) {
      return {
        accepted: false,
        reason: 'The goal judge gave no answer, so the goal was not ended. Try again.',
      };
    }
    if (claimed === 'impossible' && result.verdict === 'blocked') {
      // Not ended: the goal waits for the user, who is shown what they need to do.
      this.settleGoalEvaluation(chatId, condition, turnsEvaluated, result);
      return {
        accepted: false,
        verdict: 'blocked',
        reason: `The goal is not impossible, it is waiting on the user: ${result.reason}`,
      };
    }
    if (result.verdict !== claimed) {
      return { accepted: false, verdict: result.verdict, reason: result.reason };
    }
    this.settleGoalEvaluation(chatId, condition, turnsEvaluated, result);
    return { accepted: true, verdict: result.verdict, reason: result.reason };
  }

  /**
   * The agent says its goal is blocked on the user and lists what only they can
   * supply. The judge validates the claim and nothing more: each item must be a
   * decision the user reserved or a physical action only they can do, and no
   * work an agent could do (or agent still running) may be left. Accepted, the
   * goal is held as Needs you exactly like a `blocked` verdict; otherwise it
   * stays running and the judge's reason goes back to the agent. NO FALLBACK:
   * a judge that cannot answer refuses the claim.
   */
  async claimGoalNeedsYou(
    chatId: string,
    items: ReadonlyArray<{ kind: 'decision' | 'action'; what: string; evidence: string }>,
  ): Promise<{ accepted: boolean; verdict?: string; reason: string }> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const condition = state.goal;
    if (condition === null) return { accepted: false, reason: 'This chat has no goal set.' };
    const evaluator = this.opts.evaluateGoal;
    if (!evaluator) {
      return { accepted: false, reason: 'No goal judge is configured, so nothing was checked.' };
    }
    const turnsEvaluated = (state.goalProgress?.turnsEvaluated ?? 0) + 1;
    const listed = items
      .map((it, i) => `${i + 1}. [${it.kind}] ${it.what}\n   Evidence: ${it.evidence}`)
      .join('\n');
    const result = await evaluator({
      chatId,
      condition,
      transcript: renderGoalTranscript(state.lastMessages),
      turnsEvaluated,
      folder: state.folder,
      ...(state.model ? { chatModel: state.model } : {}),
      background: this.describeBackgroundForGoal(chatId),
      recentTools: this.goalToolSummary(chatId),
      userScope: renderUserScope(state.lastMessages),
      agentStatement: renderAgentStatement(state.lastMessages),
      needsYouClaim: { items: listed },
    });
    if (result === null) {
      return {
        accepted: false,
        reason: 'The goal judge gave no answer, so nothing was moved to Needs you. Try again.',
      };
    }
    if (result.verdict !== 'blocked') {
      return {
        accepted: false,
        verdict: result.verdict,
        reason: `Not accepted as Needs you, carry on: ${result.reason}`,
      };
    }
    // The user sees the agent's own list; the judge only vouched for it.
    const shown = items
      .map((it) => `${it.kind === 'decision' ? 'Decide' : 'Do'}: ${it.what}`)
      .join(' · ');
    this.settleGoalEvaluation(chatId, condition, turnsEvaluated, { ...result, reason: shown });
    return { accepted: true, verdict: 'blocked', reason: shown };
  }

  /**
   * Put `goal` (and the plan around it) in force: fresh counters, the agent
   * told on its next turn, persisted. Shared by `setGoal` and the sequence
   * advancing to its next goal (spec/04 § Goals — sequence).
   */
  private armGoal(chatId: string, goal: string | null, plan: Required<GoalPlan>): void {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const now = this.opts.now();
    state.goal = goal;
    state.goalQueue = plan.then;
    state.goalReminderEvery = plan.remindEvery;
    state.goalCheckInEvery = plan.checkInEvery;
    state.goalReminderTurnsSince = 0;
    state.goalReminderLastAt = now;
    state.goalCheckInTurnsSince = 0;
    state.goalCheckInLastAt = now;
    state.goalProgress =
      goal === null
        ? null
        : {
            startedAt: now,
            turnsEvaluated: 0,
            tokensSpent: 0,
            lastVerdict: null,
            lastReason: null,
          };
    state.goalRefusalStreak = 0;
    state.goalEvalAwaitingWatches = false;
    // spec/04 § Goals — the agent is told on its next turn.
    state.goalNotice = { goal };
    state.lastUpdated = now;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      goal,
      goalQueue: plan.then,
      goalReminderEvery: plan.remindEvery,
      goalCheckInEvery: plan.checkInEvery,
      goalReminderLastAt: now,
      goalCheckInLastAt: now,
      updatedAt: now,
    }));
    this.emitState(chatId);
  }

  /**
   * Adopt a surface's rewrite of the chat's task list (spec/02 § Task list).
   * The list is taken wholesale — the surface sends the whole list, not a delta
   * — and drives the auto-advance from here on. The agent's own TodoWrite state
   * cannot be written from outside its session, so the edit is flagged and its
   * next turn carries a note telling it to adopt the new list;
   * without that its next TodoWrite would silently overwrite the user's edit.
   */
  setTodos(chatId: string, todos: TodoItem[]): void {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    state.todos = todos;
    state.todosEditedBySurface = true;
    this.persistTodos(chatId, todos);
    // The user's list supersedes whatever the host last fired: clearing the
    // marker lets the auto-advance fire the new head item even when its text
    // matches the item that was already fired once.
    state.lastFiredTodo = null;
    state.lastUpdated = this.opts.now();
    this.emitState(chatId);
  }

  /**
   * Rename a chat (spec/04 § Name). Persists to meta.json + emits chat.state so
   * every surface relabels. A `null` — or a name that is only whitespace —
   * clears it and the surface falls back to the folder-derived label. Special
   * threads keep their fixed names and are refused. A set name is never
   * overwritten by the summariser, which only runs while the name is null.
   */
  async setName(chatId: string, name: string | null): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (isReservedSpecialThread(chatId)) {
      throw new Error(`setName: ${chatId} is a special thread and cannot be renamed`);
    }
    const trimmed = name === null || name.trim() === '' ? null : name.trim();
    if (state.name === trimmed) {
      this.emitState(chatId);
      return;
    }
    const now = this.opts.now();
    state.name = trimmed;
    state.lastUpdated = now;
    this.opts.metaStore.update(chatId, (m) => ({ ...m, name: trimmed, updatedAt: now }));
    this.emitState(chatId);
  }

  /**
   * Set (or clear, with `null`) a chat's reminder (patch/todo.md — Reminders).
   * Persists to meta.json + emits chat.state so every surface shows the reminder
   * at the top of the chat. Idempotent re-emit when unchanged (surfaces converge).
   */
  async setReminder(
    chatId: string,
    reminder: string | null,
    every: ReminderEvery | null = null,
  ): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    // A cleared reminder has no cadence; a cadence with no text is a caller bug.
    const cadence = reminder === null ? null : every;
    if (state.reminder === reminder && sameEvery(state.reminderEvery, cadence)) {
      this.emitState(chatId);
      return;
    }
    const now = this.opts.now();
    state.reminder = reminder;
    state.reminderEvery = cadence;
    state.reminderTurnsSince = 0;
    state.reminderLastAt = now;
    state.lastUpdated = now;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      reminder,
      reminderEvery: cadence,
      updatedAt: now,
    }));
    this.emitState(chatId);
  }

  /** Archive/unarchive a chat. Persists + emits chat.state. */
  /**
   * The agent declaring what this chat is to the user (spec/04 § Current
   * status) — `question` when it is blocked on them, `report` when it simply
   * wants to be seen.
   *
   * Three things happen together because they are one idea: the status is
   * recorded (persisted, so a deploy's restart cannot lose it), the chat comes
   * out of Archived, and surfaces are told. A hidden job with something to say
   * had no way to become merely VISIBLE before this — every route out of hiding
   * was welded to an interruption (a permission block, a question, a
   * notification), so its only options were silence or a push.
   *
   * It fires NO notification. Reaching the user is `patch_notify`'s job and is
   * independent in both directions: a chat may notify all day and stay hidden,
   * and it may come into the list without making a sound.
   *
   * One-way, like the un-archive it performs. Nothing re-hides the chat and
   * nothing downgrades the status except a user turn — see `sendInput`.
   */
  async declareStatus(
    chatId: string,
    kind: 'question' | 'report',
    text: string,
    opts: { keepSnoozed?: boolean } = {},
  ): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    // A goal chat's snooze ends only on met, impossible or needing the user. A
    // progress note (check-in, judge trouble) must not move it or un-hide it.
    const quiet = opts.keepSnoozed === true && state.snoozedUntil !== null;
    const at = this.opts.now();
    const declared = { kind, text, at };
    state.declaredStatus = declared;
    state.statusKind = kind;
    state.statusSummary = text;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      declaredStatus: declared,
      ...(quiet ? {} : { updatedAt: at }),
    }));
    if (quiet) {
      this.emitState(chatId);
      return;
    }
    // Announcing itself is what takes a chat out of hiding (spec/04 § Hidden).
    // `setArchived`/`setHidden` emit the state themselves, so only the case
    // where neither applies has to.
    const moved = state.status === 'archived' || state.hidden;
    if (state.status === 'archived') await this.setArchived(chatId, false);
    if (state.hidden) await this.setHidden(chatId, false);
    if (!moved) this.emitState(chatId);
    // A question or report is the chat having something to show: it ends an
    // until-complete snooze now, whatever work is left.
    if (this.chatState.get(chatId)?.snoozedUntil === SNOOZE_UNTIL_COMPLETE) {
      this.wakeFromSnooze(chatId);
    }
  }

  /**
   * spec/04 § Current status — the action a `patch_ask_human` asked for has
   * happened. Clears the ask (the "waiting on you" mark, and the goal hold) and
   * puts the chat back into the snooze the ask had woken it from, when that
   * snooze is still running.
   *
   * `user`: the person pressed Done, so the agent is told with a short user turn
   * "The user says they have done this: <task>…" (which also resumes a goal waiting on them), or with
   * `rejected` "Rejected: <task>" — they will not do it, and the agent carries on
   * without it. `agent`: the
   * agent saw it had happened itself and is already running, so nothing is sent.
   * Throws when nothing is outstanding (NO FALLBACK: a stale Done says so).
   */
  async resolveAsk(chatId: string, by: 'user' | 'agent', rejected = false): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (!this.isAskingQuestion(state) || state.declaredStatus === null) {
      throw new Error(`resolveAsk: ${chatId} is not waiting on an action`);
    }
    const task = state.declaredStatus.text;
    const restore = this.snoozeToRestore(chatId);
    // The goal hold lifts now even when the Done turn has to queue behind a
    // running one.
    this.cancelGoalHoldTimer(chatId);
    if (state.goalProgress?.waitingOnUser) {
      state.goalProgress = { ...state.goalProgress, waitingOnUser: false };
    }
    // Done / Reject is an explicit answer, so the ask clears now — unlike a
    // free-text message, which may be a side remark and only clears it once its
    // turn settles.
    state.declaredStatus = null;
    state.statusKind = null;
    state.statusSummary = null;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      declaredStatus: null,
      updatedAt: this.opts.now(),
    }));
    this.emitState(chatId);
    if (by === 'user') {
      await this.sendInput({
        chatId,
        message: rejected
          ? `Rejected: ${task}`
          : `The user says they have done this: ${task}. Check it has taken effect, then continue.`,
        localId: randomUUID(),
      });
    }
    if (restore === null) return;
    // An until-complete snooze only makes sense while there is work to wait for.
    if (restore.until === SNOOZE_UNTIL_COMPLETE && !this.hasWorkToComplete(chatId)) return;
    await this.setSnoozed(chatId, restore.until, {
      setId: restore.setId,
      ...(restore.waitForSet ? { waitForSet: true } : {}),
    });
  }

  /**
   * A question or permission that woke a snoozed chat has been dealt with (a
   * turn is running and nothing is waiting on the person): the chat goes back
   * into the snooze it was woken from, so it leaves the list again by itself.
   */
  private resumeSnoozeAfterAnswer(chatId: string): void {
    const state = this.chatState.get(chatId);
    if (!state || this.isAskingQuestion(state)) return;
    if (this.aggregateActivity(chatId) === 'awaiting-permission') return;
    const restore = this.snoozeToRestore(chatId);
    if (restore === null) return;
    if (restore.until === SNOOZE_UNTIL_COMPLETE && !this.hasWorkToComplete(chatId)) return;
    void this.setSnoozed(chatId, restore.until, {
      setId: restore.setId,
      ...(restore.waitForSet ? { waitForSet: true } : {}),
    }).catch((err) => {
      this.opts.logger.warn({ chatId, err }, 'could not return the chat to its snooze');
    });
  }

  /** The snooze a `patch_ask_human` ended, if it is still worth going back to. */
  private snoozeToRestore(
    chatId: string,
  ): { until: number; setId: string; waitForSet: boolean } | null {
    const state = this.chatState.get(chatId);
    if (!state || state.snoozedUntil !== null) return null;
    const last = state.snoozeRecords[state.snoozeRecords.length - 1];
    if (!last || last.endedAt === null || last.outcome.kind !== 'waiting') return null;
    if (last.until !== SNOOZE_UNTIL_COMPLETE && last.until <= this.opts.now()) return null;
    return { until: last.until, setId: last.setId, waitForSet: last.waitForSet === true };
  }

  private cancelGoalHoldTimer(chatId: string): void {
    const t = this.goalHoldTimers.get(chatId);
    if (t !== undefined) clearTimeout(t);
    this.goalHoldTimers.delete(chatId);
  }

  /**
   * spec/04 § Goals — blocked. The agent itself says it needs the user
   * (`patch_ask_human`): an armed goal is held exactly as if the judge had said
   * `blocked`. With `resumeAt` (epoch ms) the hold also lifts when that time
   * passes and the agent is sent back to work. No-op without an armed goal.
   */
  holdGoalForUser(chatId: string, resumeAt?: number): void {
    const state = this.chatState.get(chatId);
    if (!state || state.goal === null || !state.goalProgress) return;
    state.goalProgress = { ...state.goalProgress, waitingOnUser: true, waitingOnOthers: false };
    this.cancelGoalHoldTimer(chatId);
    if (resumeAt !== undefined) {
      const delay = Math.max(0, resumeAt - this.opts.now());
      const timer = setTimeout(() => {
        this.goalHoldTimers.delete(chatId);
        const s = this.chatState.get(chatId);
        if (!s || s.goal === null || !s.goalProgress?.waitingOnUser) return;
        s.goalProgress = { ...s.goalProgress, waitingOnUser: false };
        this.emitState(chatId);
        if (this.isTurnRunning(chatId)) return;
        const reason = 'The time you were waiting for has passed. Carry on.';
        void this.sendInput({
          chatId,
          message: buildGoalNotMetMessage(s.goal, reason),
          localId: randomUUID(),
          origin: 'machine',
          goalTrigger: { reason },
        }).catch((err) => {
          this.opts.logger.warn({ chatId, err }, 'goal timed hold: resume failed to send');
        });
      }, delay);
      timer.unref?.();
      this.goalHoldTimers.set(chatId, timer);
    }
    this.emitState(chatId);
  }

  async setArchived(chatId: string, archived: boolean): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    // Special threads hold fixed sidebar slots and have no "off the home
    // screen" state to hold — that concept is `setDisabled` for them instead
    // (spec/06 § Disabled). Mirrors the existing setName/setSnoozed guards.
    if (archived && isReservedSpecialThread(chatId)) {
      throw new Error(`setArchived: ${chatId} is a special thread and cannot be archived`);
    }
    // Archiving is an interaction with the chat's snooze set.
    if (archived) this.clearSnoozeBack(chatId);
    const desired = archived ? 'archived' : 'active';
    if (state.status === desired) {
      this.emitState(chatId);
      return;
    }
    const now = this.opts.now();
    state.status = desired;
    state.archivedAt = archived ? now : null;
    state.lastUpdated = now;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      status: desired,
      archivedAt: archived ? now : null,
      updatedAt: now,
    }));
    // Status first, so anything racing the stop already sees a chat that is
    // archived; the stop's own settling frames then carry it too.
    if (archived) {
      // Archiving kills these silently; recorded so the chat is told on restore.
      const stopped = this.describeWorkToStop(chatId);
      this.opts.metaStore.update(chatId, (m) => ({
        ...m,
        archiveStopped: stopped.length > 0 ? stopped : undefined,
      }));
    } else {
      this.announceArchiveStopped(chatId);
    }
    if (archived) await this.stopAllWork(chatId);
    if (archived) this.closeBrowserWork(chatId);
    this.emitState(chatId);
  }

  /** One line per background task, wake or subagent that archiving is about to kill. */
  private describeWorkToStop(chatId: string): string[] {
    const lines: string[] = [];
    for (const rec of this.watch.list(chatId)) {
      if (rec.status === 'running') lines.push(`background task "${rec.description}"`);
    }
    if (this.wake.peek(chatId) !== null) lines.push('scheduled wake');
    for (const m of this.opts.metaStore.list()) {
      if (m.subagent?.parentChatId === chatId && m.subagent.outcome === undefined) {
        lines.push(`subagent "${m.subagent.label}"`);
      }
    }
    return lines;
  }

  /** On restore: put in the log what archiving stopped, so nobody waits on it. */
  private announceArchiveStopped(chatId: string): void {
    const stopped = this.opts.metaStore.read(chatId)?.archiveStopped;
    if (!stopped || stopped.length === 0) return;
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `Chat was archived · stopped: ${stopped.join(', ')}. No results will arrive from these.`,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
    });
  }

  /**
   * Archived means stopped (spec/04 § Lifecycle): end everything the chat has
   * in motion, so that nothing it set going can fire later and start it again.
   *
   * The queue is emptied BEFORE the stop, because stopping hands the pump on to
   * the next queued turn — that is how promote works — and a turn that started
   * running here would run in an archived chat. The timers go after it, because
   * the stop is what settles any turn that might otherwise arm one.
   */
  private async stopAllWork(chatId: string): Promise<void> {
    const queued = this.turnQueues.get(chatId)?.splice(0) ?? [];
    for (const item of queued) {
      this.emit({ type: 'chat.dequeued', chatId, localId: item.localId, reason: 'cancelled' });
    }
    await this.stopChat(chatId);
    this.wake.cancel(chatId);
    // `watch.stop` never delivers a completion (watch.ts), so killing a task
    // does not post a message that would start the chat again.
    for (const rec of this.watch.list(chatId)) {
      if (rec.status === 'running') this.watch.stop(chatId, rec.taskId);
    }
    // A turn parked on a usage limit or a retry backoff is still owed, and its
    // timer would re-send it — which, being a message, would un-archive.
    const limitTimer = this.rateLimitTimers.get(chatId);
    if (limitTimer !== undefined) clearTimeout(limitTimer);
    this.rateLimitTimers.delete(chatId);
    this.rateLimitPendingTurns.delete(chatId);
    this.rateLimitResumingAt.delete(chatId);
    // The limit block stays: it is the notice of why the reply never came
    // (which account, when it lifts), and archiving does not un-say it.
    this.resumeKindMap.delete(chatId);
    const retryTimer = this.sdkRetryTimers.get(chatId);
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    this.sdkRetryTimers.delete(chatId);
    this.sdkRetryCount.delete(chatId);
    // Backoff and failover memory belong to the work just stopped: left behind,
    // the chat's next overload would start at the 60s cap, and an account that
    // was bounced would still be marked as tried.
    this.overloadRetryCount.delete(chatId);
    this.failoverTriedAccounts.delete(chatId);
    this.anyAccountChats.delete(chatId);
    this.failoverRerunPending.delete(chatId);
    const goalPoll = this.goalWatchPollTimers.get(chatId);
    if (goalPoll !== undefined) clearTimeout(goalPoll);
    this.goalWatchPollTimers.delete(chatId);
    this.cancelGoalHoldTimer(chatId);
    this.goalDeferLogged.delete(chatId);
    this.parkedTurns.delete(chatId);
    this.persistPendingTurns(chatId);
    // spec/04 § Branching — "Archiving/stopping the chat stops all its
    // branches": every OTHER branch's own independent pump too, queue and all.
    const meta = this.opts.metaStore.read(chatId);
    const activeBranchId = meta?.activeBranchId;
    for (const b of meta?.branches ?? []) {
      if (b.branchId === activeBranchId) continue;
      const key = this.branchKey(chatId, b.branchId);
      const queued = this.sideBranchQueues.get(key)?.splice(0) ?? [];
      for (const item of queued) {
        this.emit({ type: 'chat.dequeued', chatId, localId: item.localId, reason: 'cancelled' });
      }
      this.stopBranch(chatId, b.branchId);
    }
  }

  /**
   * Hide / show a chat (spec/04 § Hidden): running, but out of the active list.
   * `false` is the Hidden section's Show. Refused for special threads, which
   * hold fixed sidebar slots, and for a chat that is not active — an archived
   * chat is stopped, and hidden is a state of running (NO FALLBACK: the caller
   * is told, not quietly given something else).
   */
  async setHidden(chatId: string, hidden: boolean, opts: { byUser?: boolean } = {}): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (hidden && isReservedSpecialThread(chatId)) {
      throw new Error(`setHidden: ${chatId} is a special thread and cannot be hidden`);
    }
    if (hidden && state.status !== 'active') {
      throw new Error(
        `setHidden: only an active chat can be hidden (${chatId} is ${state.status})`,
      );
    }
    this.rehideOnExpiry.delete(chatId);
    if (state.hidden === hidden) {
      this.emitState(chatId);
      return;
    }
    state.hidden = hidden;
    this.bumpForSectionMove(state);
    // spec/04 § Hidden — the agent is told on its next turn. Undoing a change
    // the agent was never told about cancels it instead of announcing a no-op.
    const notice = hidden ? 'hidden' : 'shown';
    state.hiddenNotice =
      state.hiddenNotice !== null && state.hiddenNotice !== notice ? null : notice;
    // Like snooze, moving between sections is not activity: `updatedAt` stays
    // as it was, so the chat keeps its place by recency. `lastUpdated` moves
    // only so a surface can tell this state from an older roster snapshot.
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      hidden,
      hiddenByUser: hidden && opts.byUser === true ? true : undefined,
      updatedAt: m.updatedAt,
    }));
    this.emitState(chatId);
  }

  /** True while a `patch_delegate` subagent of `parentChatId` has not yet finished. */
  private hasRunningDelegates(parentChatId: string): boolean {
    return this.countRunningDelegates(parentChatId) > 0;
  }

  /**
   * Counted from the in-memory chat states, never `metaStore.list()`: this runs
   * inside every state event, and on reconnect a state event goes out for every
   * chat — a disk scan here made reconnect chats × chats file reads and froze
   * a 9,000-chat host for an hour. `state.subagent` mirrors `meta.subagent`,
   * outcome included (`settleDelegate`, `clearDelegateOutcome`).
   */
  private countRunningDelegates(parentChatId: string): number {
    let n = 0;
    for (const s of this.chatState.list()) {
      if (s.subagent?.parentChatId === parentChatId && s.subagent.outcome === undefined) n++;
    }
    return n;
  }

  /**
   * Turn a special thread on/off (spec/06 § Disabled) — the real "off" switch
   * special threads use instead of archive (which `setArchived` refuses for
   * them). Disabling Manager stops finished chats being sent to it (the
   * server's collector and `deliverFinishedChats` check this flag); disabling Speakers stops
   * its own ingress handlers from delivering a turn. The chat itself is
   * untouched otherwise — still openable, still in its fixed sidebar slot,
   * just greyed out with its composer inactive.
   */
  async setDisabled(chatId: string, disabled: boolean): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (!isReservedSpecialThread(chatId)) {
      throw new Error(`setDisabled: ${chatId} is not a special thread`);
    }
    if (state.disabled === disabled) {
      this.emitState(chatId);
      return;
    }
    state.disabled = disabled;
    state.lastUpdated = this.opts.now();
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      disabled,
      updatedAt: this.opts.now(),
    }));
    this.emitState(chatId);
  }

  /**
   * The user made this host the home of a special thread (spec/06 § Changing
   * home). The thread's record carries on from `nextSeq` under the same chat id,
   * a divider marks the handover naming both hosts, and `message`, the summary
   * the user approved, goes as an ordinary message (nothing when it is empty).
   */
  async handOverThread(
    chatId: string,
    handover: {
      nextSeq: number;
      fromHostName: string;
      toHostName: string;
      message: string;
      folderReset?: string;
    },
  ): Promise<void> {
    this.continueFrom(chatId, handover.nextSeq);
    const at = this.opts.now();
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `Home moved · ${handover.fromHostName} to ${handover.toHostName}`,
      seq: this.bumpSeq(chatId),
      createdAt: at,
    });
    if (handover.folderReset !== undefined) {
      this.emit({
        type: 'chat.message',
        chatId,
        role: 'system',
        content: `Folder back to the default · ${handover.folderReset} is on ${handover.fromHostName}`,
        seq: this.bumpSeq(chatId),
        createdAt: at,
      });
    }
    if (handover.message.trim() === '') return;
    await this.sendInput({
      chatId,
      message: handover.message,
      localId: `handover-${chatId}-${at}`,
      fromUser: true,
    });
  }

  /**
   * This host takes over a chat of a host it replaces (spec/11 § Replacing a
   * host). The chat keeps its id and continues from the server's high-water
   * mark. Its `meta.json` is written from what the server's record holds,
   * naming the provider session the record last saw: the user carried the
   * session files across, and a session that did not come is found missing at
   * the next turn and ends the model's memory there, saying so. A chat this host
   * already has (its directory came across too) keeps what it has and only
   * moves its numbering forward. A folder that is not here marks the chat
   * folder-missing when it loads, as for any chat.
   */
  adoptChat(chat: AdoptedChat): void {
    if (this.opts.metaStore.read(chat.chatId) === undefined) {
      const now = this.opts.now();
      this.opts.metaStore.write({
        chatId: chat.chatId,
        folder: chat.folder,
        name: chat.name,
        nextSeq: chat.nextSeq,
        pinned: chat.pinned,
        pinnedAt: chat.pinned ? now : null,
        disabled: false,
        status: chat.status,
        archivedAt: chat.status === 'archived' ? now : null,
        ...(chat.model !== undefined ? { model: chat.model } : {}),
        ...(chat.permissionMode !== undefined ? { permissionMode: chat.permissionMode } : {}),
        ...(chat.sessionId !== undefined ? { sessionId: chat.sessionId } : {}),
        createdAt: chat.createdAt ?? now,
        updatedAt: now,
        lastUserActivity: now,
      });
    }
    if (!this.chatState.get(chat.chatId)) {
      throw new Error(`adoptChat: ${chat.chatId} could not be loaded after writing its meta.json`);
    }
    this.continueFrom(chat.chatId, chat.nextSeq);
    this.emitState(chat.chatId);
  }

  /**
   * This host takes over writing a chat whose record the server holds up to
   * `nextSeq - 1` (a change of the Manager's home, a replaced host). The chat's
   * numbering moves forward to `nextSeq`, never back, and is saved in its
   * `meta.json` at once, so a restart before the chat next writes still
   * carries on from there rather than from this host's own older log.
   */
  continueFrom(chatId: string, nextSeq: number): void {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (nextSeq <= state.nextSeq) return;
    state.nextSeq = nextSeq;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      nextSeq: Math.max(m.nextSeq, nextSeq),
      updatedAt: this.opts.now(),
    }));
  }

  /**
   * The server says its log of this chat reaches `through` (`chat.committed`).
   * The chat's numbering never falls at or below it, so a chat the server holds
   * further on than this host's own log (another host ran it, or this host's log
   * was lost) carries on from the server's numbering rather than colliding.
   */
  noteCommitted(chatId: string, through: number): void {
    const state = this.chatState.get(chatId);
    if (!state) return;
    if (through + 1 > state.nextSeq) state.nextSeq = through + 1;
  }

  /**
   * spec/04 § Resume — the chat's provider session is gone and Patch does not
   * rebuild it. The session id is cleared so the next turn starts a fresh
   * session, and a divider in the record says plainly that the model's memory
   * of the chat ends here (surfaces offer "Start a linked chat" beside it).
   * The record itself is untouched and stays readable.
   */
  private endSessionMemory(chatId: string, why: string): void {
    const state = this.chatState.get(chatId);
    if (state) {
      state.sessionId = undefined;
      state.sessionAccountId = undefined;
    }
    this.opts.metaStore.update(chatId, (m) => {
      const {
        sessionId: _session,
        sessionAccountId: _account,
        managerPromptNoted: _noted,
        ...rest
      } = m;
      void _session;
      void _account;
      void _noted;
      return { ...rest, updatedAt: this.opts.now() };
    });
    // A chat restored from disk is otherwise held to resuming; with nothing to
    // resume its next turn is a first turn.
    this.hydratedFromDisk.delete(chatId);
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `The model's memory of this chat ends here: ${why}. The next message starts a new session.`,
      sessionGone: true,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
    });
  }

  /**
   * The Manager's bounded context (spec/06 § Bounded context), through
   * what the provider supports: a fresh session, never a rebuilt one. Once
   * the current session holds `managerContextWindow` messages, counting the
   * ones it was handed, the session is retired, a divider marks it, and the
   * last half-window of messages from Patch's record are returned as a `Handoff` note for
   * the front of this turn's message — recorded and shown like every note, so
   * nothing reaches the model unseen. Empty when no handover is due.
   */
  private managerHandover(chatId: string): string {
    const window = this.opts.managerContextWindow;
    const state = this.chatState.get(chatId);
    const meta = this.opts.metaStore.read(chatId);
    if (window === undefined || window <= 0 || !state?.sessionId || !meta) return '';
    if (this.sessionMessages(chatId, meta) < window) return '';
    const handoff = this.recordHandoff(chatId, carriedMessages(window));
    this.retireSession(chatId, handoff.carried);
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `New session · the last ${carriedWords(handoff.carried)} carried over`,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
    });
    this.opts.logger.info(
      { chatId, window, carried: handoff.carried },
      'manager: fresh session, recent conversation carried in a visible note',
    );
    return handoff.note;
  }

  /**
   * The messages the chat's current session holds: those handed to it in its
   * `Handoff` note and those recorded since it began.
   */
  private sessionMessages(
    chatId: string,
    meta: { sessionFromSeq?: number; sessionCarried?: number },
  ): number {
    const from = meta.sessionFromSeq ?? 0;
    return (
      (meta.sessionCarried ?? 0) + this.recordMessages(chatId).filter((m) => m.seq >= from).length
    );
  }

  /** The chat's user and assistant messages on its active track, from Patch's record. */
  private recordMessages(
    chatId: string,
  ): Array<{ seq: number; role: 'user' | 'assistant'; content: string }> {
    const meta = this.opts.metaStore.read(chatId);
    if (!meta) return [];
    const branchId = meta.activeBranchId ?? this.branchIdFor(chatId);
    return readTrack(this.chatLog, chatId, meta, branchId, -1).flatMap(({ event }) =>
      event.type === 'chat.message' &&
      (event.role === 'user' || event.role === 'assistant') &&
      event.content.trim() !== ''
        ? [{ seq: event.seq, role: event.role, content: event.content }]
        : [],
    );
  }

  /**
   * A special thread's fresh session is handed the last `window` messages of
   * Patch's own record, quoted, as a `Handoff` note for the front of its first
   * turn (spec/06 § Bounded context, § Session rotation). The note is an entry
   * like any other, so what the new session was given is in the record.
   */
  private recordHandoff(chatId: string, window: number): { note: string; carried: number } {
    const name = chatId === SPECIAL_THREAD_IDS.manager ? 'Manager' : 'Speakers';
    const recent = this.recordMessages(chatId).slice(-window);
    const lines = recent.map(
      (m) =>
        `${m.role === 'user' ? 'User' : name}: ${m.content.length > MANAGER_HANDOVER_MESSAGE_CHARS ? `${m.content.slice(0, MANAGER_HANDOVER_MESSAGE_CHARS)}…` : m.content}`,
    );
    return {
      carried: recent.length,
      note: noteBlock(
        'Handoff',
        `This is a fresh session of the ${name} thread. The last ${recent.length} messages of its conversation follow, as Patch recorded them; older ones are in its history.\n\n${lines.join('\n\n')}`,
      ),
    };
  }

  /**
   * Clear the chat's session so its next turn starts a fresh one. `carried`
   * is how many messages that fresh session is handed in a `Handoff` note.
   */
  private retireSession(chatId: string, carried = 0): void {
    const state = this.chatState.get(chatId);
    if (state) {
      state.sessionId = undefined;
      state.sessionAccountId = undefined;
    }
    this.opts.metaStore.update(chatId, (m) => {
      const {
        sessionId: _session,
        sessionAccountId: _account,
        sessionCarried: _carried,
        managerPromptNoted: _noted,
        ...rest
      } = m;
      void _session;
      void _account;
      void _carried;
      void _noted;
      return {
        ...rest,
        ...(carried > 0 ? { sessionCarried: carried } : {}),
        updatedAt: this.opts.now(),
      };
    });
  }

  /**
   * Retire a special thread's provider session and start a fresh one (spec/06
   * § Session rotation): the scheduled alternative to waiting for the
   * provider's own compaction. The fresh session's first message carries the
   * last messages of Patch's record as a visible `Handoff` note. `chatId` never
   * changes: only the session underneath it does. Refuses a chat that's
   * mid-turn (the caller retries next cycle). `carry: false` is Clear
   * (spec/06 § Bounded context): the session is retired with no carry-over and
   * nothing is sent; the next turn starts fresh with only the Manager prompt.
   */
  async rotateThread(chatId: string, opts: { carry?: boolean } = {}): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (!isReservedSpecialThread(chatId)) {
      throw new Error(`rotateThread: ${chatId} is not a special thread`);
    }
    if (state.activity === 'running' || state.activity === 'awaiting-permission') {
      throw new Error(`rotateThread: ${chatId} is mid-turn`);
    }
    if (state.sessionId === undefined) {
      // Nothing to rotate away from — a thread that has never run a turn (or
      // was already rotated onto a session that has not run one yet).
      this.opts.logger.info({ chatId }, 'rotateThread: no session yet, nothing to rotate');
      return;
    }
    if (opts.carry === false) {
      this.emit({
        type: 'chat.message',
        chatId,
        role: 'system',
        content: 'Cleared · new session',
        seq: this.bumpSeq(chatId),
        createdAt: this.opts.now(),
      });
      this.retireSession(chatId);
      this.emitState(chatId);
      this.opts.logger.info({ chatId }, 'rotateThread: session cleared, nothing carried');
      return;
    }
    // What the fresh session is given comes from Patch's own record, never
    // from a request to the outgoing session the user would not see.
    const handoff = this.recordHandoff(
      chatId,
      carriedMessages(this.opts.managerContextWindow ?? DEFAULT_CONTEXT_WINDOW),
    );
    // Boundary marker, same arrangement a compaction boundary uses — a system
    // chat.message, so it shows with the rest of the chat.
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `Session rotated · the last ${carriedWords(handoff.carried)} carried over`,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
    });
    this.retireSession(chatId, handoff.carried);
    this.opts.logger.info(
      { chatId, carried: handoff.carried },
      'rotateThread: session rotated, fresh session gets a visible handoff from the record',
    );
    // The fresh session's first message: the handoff note (its own entry in
    // the record) and a line saying why it is there. Patch started it, not a person.
    await this.sendInput({
      chatId,
      message: `${handoff.note}Picking up after a scheduled session rotation.`,
      localId: `rotation-${chatId}-${this.opts.now()}`,
      origin: 'machine',
    });
  }

  /**
   * A finished chat's last assistant message, read from the end of the record
   * on whichever host the chat is on: this host's own log, or the server's
   * record through the relay `patch_peek` uses.
   */
  private async lastAssistantText(chat: ManagerFinishedChat): Promise<string> {
    if (chat.hostId === this.opts.hostId) {
      const meta = this.opts.metaStore.read(chat.chatId);
      if (!meta || !this.chatState.has(chat.chatId)) throw new ChatNotFoundError(chat.chatId);
      const branchId = meta.activeBranchId ?? this.branchIdFor(chat.chatId);
      const track = readTrack(this.chatLog, chat.chatId, meta, branchId, -1);
      for (let i = track.length - 1; i >= 0; i--) {
        const event = track[i]!.event;
        if (event.type === 'chat.message' && event.role === 'assistant' && event.content.trim()) {
          return event.content;
        }
      }
      return '';
    }
    if (!this.opts.peekRemoteChat) {
      throw new Error('this host cannot read another host’s chats');
    }
    const peek = await this.opts.peekRemoteChat({
      sourceChatId: SPECIAL_THREAD_IDS.manager,
      targetChatId: chat.chatId,
      limit: 1,
    });
    const state = peek.chat_state as { lastMessages?: unknown; lastMessage?: unknown } | null;
    if (!state || !Array.isArray(state.lastMessages)) {
      throw new Error('the Patch server did not say what the chat last said; update the server');
    }
    return typeof state.lastMessage === 'string' ? state.lastMessage : '';
  }

  private managerDisabled(): boolean {
    return this.chatState.get(SPECIAL_THREAD_IDS.manager)?.disabled === true;
  }

  /**
   * Tell the Manager which chats finished (spec/06 § Finished chats): one
   * machine turn into its own conversation, a `Finished · <name>` note per
   * chat (id, host, folder, link, last reply) and a plain line after them.
   * A Manager mid-turn queues it like any other message. A chat whose
   * record cannot be read still gets its note, saying so, so nothing is
   * dropped unseen.
   */
  async deliverFinishedChats(req: {
    runId: string;
    chats: ManagerFinishedChat[];
    windowMinutes?: number;
  }): Promise<ManagerFinishedResultEvent> {
    const result = (delivered: number, error?: string): ManagerFinishedResultEvent => ({
      type: 'manager.finished_result',
      runId: req.runId,
      delivered,
      ...(error !== undefined ? { error } : {}),
    });
    if (!this.chatState.has(SPECIAL_THREAD_IDS.manager)) {
      return result(0, 'this host does not run the Manager');
    }
    // The server stops collecting for a disabled Manager, but a delivery
    // already on its way still arrives.
    if (this.managerDisabled()) return result(0, 'the Manager is disabled');
    const notes = await Promise.all(
      req.chats.map(async (chat) => {
        let reply: string;
        try {
          reply = (await this.lastAssistantText(chat)) || '(no reply in its record)';
        } catch (err) {
          this.opts.logger.warn(
            { chatId: chat.chatId, err: (err as Error).message },
            'manager-finished: could not read the chat’s last reply',
          );
          reply = `(its last reply could not be read: ${(err as Error).message})`;
        }
        const label = `Finished · ${chatLabel(chat).replace(/[\]\n]/g, ' ')}`;
        return noteBlock(
          label,
          [
            `Chat: ${chat.chatId}`,
            `Host: ${chat.hostName ?? chat.hostId}`,
            `Folder: ${chat.folder}`,
            `Link: patch://chats/${chat.chatId}`,
            '',
            'Last reply:',
            reply,
          ].join('\n'),
        );
      }),
    );
    try {
      await this.sendInput({
        chatId: SPECIAL_THREAD_IDS.manager,
        message: notes.join('') + finishedLine(req.chats, req.windowMinutes),
        localId: `finished-${req.runId}`,
        origin: 'machine',
      });
    } catch (err) {
      const message = (err as Error).message;
      this.opts.logger.error({ runId: req.runId, err: message }, 'manager-finished: not delivered');
      // The server sends these chats again; the thread says why they are late.
      this.emit({
        type: 'chat.message',
        chatId: SPECIAL_THREAD_IDS.manager,
        role: 'system',
        content: `Finished chats not delivered: ${message}`,
        seq: this.bumpSeq(SPECIAL_THREAD_IDS.manager),
        createdAt: this.opts.now(),
      });
      return { ...result(0, message), recorded: true };
    }
    return result(req.chats.length);
  }

  /**
   * Snooze / unsnooze a chat (spec/04 § Snooze). `snoozedUntil` is an ABSOLUTE
   * ms epoch (the surface resolves its preset — a relative delta would drift in
   * flight); `null` unsnoozes. Persists to meta.json, arms the wake timer, and
   * emits `chat.state`. Orthogonal to `status`: the chat stays `active` and keeps
   * running — only where it is listed changes.
   *
   * NO FALLBACK: a timestamp already in the past throws rather than being
   * silently rounded up to "now", and special threads (fixed sidebar slots)
   * cannot be snoozed.
   */
  async setSnoozed(
    chatId: string,
    snoozedUntil: number | null,
    opts: { setId?: string; byAgent?: boolean; waitForSet?: boolean } = {},
  ): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (isReservedSpecialThread(chatId)) {
      throw new Error(`setSnoozed: ${chatId} is a special thread and cannot be snoozed`);
    }
    const now = this.opts.now();
    if (snoozedUntil !== null && snoozedUntil <= now) {
      throw new Error(`setSnoozed: snoozedUntil ${snoozedUntil} is in the past (now ${now})`);
    }
    if (opts.waitForSet === true && (snoozedUntil !== SNOOZE_UNTIL_COMPLETE || !opts.setId)) {
      throw new Error('setSnoozed: waitForSet needs an until-complete snooze with a setId');
    }
    if (snoozedUntil === SNOOZE_UNTIL_COMPLETE) {
      // Nothing running means nothing to wait for (NO FALLBACK: say so). A
      // project snooze waits on the set, so an idle chat may join one that
      // already has a chat with work in it.
      const joinsBusySet =
        opts.waitForSet === true && this.waitingSetMembers(opts.setId!).some((id) => id !== chatId);
      if (!this.hasWorkToComplete(chatId) && !joinsBusySet) {
        throw new Error(`setSnoozed: ${chatId} has no running work to snooze until complete`);
      }
      // "Until done" is held by a goal: one is written from the conversation
      // when the chat has none, so there is something to judge the chat against.
      if (state.goal === null && opts.waitForSet !== true && state.snoozedUntil !== snoozedUntil) {
        await this.draftSnoozeGoal(chatId);
      }
    }
    if (state.snoozedUntil === snoozedUntil) {
      this.emitState(chatId);
      return;
    }
    const open = openSnoozeRecord(state.snoozeRecords);
    if (snoozedUntil !== null) {
      if (open) {
        this.replaceLastSnoozeRecord(chatId, { ...open, until: snoozedUntil });
      } else {
        // Snoozing again is an interaction: a set that came back stops saying so.
        this.clearSnoozeBack(chatId);
        const record: SnoozeRecord = {
          setId: opts.setId ?? `set-${chatId}-${now}`,
          startedAt: now,
          startSeq: this.chatLog.recordedHighWater(chatId),
          until: snoozedUntil,
          endedAt: null,
          outcome: { kind: 'none' },
          ...(opts.waitForSet === true ? { waitForSet: true } : {}),
          backCleared: false,
        };
        state.snoozeRecords = [...state.snoozeRecords, record].slice(-MAX_SNOOZE_RECORDS);
        this.snoozeLastActivity.set(chatId, this.aggregateActivity(chatId));
        if (
          this.aggregateActivity(chatId) === 'awaiting-permission' ||
          this.isAskingQuestion(state)
        ) {
          this.snoozeWaitingAtStart.add(chatId);
        }
      }
    } else if (open) {
      // Unsnoozed by a person: they are interacting, so nothing is left to say.
      // An agent's patch_send_to ends it too, but that is the chat coming back.
      this.finishSnoozeRecord(chatId, now, opts.byAgent !== true);
    }
    state.snoozedUntil = snoozedUntil;
    // A snooze is not activity: `updatedAt` is untouched so the chat returns to
    // the list where it left (spec/04 § Snooze). `lastUpdated` still moves so a
    // surface can tell this state from an older roster snapshot.
    this.bumpForSectionMove(state);
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      snoozedUntil,
      snoozeRecords: state.snoozeRecords,
      updatedAt: m.updatedAt,
    }));
    this.armSnoozeTimer(chatId, snoozedUntil);
    this.emitState(chatId);
  }

  /**
   * Hide / snooze change what a surface shows, so `lastUpdated` must move: it is
   * how a phone tells this state from a stale roster. Strictly increasing, so
   * two changes in the same millisecond still order.
   */
  private bumpForSectionMove(state: { lastUpdated: number }): void {
    state.lastUpdated = Math.max(this.opts.now(), state.lastUpdated + 1);
  }

  /**
   * Running, idle between turns with a goal still to be judged, idle with a
   * one-shot self-wake armed (the chat is about to wake itself), or waiting on a
   * delegated agent that has not returned. A loop never completes, so it is not
   * work to wait for.
   */
  private hasWorkToComplete(chatId: string): boolean {
    const state = this.chatState.get(chatId);
    const wake = this.wake.peek(chatId);
    return (
      this.aggregateActivity(chatId) === 'running' ||
      // A turn still being started (its preflight can wait seconds on a macOS
      // folder prompt) already holds its abort handle, and is work too.
      this.aborters.has(chatId) ||
      this.failoverRerunPending.has(chatId) ||
      // Cut off and waiting for Continue: the turn is still coming back.
      this.interruptedChats.has(chatId) ||
      state?.turnRetrying === true ||
      (state?.goal ?? null) !== null ||
      (wake !== null && wake.every === undefined) ||
      // A running patch_watch is the chat waiting for an outside event (an email
      // reply, a build): the snooze lasts until it fires.
      this.watch.count(chatId) > 0 ||
      this.hasRunningDelegates(chatId)
    );
  }

  /**
   * "Until complete" (spec/04 § Snooze): the snooze ends when the chat's work
   * does — no turn running, no goal left to judge and no delegated agent still
   * running — or sooner if it stops
   * for a person (a permission, a question, an error), since nothing more will
   * happen without them.
   */
  private wakeIfSnoozeComplete(chatId: string): void {
    const state = this.chatState.get(chatId);
    if (!state || state.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) return;
    const activity = this.aggregateActivity(chatId);
    // An errored turn the retry ladder is about to run again is not waiting on
    // a person: only an error the ladder has given up on is.
    // A chat already waiting on a person when it was snoozed (a goal parked on
    // something in the world) would otherwise wake the moment it is snoozed.
    // Only a stop that begins after the snooze counts.
    const waiting = activity === 'awaiting-permission' || this.isAskingQuestion(state);
    if (!waiting) this.snoozeWaitingAtStart.delete(chatId);
    const needsPerson =
      (waiting && !this.snoozeWaitingAtStart.has(chatId)) ||
      (activity === 'errored' && !state.turnRetrying);
    if (needsPerson) {
      this.wakeFromSnooze(
        chatId,
        activity === 'errored'
          ? 'it hit an error'
          : activity === 'awaiting-permission'
            ? 'it is waiting for your permission'
            : 'it needs you',
      );
      return;
    }
    const open = openSnoozeRecord(state.snoozeRecords);
    if (open?.waitForSet !== true) this.watchForStrandedSnooze(chatId);
    if (open?.waitForSet === true) {
      // A project snooze: the whole set comes back together, once none of it has work.
      const members = this.waitingSetMembers(open.setId);
      if (members.some((id) => this.hasWorkToComplete(id))) return;
      for (const id of members) this.wakeFromSnooze(id);
      return;
    }
    if (this.hasWorkToComplete(chatId)) return;
    this.wakeFromSnooze(chatId);
  }

  /**
   * Nothing is left that could bring a goal-held chat back on its own: the goal
   * is still open but no turn is running or queued, nothing is being judged, and
   * no watch, wake, delegate or hold is pending. Coming back must not depend on
   * the agent remembering to do anything (spec/04 § Snooze — until done).
   */
  private isStrandedForSnooze(chatId: string): boolean {
    const state = this.chatState.get(chatId);
    if (!state || state.goal === null) return false;
    return (
      this.aggregateActivity(chatId) === 'idle' &&
      !this.pumping.has(chatId) &&
      !this.failoverRerunPending.has(chatId) &&
      !this.interruptedChats.has(chatId) &&
      state.turnRetrying !== true &&
      !this.goalEvalsInFlight.has(chatId) &&
      !this.goalWatchPollTimers.has(chatId) &&
      !this.goalHoldTimers.has(chatId) &&
      this.watch.count(chatId) === 0 &&
      this.wake.peek(chatId) === null &&
      !this.hasRunningDelegates(chatId)
    );
  }

  /** Arm (or cancel) the grace timer that ends a stranded goal-held snooze. */
  private watchForStrandedSnooze(chatId: string): void {
    if (this.chatState.get(chatId)?.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) return;
    const stranded = this.isStrandedForSnooze(chatId);
    const armed = this.snoozeStrandedTimers.get(chatId);
    if (!stranded) {
      if (armed !== undefined) {
        clearTimeout(armed);
        this.snoozeStrandedTimers.delete(chatId);
      }
      return;
    }
    if (armed !== undefined) return;
    const timer = setTimeout(() => {
      this.snoozeStrandedTimers.delete(chatId);
      const cur = this.chatState.get(chatId);
      if (cur?.snoozedUntil !== SNOOZE_UNTIL_COMPLETE || !this.isStrandedForSnooze(chatId)) return;
      this.opts.logger.warn({ chatId }, 'snooze until done: nothing left to wake the chat');
      this.wakeFromSnooze(chatId, 'nothing is left running and the goal is not met');
    }, this.opts.snoozeStrandedGraceMs ?? SNOOZE_STRANDED_GRACE_MS);
    timer.unref?.();
    this.snoozeStrandedTimers.set(chatId, timer);
  }

  /** The time limit on an "until done" snooze, counted from when the snooze began. */
  private armSnoozeLimit(chatId: string, recheckInMs?: number): void {
    this.clearSnoozeLimit(chatId);
    const state = this.chatState.get(chatId);
    const open = state ? openSnoozeRecord(state.snoozeRecords) : null;
    if (!open) return;
    const limit = this.opts.snoozeUntilDoneLimitMs ?? SNOOZE_UNTIL_DONE_LIMIT_MS;
    const delay = recheckInMs ?? Math.max(0, open.startedAt + limit - this.opts.now());
    const timer = setTimeout(
      () => {
        this.snoozeLimitTimers.delete(chatId);
        const cur = this.chatState.get(chatId);
        if (cur?.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) return;
        if (recheckInMs === undefined && this.opts.now() < open.startedAt + limit) {
          this.armSnoozeLimit(chatId);
          return;
        }
        // Waiting on an outside party is not the agent running out of time: a
        // running watch, wake or delegate (or the judge saying so) holds on.
        if (
          cur.goalProgress?.waitingOnOthers === true ||
          this.watch.count(chatId) > 0 ||
          this.wake.peek(chatId) !== null ||
          this.hasRunningDelegates(chatId)
        ) {
          this.armSnoozeLimit(chatId, SNOOZE_LIMIT_RECHECK_MS);
          return;
        }
        this.opts.logger.warn({ chatId }, 'snooze until done: time limit reached');
        this.wakeFromSnooze(chatId, 'it ran out of time before the goal was met');
      },
      Math.min(delay, MAX_SNOOZE_TIMEOUT_MS),
    );
    timer.unref?.();
    this.snoozeLimitTimers.set(chatId, timer);
  }

  private clearSnoozeLimit(chatId: string): void {
    const t = this.snoozeLimitTimers.get(chatId);
    if (t !== undefined) clearTimeout(t);
    this.snoozeLimitTimers.delete(chatId);
    const s = this.snoozeStrandedTimers.get(chatId);
    if (s !== undefined) clearTimeout(s);
    this.snoozeStrandedTimers.delete(chatId);
  }

  /** Write a goal for a chat snoozed until done that has none, and set it (no turn is sent). */
  private async draftSnoozeGoal(chatId: string): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const draft = this.opts.draftGoal;
    // Optional so host tests never touch the SDK; the real host always sets it.
    if (!draft) return;
    const goal = await draft({
      chatId,
      transcript: renderGoalTranscript(state.lastMessages),
      folder: state.folder,
      ...(state.model ? { chatModel: state.model } : {}),
    });
    if (goal === null) {
      throw new Error('setSnoozed: could not draft a goal from this chat, so it was not snoozed');
    }
    await this.setGoal(chatId, goal);
  }

  /** Chats snoozed until complete as part of one project snooze (same set id). */
  private waitingSetMembers(setId: string): string[] {
    return this.chatState
      .list()
      .filter((c) => {
        if (c.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) return false;
        const open = openSnoozeRecord(c.snoozeRecords);
        return open?.waitForSet === true && open.setId === setId;
      })
      .map((c) => c.chatId);
  }

  private persistSnoozeRecords(chatId: string): void {
    const state = this.chatState.get(chatId);
    if (!state) return;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      snoozeRecords: state.snoozeRecords,
      updatedAt: m.updatedAt,
    }));
  }

  private replaceLastSnoozeRecord(chatId: string, next: SnoozeRecord): void {
    const state = this.chatState.get(chatId);
    if (!state || state.snoozeRecords.length === 0) return;
    state.snoozeRecords = [...state.snoozeRecords.slice(0, -1), next];
    this.persistSnoozeRecords(chatId);
  }

  /** Close the open snooze record: fix the outcome from where the chat is now. */
  private finishSnoozeRecord(chatId: string, endedAt: number, cleared: boolean): void {
    const state = this.chatState.get(chatId);
    const open = state ? openSnoozeRecord(state.snoozeRecords) : null;
    if (!state || !open) return;
    this.snoozeLastActivity.delete(chatId);
    this.snoozeWaitingAtStart.delete(chatId);
    this.replaceLastSnoozeRecord(chatId, {
      ...open,
      endedAt,
      backCleared: cleared,
      outcome: deriveSnoozeOutcome({
        activity: this.aggregateActivity(chatId),
        askingQuestion: this.isAskingQuestion(state),
        finishedAt: open.finishedAt,
        erroredAt: open.erroredAt,
        error: open.error,
        waitingSince: open.waitingSince,
        now: endedAt,
      }),
    });
  }

  /** Settled turn after a user message: drop the question unless the agent re-declared it. */
  private clearAnsweredQuestion(chatId: string): void {
    const pending = this.questionPendingAtUserTurn.get(chatId);
    if (pending === undefined) return;
    this.questionPendingAtUserTurn.delete(chatId);
    const state = this.chatState.get(chatId);
    if (!state || state.declaredStatus !== pending) return;
    state.declaredStatus = null;
    state.statusSummary = null;
    state.statusKind = null;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      declaredStatus: null,
      updatedAt: this.opts.now(),
    }));
    // The question that woke a snoozed chat is now dealt with.
    this.resumeSnoozeAfterAnswer(chatId);
  }

  private isAskingQuestion(s: ChatState): boolean {
    return s.declaredStatus !== null && s.statusKind === 'question';
  }

  /**
   * While a chat is snoozed, note what happens to it — a turn finishing, an
   * error, waiting on a person — so the Back state can say so. Called on every
   * state emit; only touches the record when something changed.
   */
  private trackSnoozeOutcome(chatId: string): void {
    const state = this.chatState.get(chatId);
    const open = state ? openSnoozeRecord(state.snoozeRecords) : null;
    if (!state || !open) {
      this.snoozeLastActivity.delete(chatId);
      return;
    }
    const now = this.opts.now();
    const prev = this.snoozeLastActivity.get(chatId);
    const activity = this.aggregateActivity(chatId);
    this.snoozeLastActivity.set(chatId, activity);
    const next: SnoozeRecord = { ...open };
    if (prev === 'running' && activity === 'idle') next.finishedAt = now;
    if (activity === 'errored' && prev !== 'errored') next.erroredAt = now;
    if (activity === 'errored' && state.lastError) {
      next.error = { code: state.lastError.code, message: state.lastError.message };
    }
    const waiting = activity === 'awaiting-permission' || this.isAskingQuestion(state);
    if (waiting && next.waitingSince === undefined) next.waitingSince = now;
    if (!waiting && next.waitingSince !== undefined) delete next.waitingSince;
    if (
      next.finishedAt !== open.finishedAt ||
      next.erroredAt !== open.erroredAt ||
      next.error?.message !== open.error?.message ||
      next.waitingSince !== open.waitingSince
    ) {
      this.replaceLastSnoozeRecord(chatId, next);
    }
  }

  /**
   * The first interaction with any chat of a set that came back clears the
   * Back state of the whole set (spec/04 § Snooze → Back). Emits each chat.
   */
  clearSnoozeBack(chatId: string): void {
    const ids = backSetToClear(
      this.chatState.list().map((c) => ({ chatId: c.chatId, snoozeRecords: c.snoozeRecords })),
      chatId,
    );
    for (const id of ids) {
      const state = this.chatState.get(id);
      const last = state?.snoozeRecords[state.snoozeRecords.length - 1];
      if (!state || !last) continue;
      this.replaceLastSnoozeRecord(id, { ...last, backCleared: true });
      this.emitState(id);
    }
  }

  /**
   * (Re-)arm the in-process timer that ends a snooze. Fires once at
   * `snoozedUntil`, clearing the field + re-emitting `chat.state` so an open
   * surface pops the chat back into the active list with no reload. `null`
   * disarms. setTimeout's ~24.8-day ceiling is handled by re-arming in chunks,
   * so "next week" (and anything longer a custom snooze can name) is safe.
   */
  private armSnoozeTimer(chatId: string, snoozedUntil: number | null): void {
    const existing = this.snoozeTimers.get(chatId);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.snoozeTimers.delete(chatId);
    }
    if (snoozedUntil === null) {
      this.clearSnoozeLimit(chatId);
      return;
    }
    if (snoozedUntil === SNOOZE_UNTIL_COMPLETE) {
      // Not a wall-clock wake: the goal ends it, or the limit below.
      this.armSnoozeLimit(chatId);
      return;
    }
    this.clearSnoozeLimit(chatId);
    this.ensureSnoozeSweep();
    const delay = Math.max(0, snoozedUntil - this.opts.now());
    const timer = setTimeout(
      () => {
        this.snoozeTimers.delete(chatId);
        if (this.opts.now() < snoozedUntil) {
          // Chunked long delay — keep waiting.
          this.armSnoozeTimer(chatId, snoozedUntil);
          return;
        }
        this.wakeFromSnooze(chatId);
      },
      Math.min(delay, MAX_SNOOZE_TIMEOUT_MS),
    );
    // Never hold the process open just to end a snooze.
    timer.unref?.();
    this.snoozeTimers.set(chatId, timer);
  }

  /**
   * A queued message is handed over when the agent's current tool call returns.
   * If that call is waiting for something that never happens, nothing returns
   * and the message waits for ever. Once both the message and a tool call have
   * been waiting past the stall window, stop the turn so the queue drains. A
   * turn paused on an approval is the user's own pause and is left alone.
   */
  private ensureQueuedStallSweep(): void {
    if (this.queuedStallSweep !== null) return;
    this.queuedStallSweep = setInterval(() => {
      const now = this.opts.now();
      const stallMs = this.opts.queuedStallMs ?? QUEUED_STALL_MS;
      let waiting = false;
      for (const [chatId, queue] of this.turnQueues) {
        if (queue.length === 0) continue;
        waiting = true;
        const oldestTool = Math.min(...(this.toolsInFlight.get(chatId)?.values() ?? [Infinity]));
        if (now - oldestTool < stallMs || now - queue[0]!.queuedAt < stallMs) continue;
        const paused = [...this.pendingPermissionEvents.values()].some(
          (ev) => ev.chatId === chatId,
        );
        if (paused) continue;
        this.opts.logger.warn(
          { chatId, localId: queue[0]!.localId },
          'queued message stalled behind a tool call that has not returned: interrupting the turn',
        );
        this.toolsInFlight.delete(chatId);
        void this.promoteInput(chatId, queue[0]!.localId).catch((err) =>
          this.opts.logger.error({ chatId, err }, 'stalled-queue interrupt failed'),
        );
      }
      if (!waiting && this.queuedStallSweep !== null) {
        clearInterval(this.queuedStallSweep);
        this.queuedStallSweep = null;
      }
    }, this.opts.queuedStallSweepMs ?? QUEUED_STALL_SWEEP_MS);
    this.queuedStallSweep.unref?.();
  }

  /**
   * A subagent normally reports to its parent from the end of its own turn
   * (`maybeSettleDelegate`). If its session dies without that hook running, the
   * parent would wait for ever. A subagent with no turn running or queued, not
   * waiting on approval or credit, still unsettled on two sweeps in a row, is
   * failed to its parent.
   */
  /**
   * Restate each live subagent whose last-activity time has moved, so a
   * surface can tell a working child from a stuck one without any chat event
   * of its own (subagent events never reach the wire).
   */
  private ensureDelegateActivityRefresh(): void {
    if (this.delegateActivityRefresh !== null) return;
    this.delegateActivityRefresh = setInterval(() => {
      for (const state of this.chatState.list()) {
        const sub = state.subagent;
        if (!sub || sub.outcome !== undefined || sub.userPaused) continue;
        // Parked on a usage limit: the update would have to restate the park.
        if (this.pausedDelegates.has(state.chatId)) continue;
        const seen = this.delegateLastActivity.get(state.chatId);
        if (seen === undefined || seen === this.delegateActivitySent.get(state.chatId)) continue;
        const status: DelegateStatus =
          state.activity === 'awaiting-permission' ? 'awaiting-permission' : 'running';
        this.emitDelegateUpdate(sub.parentChatId, state.chatId, sub.label, status);
      }
    }, this.opts.delegateActivityRefreshMs ?? DELEGATE_ACTIVITY_REFRESH_MS);
    this.delegateActivityRefresh.unref?.();
  }

  private ensureDelegateOrphanSweep(): void {
    this.ensureDelegateActivityRefresh();
    if (this.delegateOrphanSweep !== null) return;
    this.delegateOrphanSweep = setInterval(() => {
      const seen = new Set<string>();
      for (const state of this.chatState.list()) {
        const chatId = state.chatId;
        if (!state.subagent || state.subagent.outcome !== undefined) continue;
        if (this.runs.has(chatId) || this.hasQueuedTurns(chatId)) continue;
        if (state.activity === 'awaiting-permission') continue;
        if (this.delegateHasPendingWork(chatId)) continue;
        if (this.limitBlocks.has(chatId) || this.rateLimitPendingTurns.has(chatId)) continue;
        if (this.sdkRetryTimers.has(chatId) || state.turnRetrying) continue;
        if (this.delegateOrphanSeen.has(chatId)) {
          this.opts.logger.warn(
            { chatId },
            'subagent session ended without reporting: failing it to its parent',
          );
          this.finishDelegate(chatId, 'failed', 'the session ended without returning a result');
        } else {
          seen.add(chatId);
        }
      }
      this.delegateOrphanSeen.clear();
      for (const id of seen) this.delegateOrphanSeen.add(id);
    }, this.opts.delegateOrphanSweepMs ?? DELEGATE_ORPHAN_SWEEP_MS);
    this.delegateOrphanSweep.unref?.();
  }

  private ensureSnoozeSweep(): void {
    if (this.snoozeSweep !== null) return;
    this.snoozeSweep = setInterval(() => {
      let live = false;
      for (const chatId of [...this.snoozeTimers.keys()]) {
        const state = this.chatState.get(chatId);
        if (!state || state.snoozedUntil === null) continue;
        if (state.snoozedUntil <= this.opts.now()) {
          const t = this.snoozeTimers.get(chatId);
          if (t !== undefined) clearTimeout(t);
          this.snoozeTimers.delete(chatId);
          this.lapseSnooze(chatId);
        } else {
          live = true;
        }
      }
      if (!live && this.snoozeSweep !== null) {
        clearInterval(this.snoozeSweep);
        this.snoozeSweep = null;
      }
    }, SNOOZE_SWEEP_MS);
    this.snoozeSweep.unref?.();
  }

  /**
   * A timed snooze reached its time. A chat whose goal is still being pursued
   * does not come back on the clock: the snooze carries on as "until done" and
   * ends the normal way (`wakeIfSnoozeComplete`) when the goal is met, is
   * impossible, or needs the user. A goal waiting on the user ends it now.
   */
  private lapseSnooze(chatId: string): void {
    const state = this.chatState.get(chatId);
    if (!state || state.snoozedUntil === null) return;
    const holdsForGoal =
      state.snoozedUntil !== SNOOZE_UNTIL_COMPLETE &&
      (state.goal ?? null) !== null &&
      state.goalProgress?.waitingOnUser !== true &&
      !this.isAskingQuestion(state);
    if (!holdsForGoal) {
      this.wakeFromSnooze(chatId);
      return;
    }
    const open = openSnoozeRecord(state.snoozeRecords);
    if (open) this.replaceLastSnoozeRecord(chatId, { ...open, until: SNOOZE_UNTIL_COMPLETE });
    state.snoozedUntil = SNOOZE_UNTIL_COMPLETE;
    this.bumpForSectionMove(state);
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      snoozedUntil: SNOOZE_UNTIL_COMPLETE,
      snoozeRecords: state.snoozeRecords,
      updatedAt: m.updatedAt,
    }));
    this.armSnoozeTimer(chatId, SNOOZE_UNTIL_COMPLETE);
    this.armSnoozeLimit(chatId);
    this.opts.logger.info({ chatId }, 'snooze time reached with a goal armed: held until done');
    this.emitState(chatId);
  }

  /** End a snooze: clear the field in memory + on disk and re-emit chat.state. */
  private wakeFromSnooze(chatId: string, notifyWhy?: string): void {
    const state = this.chatState.get(chatId);
    if (!state || state.snoozedUntil === null) return;
    this.clearSnoozeLimit(chatId);
    const endedAt = Math.min(this.opts.now(), state.snoozedUntil);
    state.snoozedUntil = null;
    this.finishSnoozeRecord(chatId, endedAt, false);
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      snoozedUntil: null,
      snoozeRecords: state.snoozeRecords,
      updatedAt: m.updatedAt,
    }));
    this.opts.logger.info({ chatId }, 'snooze elapsed: chat returned to the active list');
    this.emitState(chatId);
    // Coming back from a goal-held snooze for a reason the user has not already
    // been told (spec/04 § Snooze — until done). Sent after the state frame so
    // the server no longer sees the chat as snoozed.
    if (notifyWhy !== undefined) {
      this.emit({
        type: 'notify',
        chatId,
        message: `${state.name ?? 'A snoozed chat'} is back: ${notifyWhy}`,
      });
    }
  }

  /**
   * Soft-delete / restore a chat (spec/04 § Lifecycle). `deleted: true` flips
   * status to `deleted` (it leaves the active list into the surface's _Deleted_
   * section); `deleted: false` restores it to `active`. Recoverable — the
   * on-disk transcript is untouched. Persists + emits chat.state.
   */
  async setDeleted(chatId: string, deleted: boolean): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const desired = deleted ? 'deleted' : 'active';
    if (state.status === desired) {
      this.emitState(chatId);
      return;
    }
    const now = this.opts.now();
    state.status = desired;
    // A soft-delete leaves the active list; a restore returns it fresh to
    // active. Either way it is not archived, so clear archivedAt.
    state.archivedAt = null;
    state.lastUpdated = now;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      status: desired,
      archivedAt: null,
      updatedAt: now,
    }));
    // Deleted means stopped, as archived does: status first, then end whatever
    // the chat has in motion so nothing it set going can fire into it later.
    if (deleted) await this.stopAllWork(chatId);
    if (deleted) this.closeBrowserWork(chatId);
    this.emitState(chatId);
  }

  /**
   * One stored blob's bytes, for serving a tool result or image body that
   * replay deliberately did not send (spec/04 § History — blobs).
   *
   * Scoped to a chat this host actually has: the blob store is shared across
   * every chat on the host, so without this check any host could be asked
   * to hand back any sha anyone happened to learn. `null` means this host
   * holds no such blob, which is a 404 and not an error.
   */
  readChatBlob(chatId: string, sha: string): { bytes: Buffer; mime: string } | null {
    if (!this.chatState.get(chatId)) throw new ChatNotFoundError(chatId);
    return this.chatLog.readBlobBytes(sha);
  }

  /**
   * Read a slice of a chat's persisted history. Used by `patch_history`.
   * Returns events with seq >= fromSeq (or fromSeq=0 for the start), capped
   * at limit. nextFromSeq is set when more events exist beyond the slice.
   */
  readHistory(req: {
    chatId: string;
    fromSeq?: number;
    limit?: number;
    /** Read THIS branch's own track (spec/04 § Branching). Default: the active branch. */
    branchId?: string;
  }): {
    events: WireEvent[];
    nextFromSeq?: number;
  } {
    if (!this.chatState.get(req.chatId)) throw new ChatNotFoundError(req.chatId);
    // Clamp to the hard cap — a limit:5000 request yields at most 200 events,
    // never an error (spec/06 patch_history; C2-6).
    const limit = Math.min(req.limit ?? 50, HISTORY_PAGE_HARD_CAP);
    const fromSeq = req.fromSeq ?? 0;
    const meta = this.opts.metaStore.read(req.chatId);
    if (!meta) throw new ChatNotFoundError(req.chatId);
    const targetBranchId = req.branchId ?? meta.activeBranchId ?? this.branchIdFor(req.chatId);
    const all = readTrack(
      this.chatLog,
      req.chatId,
      meta,
      targetBranchId,
      fromSeq > 0 ? fromSeq - 1 : -1,
    ).map((e) => e.event as WireEvent);
    const events = all.slice(0, limit);
    if (all.length > limit) {
      const last = events[events.length - 1] as { seq?: number } | undefined;
      const nextFromSeq = last && typeof last.seq === 'number' ? last.seq + 1 : fromSeq + limit;
      return { events, nextFromSeq };
    }
    return { events };
  }

  /**
   * List chats with optional archive filter, matching server's REST shape.
   * Default omits archived AND soft-deleted. `archived='only'` returns only
   * archived; `archived='include'` returns active + archived (never deleted);
   * `deleted='only'` returns only soft-deleted (spec/04 § Lifecycle). Sorted:
   * pinned first (most-recent pinnedAt), then most-recent lastUpdated.
   */
  listWithFilter(
    opts: {
      archived?: 'only' | 'include';
      deleted?: 'only';
      snoozed?: 'only' | 'include';
    } = {},
  ): ChatState[] {
    const all = this.listAll();
    const now = this.opts.now();
    // spec/04 § Snooze: snoozed ⇔ `snoozedUntil > now`, derived every call so a
    // lapsed snooze needs no event to reappear.
    const isSnoozed = (c: ChatState): boolean =>
      c.snoozedUntil !== null && c.snoozedUntil > now && c.status === 'active';
    const filtered = all.filter((c) => {
      // spec/02 § Native subagent dispatch — a `patch_delegate` subagent is
      // never in ANY listing, whatever filter was asked for (not even
      // `deleted:'only'` or `archived:'include'`): the only way into one is
      // the parent's own tool row.
      if (c.subagent) return false;
      // Soft-deleted chats live only in their own view — never in the active or
      // archived lists.
      if (opts.deleted === 'only') return c.status === 'deleted';
      if (c.status === 'deleted') return false;
      if (opts.snoozed === 'only') return isSnoozed(c);
      if (opts.archived === 'only') return c.status === 'archived';
      if (opts.snoozed !== 'include' && isSnoozed(c)) return false;
      if (opts.archived === 'include') return true;
      return c.status !== 'archived';
    });
    return filtered.sort((a, b) => {
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      if (a.pinned && b.pinned) {
        return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
      }
      return b.lastUpdated - a.lastUpdated;
    });
  }

  async sendInput(req: SendInputOptions): Promise<void> {
    const state = this.chatState.get(req.chatId);
    if (!state) throw new ChatNotFoundError(req.chatId);
    if (this.movingOut.has(req.chatId)) {
      throw new Error('This chat is moving to another host; send it again once it has arrived.');
    }
    this.rearmDelegate(req.chatId);
    // Read by the run of this turn, by its localId: it carries the turn
    // through the queue without a field of its own on every hop.
    if (req.deliverDrawn !== undefined && req.localId !== undefined) {
      this.drawnDeliveries.set(`${req.chatId}\u0000${req.localId}`, req.deliverDrawn);
    }

    // `/goal` is Patch's, not Claude Code's: a person's turn that still leads
    // with it (a surface that did not strip it) sets the goal here and sends
    // only the text after it, so Claude Code never sees the command.
    if (
      req.origin !== 'machine' &&
      req.jobTrigger !== true &&
      req.hookTrigger === undefined &&
      req.goalTrigger === undefined
    ) {
      const lead = parseLeadingGoal(req.message);
      if (lead !== null) {
        await this.setGoal(req.chatId, lead.goal);
        if (lead.message === '') return;
        req.message = lead.message;
      }
    }

    // spec/20-hooks.md § On the agent's response — an `advise` outcome rides
    // with the chat's NEXT turn, whichever origin it turns out to have. The
    // note is prepended to the actual message text (visible in the transcript
    // AND in what the agent reads — no invisible injection), so this is the
    // one place every turn funnels through regardless of where it came from.
    // Consumed once: cleared the instant it's attached, win or lose the race
    // with whatever else is about to run.
    if (state.pendingHookAdvice.length > 0) {
      const notes = state.pendingHookAdvice;
      state.pendingHookAdvice = [];
      req.message = `${buildHookAdviceBlock(notes)}${req.message}`;
    }

    // Any send un-archives: archived means stopped
    // (spec/04 § Lifecycle), and a message landing in the chat — the user's,
    // a job's, another agent's `patch_send_to` — is exactly what starts it
    // again. It comes back to where it was: `hidden` survives archiving, so a
    // hidden job's chat returns to Hidden — unless the message is a person's
    // or another agent's, which bring it into the list (spec/04 § Hidden).
    // `setArchived`/`setHidden` emit the state themselves, so this doesn't
    // need its own emit.
    if (state.status === 'archived') {
      await this.setArchived(req.chatId, false);
    }
    // The agent is told too, once: its own context never contains the log line.
    const archiveStopped = this.opts.metaStore.read(req.chatId)?.archiveStopped;
    if (archiveStopped && archiveStopped.length > 0) {
      this.opts.metaStore.update(req.chatId, (m) => ({ ...m, archiveStopped: undefined }));
      req.message = `[Patch: this chat was archived, which stopped: ${archiveStopped.join(', ')}. No results will arrive from these; restart them if still needed.]\n\n${req.message}`;
    }
    if (req.fromUser === true) this.rehideOnExpiry.delete(req.chatId);
    if ((req.fromAgent === true || req.fromUser === true) && state.hidden) {
      await this.setHidden(req.chatId, false);
    }
    // A person writing to a chat that came back is the first interaction with
    // its set; an agent's patch_send_to into a snoozed chat ends the snooze —
    // unless the chat has a goal: it stays away until the goal is done.
    if (req.fromUser === true) this.clearSnoozeBack(req.chatId);
    if (req.fromAgent === true && state.snoozedUntil !== null && (state.goal ?? null) === null) {
      await this.setSnoozed(req.chatId, null, { byAgent: true });
    }

    // spec/04 § Branching — `chat.input` can address a specific branch. Only
    // a branch OTHER than the active one is routed to the independent
    // per-branch pump (`sendToBranch`): naming the active branch (or naming
    // none, the default) is indistinguishable from today's behaviour and
    // keeps running through the single pump below, unchanged.
    if (req.branchId !== undefined) {
      const meta = this.opts.metaStore.read(req.chatId);
      const activeBranchId = meta?.activeBranchId ?? this.branchIdFor(req.chatId);
      if (req.branchId !== activeBranchId) {
        if (!meta?.branches?.some((b) => b.branchId === req.branchId)) {
          throw new Error(`sendInput: chat ${req.chatId} has no branch ${req.branchId}`);
        }
        await this.sendToBranch({
          chatId: req.chatId,
          branchId: req.branchId,
          message: req.message,
          localId: req.localId,
        });
        return;
      }
    }

    let seen = this.seenLocalIds.get(req.chatId);
    if (!seen) {
      // Every localId the chat has ever accepted a turn under, from its history
      // log — so a surface redelivering one after a host restart is still
      // recognised as a redelivery.
      seen = new Set(this.chatLog.localIds(req.chatId));
      this.seenLocalIds.set(req.chatId, seen);
    }
    if (seen.has(req.localId) && !req.redeliver) {
      // spec/12 § Guaranteed input delivery — a duplicate is a REDELIVERY (the
      // surface's pending-timeout retry, or a reconnect flush). Re-emit the ack
      // so the surface's retry is answered and its pending state retires, but do
      // NOT run the turn again (idempotency: the first delivery already ran/queued
      // it). This is what makes the surface's blind retry safe.
      this.emit({ type: 'chat.input_ack', chatId: req.chatId, localId: req.localId });
      this.noteInputAccepted(req.chatId, req.localId);
      this.opts.logger.info(
        { chatId: req.chatId, localId: req.localId },
        'duplicate localId, re-acked without re-running',
      );
      return;
    }
    seen.add(req.localId);
    // spec/14 § Sidebar ordering — the user's own last activity on this chat
    // is what sidebar ordering sorts by, never `lastUpdated` (an agent reply,
    // a status change, a job tick or a finished turn never moves a row).
    // `fromUser` is already the "a person sent this" signal spec/04 § Hidden
    // uses, so it doubles as this one. Stamped at ACCEPT time, not when the
    // turn starts running, so a message that queues behind another still
    // moves the chat's row the moment it's sent, not once it's dequeued.
    if (req.fromUser === true) {
      // A person's new message is a new try: it gets the whole retry ladder, not
      // what is left of the previous message's.
      this.sdkRetryCount.delete(req.chatId);
      state.lastUserActivity = this.opts.now();
      this.opts.metaStore.update(req.chatId, (m) => ({
        ...m,
        lastUserActivity: state.lastUserActivity,
      }));
    }
    // patch/todo.md — "allow the user to turn them on and off": mirror the
    // surface's live per-chat OFF set onto chat state so it applies to THIS turn
    // and any that queue behind it. Sent with every input, so a turn with no
    // `disabledTools` clears the set (tools switched back on take effect at once).
    state.disabledTools = req.disabledTools;
    // spec/12 § Guaranteed input delivery — positive receipt the moment the
    // host accepts the input (before any output streams). Covers BOTH paths
    // below (run-now and queued-behind-a-running-turn), since it precedes the
    // `pumping` branch. The server relays it to the originating surface, which
    // retires the message's `pending` state — never a silent forever-spinner.
    this.emit({ type: 'chat.input_ack', chatId: req.chatId, localId: req.localId });
    this.noteInputAccepted(req.chatId, req.localId);

    // patch/todo.md — "the status update for a chat is out of date as soon as
    // you send a new message, it should clear that" (spec/04 § Current status).
    // The summary describes the turn that just SETTLED; the moment the user adds
    // another message it is stale, so clear it at accept time (this also covers
    // a message that queues behind a running turn) and tell surfaces at once.
    // It stays null until this turn's own generation lands — a generation that
    // fails leaves it null rather than resurrecting the previous turn's line.
    // A DECLARED status (spec/04 § Current status) is cleared here too, and
    // ONLY here: the user putting a turn in is the one event that is evidence
    // they saw it. A machine turn — a self-wake, a job tick, another agent's
    // `patch_send_to` — is the chat carrying on by itself, and letting that
    // clear the mark is how "I need you to plug the drive in" would disappear
    // overnight without anybody reading it.
    if (
      req.origin !== 'machine' &&
      state.declaredStatus !== null &&
      state.declaredStatus.kind === 'question'
    ) {
      this.questionPendingAtUserTurn.set(req.chatId, state.declaredStatus);
    } else if (req.origin !== 'machine' && state.declaredStatus !== null) {
      state.declaredStatus = null;
      this.opts.metaStore.update(req.chatId, (m) => ({
        ...m,
        declaredStatus: null,
        updatedAt: this.opts.now(),
      }));
    }
    // spec/09 § What the message says — the previous turn's closing text goes
    // stale the instant a new message is accepted, exactly as the generated
    // summary below does. Cleared at ACCEPT time and not only when the next turn
    // goes `running`, because a queued message can sit behind a whole turn
    // before `runQuery` reaches it.
    //
    // NOT gated on `declaredStatus`: a status the agent declared outranks a
    // model's generated summary, which is what that guard protects, but it says
    // nothing about what the last turn happened to close with.
    //
    // And it does NOT emit a frame of its own. No surface renders this field —
    // it exists for the server's chat-completion doorbell, which reads the
    // running → idle edge — and an extra `idle` frame here is an idle → idle
    // that is not a settle, which every reader watching that edge then has to
    // step over. The frame that starts the turn carries the cleared value a
    // moment later, which is soon enough for something nothing is looking at.
    state.turnSummary = null;
    if (
      (state.statusSummary !== null || state.statusKind !== null) &&
      state.declaredStatus === null
    ) {
      state.statusSummary = null;
      state.statusKind = null;
      this.emitState(req.chatId);
    }

    // The prompt is built AROUND the typed text: `head` is everything folded in
    // front of it (voice prefix, broadcast reminder, todo-edit reminder) and the
    // attachment block goes after it. Kept apart rather than only concatenated
    // so a queued turn's typed text can be edited in place without losing any
    // of it (spec/04 ## Message queueing § Edit). `head` is null only when a
    // rewrite did not keep the typed text as its suffix — then there is no
    // typed text to swap and the turn cannot be edited.
    const body = `${req.voicePrefix ?? ''}${req.message}`;
    let head: string | null = req.voicePrefix ?? '';
    let rewrittenWhole = '';
    if (this.opts.preprocessInput) {
      const rewritten = this.opts.preprocessInput(req);
      if (rewritten !== undefined) {
        if (rewritten.endsWith(body)) {
          head = rewritten.slice(0, rewritten.length - req.message.length);
        } else {
          head = null;
          rewrittenWhole = rewritten;
        }
      }
    }

    // spec/02 § Task list — the user edited this chat's task list from a
    // surface. The agent's TodoWrite state is inside its session and can't be
    // written from out here, so tell it on this turn and clear the flag: one
    // reminder per edit, not on every subsequent turn.
    if (state.todosEditedBySurface) {
      state.todosEditedBySurface = false;
      const reminder = buildTodoEditNote(state.todos);
      if (head !== null) head = reminder + head;
      else rewrittenWhole = reminder + rewrittenWhole;
    }

    // spec/04 § Hidden — the user hid or showed this chat since the agent's
    // last turn; one reminder per change.
    if (state.hiddenNotice !== null) {
      const reminder = buildHiddenNote(state.hiddenNotice);
      state.hiddenNotice = null;
      if (head !== null) head = reminder + head;
      else rewrittenWhole = reminder + rewrittenWhole;
    }

    // spec/04 § Goals — the goal was set, replaced or cleared since the agent's
    // last turn; one reminder per change.
    const reminderWasNotice = state.goalNotice !== null;
    if (state.goalNotice !== null) {
      const reminder = buildGoalNote(state.goalNotice.goal);
      state.goalNotice = null;
      if (head !== null) head = reminder + head;
      else rewrittenWhole = reminder + rewrittenWhole;
    }

    // spec/04 § Goals — reminders: the active goal restated on its own cadence.
    // A turn that already carries the goal-set notice does not count.
    if (state.goal !== null && state.goalReminderEvery !== null && reminderWasNotice === false) {
      state.goalReminderTurnsSince += 1;
      const nowMs = this.opts.now();
      const due =
        state.goalReminderEvery.unit === 'turns'
          ? state.goalReminderTurnsSince >= state.goalReminderEvery.n
          : nowMs - state.goalReminderLastAt >= state.goalReminderEvery.n * 60_000;
      if (due) {
        state.goalReminderTurnsSince = 0;
        state.goalReminderLastAt = nowMs;
        this.opts.metaStore.update(state.chatId, (m) => ({ ...m, goalReminderLastAt: nowMs }));
        const reminder = buildGoalReminder(state.goal);
        if (head !== null) head = reminder + head;
        else rewrittenWhole = reminder + rewrittenWhole;
      }
    }

    // spec/04 § Reminders — a chat reminder with a cadence is re-injected
    // every N agent turns or N minutes, so a standing principle does not
    // scroll out of the agent's attention.
    if (state.reminder !== null && state.reminderEvery !== null) {
      state.reminderTurnsSince += 1;
      const nowMs = this.opts.now();
      const due =
        state.reminderEvery.unit === 'turns'
          ? state.reminderTurnsSince >= state.reminderEvery.n
          : nowMs - state.reminderLastAt >= state.reminderEvery.n * 60_000;
      if (due) {
        state.reminderTurnsSince = 0;
        state.reminderLastAt = nowMs;
        const reminder = buildPeriodicReminder(state.reminder);
        if (head !== null) head = reminder + head;
        else rewrittenWhole = reminder + rewrittenWhole;
      }
    }

    // spec/04 § Send back — a side branch's conclusion owed to this turn
    // (this turn targets the active branch here; a non-active `branchId`
    // already returned via `sendToBranch`, above, which folds the same way).
    const sendBackReminder = this.consumeBranchSendBacks(
      req.chatId,
      this.opts.metaStore.read(req.chatId)?.activeBranchId ?? this.branchIdFor(req.chatId),
    );
    if (sendBackReminder !== '') {
      if (head !== null) head = sendBackReminder + head;
      else rewrittenWhole = sendBackReminder + rewrittenWhole;
    }

    // spec/14 § Document editor — any `.md` file a surface saved since the
    // agent last saw it, as a diff.
    // spec/07 § Keeping voice and text as one conversation — what the fast
    // voice said on this chat that the agent never saw.
    const voiceReminder = this.consumeVoiceExchanges(req.chatId);
    if (voiceReminder !== '') {
      if (head !== null) head = voiceReminder + head;
      else rewrittenWhole = voiceReminder + rewrittenWhole;
    }

    const documentDiffReminder = this.consumeDocumentDiffs(req.chatId);
    if (documentDiffReminder !== '') {
      if (head !== null) head = documentDiffReminder + head;
      else rewrittenWhole = documentDiffReminder + rewrittenWhole;
    }

    // spec/07 § The fast voice and the chat's agent — a hand-off lands in whatever
    // the chat was doing. Without this the agent treats it as an interjection and
    // carries on with the earlier work, and every spoken request fans out into it.
    if (req.voicePrefix?.startsWith('[voice hand-off')) {
      if (head !== null) head = VOICE_HANDOFF_REMINDER + head;
      else rewrittenWhole = VOICE_HANDOFF_REMINDER + rewrittenWhole;
    }

    // spec/14 § Document editor — comments both ways: a user comment or
    // reply left on a document since the agent last saw it.
    const docCommentsReminder = this.consumeDocComments(req.chatId);
    if (docCommentsReminder !== '') {
      if (head !== null) head = docCommentsReminder + head;
      else rewrittenWhole = docCommentsReminder + rewrittenWhole;
    }

    // spec/14 & spec/15 § Composer — fold attachment paths into the turn so the
    // agent reads the files. Each ref was stored under the chat's dir by
    // `storeAttachment`; resolve it to its absolute on-disk path (NO FALLBACK: a
    // ref with no file on disk throws, failing the turn rather than silently
    // dropping the attachment). The block is plain data appended to the prompt —
    // Claude's Read tool handles images and text by path.
    let block: string | undefined;
    if (req.attachments && req.attachments.length > 0) {
      const lines = req.attachments.map((att) => {
        const path = this.resolveAttachmentPath(req.chatId, att);
        return attachmentLine(att.kind, path, att.name);
      });
      block = `${ATTACHMENT_BLOCK_HEADER}\n${lines.join('\n')}`;
    }
    const withBlock = (m: string): string =>
      block === undefined ? m : m.length > 0 ? `${m}\n\n${block}` : block;
    const promptHead = head;
    const compose =
      promptHead === null
        ? undefined
        : (typed: string): string => withBlock(prefixKeepingCommandFirst(promptHead, typed));
    const message = compose ? compose(req.message) : withBlock(rewrittenWhole);

    // spec/02 § Questions are not approvals — a message sent while the agent's
    // own question is still on screen IS the answer, so cancel the question
    // rather than parking behind it. Without this the typed message is accepted
    // and queued and then goes nowhere: the running turn is blocked inside
    // `canUseTool` on the question's gate, which nothing but a hand-pressed
    // Cancel (or the expiry window running out) resolves.
    //
    // Done HERE, above the queueing decision, for two reasons. Every surface
    // gets it — nothing about "I typed instead of answering" is web-specific,
    // and a mobile/CLI/voice send must behave the same. And the running turn is
    // already unblocked by the time this turn queues behind it, so the drain
    // that follows is the ordinary one.
    //
    // Only a PERSON's message is an answer. A host-started turn (self-wake,
    // `patch_send_to`, todo advance), a job fire, a hook or goal resubmit says
    // nothing about the question: letting it through denied the question the
    // user was in the middle of answering, so their submitted answers hit a
    // gone gate and the agent was told "the user replied with a message".
    // Those turns queue behind the question like any other pending approval.
    let questionsCancelled = 0;
    const isAnswerByMessage =
      req.origin !== 'machine' &&
      req.jobTrigger !== true &&
      req.hookTrigger === undefined &&
      req.goalTrigger === undefined;
    if (isAnswerByMessage) {
      questionsCancelled = this.cancelPendingPermissions(req.chatId, {
        questionsOnly: true,
        denyMessage: QUESTION_SUPERSEDED_MESSAGE,
        reason: 'cancelling pending AskUserQuestion: the user sent a message instead',
      });
    }

    // spec/04 ## Message queueing (parity with Claude Code's type-ahead): if a
    // turn is already running for this chat, QUEUE this one behind it rather
    // than rejecting it. The serial pump runs queued turns in arrival order
    // once the current turn finishes. `pumping` is the single in-flight guard,
    // set synchronously before the pump's first await, so this check can't race.
    // A chat parked for credit has no pump but is not free: a new message waits
    // its turn behind the parked one instead of overwriting it.
    if (this.pumping.has(req.chatId) || this.creditParked(req.chatId)) {
      this.enqueueQueued(
        req.chatId,
        message,
        req.localId,
        req.fork,
        req.origin,
        req.retryOfSeq,
        req.jobTrigger,
        req.hookTrigger,
        req.goalTrigger,
        {
          text: req.message,
          ...(compose ? { compose } : {}),
        },
        req.afterTurn,
      );
      // A turn that was parked on a question was not working, so the message
      // that replaced the question must not wait for the agent to finish its
      // reply to the refusal: interrupt it and let the queue drain now.
      if (questionsCancelled > 0) await this.stopChat(req.chatId);
      // A person typing at a chat paused on a usage limit just queues: the
      // host already knows the account is blocked, so re-sending the owed turn
      // would only hit the limit again. The retry control on the limit card
      // (`chat.resume_now_request`) is how someone who knows better lifts it.
      return;
    }
    // Start-up has not reattached this chat's surviving turn yet: queue behind
    // it (`awaitingRecovery`), and start-up runs it once the turn is back.
    if (this.awaitingRecovery.has(req.chatId)) {
      this.opts.logger.info(
        { chatId: req.chatId, localId: req.localId },
        'restart: a turn arrived before start-up reattached this chat — queued behind it',
      );
      this.enqueueQueued(
        req.chatId,
        message,
        req.localId,
        req.fork,
        req.origin,
        req.retryOfSeq,
        req.jobTrigger,
        req.hookTrigger,
        req.goalTrigger,
        { text: req.message, ...(compose ? { compose } : {}) },
        req.afterTurn,
      );
      return;
    }
    // The host is too short of memory to start more work: queue the turn (the
    // surface shows it as waiting) and let `releaseHeldTurns` run it. A chat
    // already holding turns keeps queueing so they run in the order they came.
    if (this.memoryHeld.has(req.chatId) || this.opts.holdTurns?.() === true) {
      this.memoryHeld.add(req.chatId);
      this.enqueueQueued(
        req.chatId,
        message,
        req.localId,
        req.fork,
        req.origin,
        req.retryOfSeq,
        req.jobTrigger,
        req.hookTrigger,
        req.goalTrigger,
        { text: req.message, ...(compose ? { compose } : {}) },
        req.afterTurn,
      );
      return;
    }
    // Idle: run THIS turn now, then drain anything that queues up while it (and
    // each subsequent queued turn) runs. Awaiting the full drain preserves the
    // "await sendInput ⇒ my turn ran" contract callers/tests rely on.
    await this.runTurnsFrom(
      req.chatId,
      message,
      req.fork,
      req.localId,
      req.origin,
      req.retryOfSeq,
      req.jobTrigger,
      req.hookTrigger,
      req.goalTrigger,
    );
  }

  private noteInputAccepted(chatId: string, localId: string): void {
    this.inputAcceptWaiters.get(`${chatId}\u0000${localId}`)?.();
  }

  /**
   * `sendInput`, for a caller that wants to know the message was taken, not that
   * the turn it started is over. Resolves once the host has accepted the input
   * (acknowledged it, and either started its turn or queued it behind the one
   * running), and rejects if it is refused first (an unknown chat, a chat that is
   * moving). The turn goes on afterwards: how it ends belongs to the chat, which
   * says so itself, and is not the sender's to wait for.
   *
   * This is what an agent's `patch_send_to` uses: waiting for the whole of the
   * target's turn held the sender inside its own turn for as long as the other
   * chat worked, and past its tool timeout for a long one.
   */
  async submitInput(req: SendInputOptions): Promise<void> {
    const key = `${req.chatId}\u0000${req.localId}`;
    let accept!: () => void;
    const accepted = new Promise<void>((resolve) => (accept = resolve));
    this.inputAcceptWaiters.set(key, accept);
    const run = this.sendInput(req);
    // After acceptance a failed run is the chat's own error; it must not also
    // surface as an unhandled rejection here.
    run.catch((err: unknown) => {
      this.opts.logger.warn(
        { chatId: req.chatId, err: err instanceof Error ? err.message : String(err) },
        'submitInput: the turn it started failed',
      );
    });
    try {
      await Promise.race([accepted, run]);
    } finally {
      this.inputAcceptWaiters.delete(key);
    }
  }

  /**
   * Stamp the origin of the DRAIN on the chat before it settles. A drain the
   * user put a turn into is news for the user even if a machine turn ran last.
   */
  private settleTurnOrigin(chatId: string): void {
    if (!this.drainHadUserTurn.delete(chatId)) return;
    const state = this.chatState.get(chatId);
    if (state) state.turnOrigin = 'user';
  }

  /**
   * True when this chat still owes turns to the pump, so whatever just ended
   * must NOT report `idle`: `drainQueue` starts the next one on the very next
   * tick (spec/04 § Activity across a drain). A chat that blinks `idle`
   * mid-queue is read everywhere as having finished — the server's
   * chat-completion notifier (spec/09 § Chat completion) pushes "<chat>
   * finished", the Manager watch loop (spec/06) raises it as needing a look,
   * and every surface flashes a done badge — while it is still working.
   */
  /**
   * Chats whose turn the previous host left running under its runner, mapped to
   * how far that host got through the turn's output. The next turn this chat
   * starts is that same turn, reattached (`durableTurn.ts`), not a new claude.
   */
  private readonly durableAttach = new Map<
    string,
    { consumed: Consumed | null; localId: string | undefined }
  >();

  /**
   * The surviving turn this run carries on, or undefined. The marker belongs to
   * one turn (its localId); any other turn of the chat is a new claude. A
   * marker that outlives its turn is dropped loudly, never handed to a later
   * message, which would reattach to a turn that is no longer on disk.
   */
  takeDurableAttach(chatId: string, localId: string | undefined): Consumed | null | undefined {
    const marker = this.durableAttach.get(chatId);
    if (marker === undefined) return undefined;
    if (marker.localId !== localId) {
      this.opts.logger.error(
        { chatId, markerLocalId: marker.localId, localId },
        'durable turn: a turn other than the one marked for reattach started; the marker was stale and is dropped',
      );
      this.durableAttach.delete(chatId);
      this.durableAccount.delete(chatId);
      return undefined;
    }
    return marker.consumed;
  }

  /** The account a surviving turn was started on, by chat — it outlives the host's own memory. */
  private readonly durableAccount = new Map<string, string>();

  private durableTurnFor(
    chatId: string,
    harness: HarnessId,
    localId: string | undefined,
  ): Pick<SdkRunOptions, 'durableTurn'> {
    const config = this.opts.durableTurns;
    if (!config || !HARNESS_TRAITS[harness].detachedTurnRunner) return {};
    const attach = this.takeDurableAttach(chatId, localId);
    this.durableAttach.delete(chatId);
    // A reattached turn is replayed whatever the previous host had not marked
    // as handled, which can include a message it had already logged. Nothing
    // arrives twice (spec/05 § Loading): what the log holds is not logged again.
    if (attach !== undefined) {
      for (const { record, event } of this.chatLog.interruptedTurnEvents(chatId)) {
        if (record.nativeRef)
          this.chatLog.seedDedupe(chatId, nativeDedupeKey(record.nativeRef, event as WireEvent));
      }
    }
    return {
      durableTurn: {
        config,
        chatId,
        localId,
        ...(this.runningOnAccount.has(chatId)
          ? { accountId: this.runningOnAccount.get(chatId) }
          : {}),
        ...(attach !== undefined ? { attach: { consumed: attach } } : {}),
        log: this.opts.logger,
      },
    };
  }

  private hasQueuedTurns(chatId: string): boolean {
    return (this.turnQueues.get(chatId)?.length ?? 0) > 0;
  }

  /**
   * Own the per-chat serial pump: run `firstMessage`, then drain any turns that
   * queued up while it (and each subsequent turn) ran. The single execution path
   * for both a fresh idle turn (`sendInput`) and a spawn's initial prompt — so
   * input arriving during the spawn turn queues correctly too.
   */
  private async runTurnsFrom(
    chatId: string,
    firstMessage: string,
    fork?: ForkRun,
    localId?: string,
    origin?: TurnOrigin,
    retryOfSeq?: number,
    jobTrigger?: boolean,
    hookTrigger?: HookTriggerInfo,
    goalTrigger?: GoalTriggerInfo,
  ): Promise<void> {
    this.pumping.add(chatId);
    const releaseSleep = this.opts.sleepGuard?.acquire();
    try {
      const committed = await this.runQuery(
        chatId,
        firstMessage,
        fork,
        localId,
        origin,
        retryOfSeq,
        jobTrigger,
        hookTrigger,
        goalTrigger,
      );
      // Only signal turn-commit when the agent actually produced a response.
      // spec/09 ## Broadcast context ## Flush: a failed agent invocation (SDK
      // error, OAuth gap, folder/session preflight) does NOT flush the sidecar.
      if (committed) this.opts.onTurnCommitted?.(chatId);
      await this.drainQueue(chatId);
    } finally {
      releaseSleep?.();
      this.pumping.delete(chatId);
      this.owedResend.delete(chatId);
      this.resumeOwed.delete(chatId);
      // Normally empty. When a turn threw, whatever queued behind it is dropped
      // here — each was announced with `chat.queued`, so say it is gone or the
      // surface shows it as QUEUED forever.
      // A turn parked for credit is not a throw: its queue is owed too, and
      // stays for the resume to drain.
      if (!this.creditParked(chatId) && !this.memoryHeld.has(chatId)) {
        for (const abandoned of this.turnQueues.get(chatId) ?? []) {
          this.emit({
            type: 'chat.dequeued',
            chatId,
            localId: abandoned.localId,
            reason: 'cancelled',
          });
        }
        this.turnQueues.delete(chatId);
        this.queueSeqCounter.delete(chatId);
      }
      // spec/02 § Self-wake — "count the interval from the end of the turn":
      // the chat's pump is genuinely empty now, so this is what arms a loop
      // that was left `waiting` on it (its own just-finished delivery, or an
      // unrelated turn that collided with a tick). No-op for every chat
      // without one.
      const rearmedLoop = this.wake.onTurnEnd(chatId);
      // A settled turn only hands `running` on to the next queued turn (see
      // runQuery), so the pump is what finally settles the chat — and it must do
      // that however it ended. When `runQuery` throws, the queue behind it is
      // abandoned right here and no turn is left to emit the idle: without this
      // the chat would claim to be running forever. Anything the turn itself
      // settled on (idle, errored, awaiting-permission) is left alone.
      if (this.chatState.get(chatId)?.activity === 'running') {
        this.settleTurnOrigin(chatId);
        this.chatState.setActivity(chatId, 'idle');
        this.emitState(chatId);
      } else if (rearmedLoop) {
        // The turn settled on something other than idle (errored,
        // awaiting-permission — its own code already emitted that), so the
        // branch above won't re-emit. The loop's next `fireAt` just moved —
        // say so, or the wake bar sits on a stale time until something else
        // happens to touch this chat's state.
        this.emitState(chatId);
      }
      this.drainHadUserTurn.delete(chatId);
      // The pump is done, so the chat owes nothing. Clears the crash marker even
      // when `runQuery` threw before its own finally could (a preflight failure
      // leaves the queue behind it un-drained).
      this.persistPendingTurns(chatId);
    }
  }

  /** Chats whose queued turns are waiting for memory to free up (see `holdTurns`). */
  private readonly memoryHeld = new Set<string>();

  /** Memory has recovered: start the turns that were held, each chat in its own order. */
  releaseHeldTurns(): void {
    for (const chatId of [...this.memoryHeld]) {
      if (this.pumping.has(chatId)) continue; // its running pump drains the queue itself
      this.memoryHeld.delete(chatId);
      this.runHeldHead(chatId, 'memory');
    }
  }

  /**
   * Start the first turn queued on a chat that nothing is running, after a hold
   * on it has lifted. A chat already running, parked for credit or still held
   * for memory drains its queue itself when that ends.
   */
  private runHeldHead(chatId: string, hold: string): void {
    if (!this.chatState.loaded(chatId)) return;
    if (this.pumping.has(chatId) || this.creditParked(chatId)) return;
    if (hold !== 'memory' && this.memoryHeld.has(chatId)) return;
    const item = this.turnQueues.get(chatId)?.shift();
    if (!item) return;
    this.emit({ type: 'chat.dequeued', chatId, localId: item.localId, reason: 'running' });
    this.runTurnsFrom(
      chatId,
      item.message,
      item.fork,
      item.localId,
      item.origin,
      item.retryOfSeq,
      item.jobTrigger,
      item.hookTrigger,
      item.goalTrigger,
    ).catch((err: unknown) => {
      this.opts.logger.error(
        { chatId, hold, err: err instanceof Error ? err.message : String(err) },
        'a held turn failed',
      );
    });
  }

  /**
   * True while the chat's head turn is parked waiting for credit. Whatever is
   * queued behind it must neither run (each would hit the same limit, and each
   * park overwrites the single parked slot, losing the turn before it) nor be
   * dropped: it stays in `turnQueues`, in order, and drains behind the parked
   * turn when that is re-sent.
   */
  private creditParked(chatId: string): boolean {
    return this.parkedTurns.get(chatId)?.waitingFor === 'credit';
  }

  /** Run queued turns FIFO until the queue empties (spec/04 ## Message queueing). */
  private async drainQueue(chatId: string): Promise<void> {
    for (;;) {
      // A stop that ended the turn we just awaited has to be on the wire before
      // the next turn is announced as running, or the surface pins the stop on
      // the wrong message (see `announceStopped`).
      this.announceStopped(chatId);
      if (this.creditParked(chatId)) return;
      if (this.turnQueues.get(chatId)?.length && this.opts.holdTurns?.() === true) {
        this.memoryHeld.add(chatId);
        return;
      }
      const item = this.turnQueues.get(chatId)?.shift();
      if (!item) return;
      // It was announced via chat.queued → tell surfaces it's now running, so
      // they flip it from a pending chip to a live user turn.
      if (!this.isDrawnDelivery(chatId, item.localId)) {
        this.emit({ type: 'chat.dequeued', chatId, localId: item.localId, reason: 'running' });
      }
      const committed = await this.runQuery(
        chatId,
        item.message,
        item.fork,
        item.localId,
        item.origin,
        item.retryOfSeq,
        item.jobTrigger,
        item.hookTrigger,
        item.goalTrigger,
      );
      if (committed) this.opts.onTurnCommitted?.(chatId);
    }
  }

  /**
   * Hand the chat's waiting messages to the agent at a tool boundary instead of
   * leaving them for after the whole turn (spec/04 § Message delivery).
   *
   * Takes the leading run of plain messages from the queue, in order, and stops
   * at the first turn that needs a run of its own (a fork, a job, a hook or goal
   * resubmit), so nothing is delivered ahead of a turn that was queued before
   * it. Each one is recorded in the transcript at this point and announced as
   * delivered. Returns the text to put in front of the agent, or undefined when
   * nothing was waiting.
   */
  private deliverQueuedAtBoundary(chatId: string): string | undefined {
    const queue = this.turnQueues.get(chatId);
    if (!queue || queue.length === 0) return undefined;
    // Only a provider that declares steer takes input into a running turn;
    // otherwise the queue waits for the turn to end (spec/02 § Provider adapters).
    if (!modelHasCapability(this.chatState.get(chatId)?.model, 'steer')) return undefined;
    const delivered: QueuedTurn[] = [];
    while (queue.length > 0) {
      const item = queue[0]!;
      if (item.fork || item.jobTrigger || item.hookTrigger || item.goalTrigger || item.afterTurn)
        break;
      const content = persistedUserContent(item.message);
      const drawn = this.isDrawnDelivery(chatId, item.localId);
      if (drawn) {
        // Already in the chat where it was said; delivered here, recorded once.
        this.drawnDeliveries.delete(`${chatId}\u0000${item.localId}`);
        this.opts.onDrawnTurnStarted?.(chatId, item.localId);
      } else if (content !== null) {
        try {
          this.emitNotes(chatId, extractNotes(item.message));
          // Same as the turn-opening message: lift the `[Attachments]` block into
          // structured refs so the bubble shows the image, not the raw path text.
          const [hydrated] = this.hydrateReplayAttachments(chatId, [
            {
              type: 'chat.message',
              chatId,
              role: 'user',
              content,
              seq: this.bumpSeq(chatId),
              createdAt: this.opts.now(),
              localId: item.localId,
              midTurn: true,
            },
          ]);
          this.emit(hydrated as ChatMessageEvent);
        } catch (err) {
          if (!(err instanceof HistoryWriteError)) throw err;
          // Not recorded, so not delivered: it stays queued and runs as its own turn.
          break;
        }
      }
      queue.shift();
      delivered.push(item);
      if (!drawn) {
        this.emit({
          type: 'chat.dequeued',
          chatId,
          localId: item.localId,
          reason: 'running',
          delivered: true,
        });
      }
      if (item.origin !== 'machine') {
        if (!item.jobTrigger && !item.hookTrigger) this.personTurns.add(chatId);
        this.drainHadUserTurn.add(chatId);
        this.unattendedTurns.delete(chatId);
        this.goalTurns.delete(chatId);
      }
    }
    if (delivered.length === 0) return undefined;
    this.persistPendingTurns(chatId);
    return delivered
      .map((item) =>
        item.origin === 'machine'
          ? `An automatic message arrived while you were working:\n\n${item.message}`
          : `The user sent a message while you were working:\n\n${item.message}`,
      )
      .join('\n\n');
  }

  /**
   * Drop every queued turn that came from another agent or the harness
   * (`origin: 'machine'`), announcing each as cancelled. A user Stop ends the
   * turn the user was watching; without this the drain starts the next queued
   * machine turn (a delegate's report, a `send_to`) the instant the abort
   * settles, and Stop looks like it did nothing. Turns the user queued
   * themselves stay: they are deliberate, and `promoteInput` relies on them.
   */
  private dropQueuedMachineTurns(chatId: string): void {
    const q = this.turnQueues.get(chatId);
    if (!q?.some((it) => it.origin === 'machine')) return;
    const kept: QueuedTurn[] = [];
    for (const it of q) {
      if (it.origin === 'machine')
        this.emit({ type: 'chat.dequeued', chatId, localId: it.localId, reason: 'cancelled' });
      else kept.push(it);
    }
    this.turnQueues.set(chatId, kept);
    this.persistPendingTurns(chatId);
  }

  /** True for a turn whose message is already in the chat (`deliverDrawn`) and has not started yet. */
  private isDrawnDelivery(chatId: string, localId: string | undefined): boolean {
    return localId !== undefined && this.drawnDeliveries.has(`${chatId}\u0000${localId}`);
  }

  /** Append a turn to the chat's queue and announce it (`chat.queued`). */
  private enqueueQueued(
    chatId: string,
    message: string,
    localId: string,
    fork: ForkRun | undefined,
    origin: TurnOrigin | undefined,
    retryOfSeq: number | undefined,
    jobTrigger: boolean | undefined,
    hookTrigger: HookTriggerInfo | undefined,
    goalTrigger: GoalTriggerInfo | undefined,
    typed: { text: string; compose?: (text: string) => string },
    afterTurn?: boolean,
  ): void {
    const q = this.turnQueues.get(chatId) ?? [];
    const queueSeq = (this.queueSeqCounter.get(chatId) ?? 0) + 1;
    this.queueSeqCounter.set(chatId, queueSeq);
    q.push({
      message,
      queuedAt: this.opts.now(),
      localId,
      queueSeq,
      text: typed.text,
      ...(typed.compose ? { compose: typed.compose } : {}),
      ...(fork ? { fork } : {}),
      ...(origin ? { origin } : {}),
      ...(retryOfSeq !== undefined ? { retryOfSeq } : {}),
      ...(jobTrigger ? { jobTrigger } : {}),
      ...(hookTrigger ? { hookTrigger } : {}),
      ...(goalTrigger ? { goalTrigger } : {}),
      ...(afterTurn ? { afterTurn } : {}),
    });
    this.turnQueues.set(chatId, q);
    this.ensureQueuedStallSweep();
    this.persistPendingTurns(chatId);
    // Already in the chat where it was said: a pending chip at the bottom would draw it twice.
    if (this.isDrawnDelivery(chatId, localId)) return;
    this.emit({
      type: 'chat.queued',
      chatId,
      localId,
      message: typed.text,
      queueSeq,
      ...(fork || jobTrigger || hookTrigger || goalTrigger || afterTurn ? { ownTurn: true } : {}),
    });
  }

  /**
   * Mirror "what this chat still owes the agent" — the running turn plus its
   * queue — to meta.json, so a host that is killed mid-turn leaves a record of
   * exactly what died. `hydrate` re-sends it (see `resumeInterruptedTurns`).
   *
   * Called whenever the pump's contents change. Cheap enough to do eagerly: the
   * write is the same atomic meta.json rewrite the seq mirror already performs
   * after every emit, and the pump changes far less often than that.
   *
   * A chat whose meta.json is gone (deleted mid-turn) has nothing to record and
   * nothing to resume, so a missing file is not an error here.
   */
  private persistPendingTurns(chatId: string): void {
    const running = this.runningTurn.get(chatId);
    const parked = this.parkedTurns.get(chatId);
    const queued = this.turnQueues.get(chatId) ?? [];
    const resumeOwed = this.resumeOwed.get(chatId);
    // A parked turn is not running (its attempt already failed) and not queued
    // (nothing is pumping it), but it is still owed. Persist it in the same
    // list so a restart mid-park resumes it instead of forgetting it.
    const pendingTurns: PendingTurn[] = [
      ...(running ? [running] : []),
      ...(parked ? [parked] : []),
      ...(resumeOwed && !running && !parked && !queued.some((q) => q.localId === resumeOwed.localId)
        ? [resumeOwed]
        : []),
      // Only what a restart needs to re-send the turn. A queued turn's typed
      // text and prompt builder are live-editing state (spec/04 ## Message
      // queueing § Edit): an edit rewrites `message` itself, so the persisted
      // prompt is always the current one.
      ...queued.map(
        (q): PendingTurn => ({
          message: q.message,
          localId: q.localId,
          ...(q.fork ? { fork: q.fork } : {}),
          ...(q.origin ? { origin: q.origin } : {}),
          ...(q.retryOfSeq !== undefined ? { retryOfSeq: q.retryOfSeq } : {}),
          ...(q.jobTrigger ? { jobTrigger: q.jobTrigger } : {}),
        }),
      ),
    ];
    if (!this.opts.metaStore.read(chatId)) return;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      // A fork's `fromSessionId` stays out of meta: a host rolled back to an
      // older build reads meta strictly and would refuse the key. A queued
      // fork turn resumed after a restart forks from the branch's own session.
      // It can be stored once hosts older than this build are unsupported.
      pendingTurns: pendingTurns.map((t) =>
        (t.fork as ForkRun | undefined)?.fromSessionId === undefined
          ? t
          : { ...t, fork: { throughNativeId: t.fork!.throughNativeId } },
      ),
      updatedAt: this.opts.now(),
    }));
  }

  /**
   * Is the account this turn ran on out of credit? One provider-generic answer:
   * the backend's structured limit first, then the host's own usage probe.
   * Never the wording of the error.
   */
  private accountOutOfCredit(chatId: string, limit: LimitFacts | undefined): boolean {
    const ranOn = this.runningOnAccount.get(chatId);
    const info = this.opts.accountLimitInfo?.(ranOn);
    const probeBlocked =
      info?.scope !== undefined &&
      info.estimated !== true &&
      (info.resetsAt === undefined || info.resetsAt > this.opts.now());
    return isAccountExhausted(limit, { probeBlocked });
  }

  /** A reset the failure itself states and that is still ahead, structured first. */
  private statedResetOf(limit: LimitFacts | undefined, errMsg: string): number | undefined {
    const now = this.opts.now();
    const at = limit?.resetsAt ?? parseLimitResetsAt(errMsg, now);
    return at !== undefined && at > now ? at : undefined;
  }

  /**
   * WHY this chat is blocked, in figures — the structured account of a limit
   * that the surfaces render instead of the provider's sentence (spec/12).
   *
   * Set on both limit paths, because what differs between them is only whether
   * a resume was scheduled: a limit nobody parked is still a limit, and gating
   * this on a resume time is what left that case with nothing to show.
   */
  private setLimitBlock(
    chatId: string,
    errMsg: string,
    limit: LimitFacts | undefined,
    /**
     * A reset the caller read off the failure or the account's own windows.
     * Only ever a STATED one — never the instant an auto-resume was armed for,
     * which falls back to a made-up minute when nothing stated anything.
     */
    statedResetsAt: number | undefined,
  ): void {
    const ranOn = this.runningOnAccount.get(chatId);
    const info = this.opts.accountLimitInfo?.(ranOn);
    // The probe's reset is preferred over the one the failure states: it is the
    // window's own figure, and the failure names whichever window Claude Code
    // felt like mentioning. `stated` also drops a non-positive value: nobody's
    // window resets at epoch 0, so a 0 that reached this far (from either
    // source) is treated the same as no reset stated, not as a real one — the
    // `??` chain below only skips null/undefined, and a 0 would otherwise
    // survive it and render as a ~56-year-old countdown.
    const stated = (v: number | undefined): number | undefined =>
      v !== undefined && v > 0 ? v : undefined;
    const resetsAt = stated(info?.resetsAt) ?? stated(limit?.resetsAt) ?? stated(statedResetsAt);
    const routing = this.opts.accountRouting?.(this.chatState.get(chatId)?.model);
    this.limitBlocks.set(chatId, {
      ...(routing !== undefined ? { routing } : {}),
      ...(ranOn !== undefined ? { accountId: ranOn } : {}),
      ...(info?.label !== undefined ? { accountLabel: info.label } : {}),
      scope: info?.scope ?? 'unknown',
      ...(info?.utilization !== undefined ? { utilization: info.utilization } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(info?.overageBlocked !== undefined ? { overageBlocked: info.overageBlocked } : {}),
      ...(info?.overageReason !== undefined ? { overageReason: info.overageReason } : {}),
      // The provider's sentence, kept where a diagnosis needs it and nowhere a
      // reader is shown it as the failure.
      raw: errMsg.slice(0, 300),
    });
  }

  /**
   * Record a turn as owed while it waits out a retry, and write that to disk.
   * The in-memory timer is the fast path; meta.json is what survives a deploy.
   */
  private parkTurn(
    chatId: string,
    message: string,
    localId: string | undefined,
    /**
     * spec/12 § A turn is owed until it settles — the seq of the user bubble
     * this turn is already drawn as, so the re-send folds back onto it. Carried
     * on the park too, so a host restarted mid-park resumes onto the same
     * bubble the in-process ladder would have.
     */
    retryOfSeq: number | undefined,
    waitingFor: 'credit' | 'retry',
    limitNext?: LimitNext,
    /** For a credit wait, the limit the turn met (`limitHold`). */
    limit?: TurnLimit,
  ): void {
    // spec/09 § Whose turn it was — a park is the SAME turn waiting to go round
    // again, so it keeps the origin it already had. Read off chat state, which
    // still holds the origin of the turn that just failed.
    const origin = this.chatState.get(chatId)?.turnOrigin;
    this.parkedTurns.set(chatId, {
      message,
      ...(localId !== undefined ? { localId } : {}),
      ...(origin && origin !== 'user' ? { origin } : {}),
      ...(retryOfSeq !== undefined ? { retryOfSeq } : {}),
      waitingFor,
      ...(limitNext !== undefined ? { limitNext } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    this.persistPendingTurns(chatId);
  }

  /** The park is over — the turn is about to be re-sent, or has been dropped. */
  private unparkTurn(chatId: string): void {
    if (!this.parkedTurns.delete(chatId)) return;
    this.persistPendingTurns(chatId);
  }

  /**
   * Re-send a turn that died on a transient SDK failure, with a widening
   * backoff and a hard ceiling.
   *
   * The rate-limit branch above handles the failure whose reset time we know;
   * this handles the rest, where we do not. Three attempts at 10s / 30s / 90s
   * covers a connection blip or a brief API fault without hammering a service
   * that is genuinely down, and the ceiling means a chat that fails for a real
   * reason still settles into `errored` rather than looping forever.
   *
   * NOT retried, deliberately: a user stop (the aborted-signal check returns
   * before this), a refused credential (no amount of retrying fixes it) and a
   * dead session (its own branch clears the session id so the NEXT turn starts
   * fresh - retrying that one here would race the clear).
   */
  private scheduleSdkRetry(
    chatId: string,
    prompt: string,
    errMsg: string,
    /**
     * spec/12 § A turn is owed until it settles — the seq of the user message
     * this turn is already drawn as. Every rung carries the ORIGINAL's seq, not
     * the previous rung's, so three retries leave ONE bubble with three attempts
     * hanging off it rather than a chain of three bubbles.
     */
    retryOfSeq: number | undefined,
  ): void {
    const attempt = (this.sdkRetryCount.get(chatId) ?? 0) + 1;
    if (attempt > SDK_RETRY_BACKOFF_MS.length) {
      this.opts.logger.error(
        { chatId, attempt, err: errMsg },
        'sdk error: retries exhausted, leaving the chat errored',
      );
      return;
    }
    this.sdkRetryCount.set(chatId, attempt);
    this.parkTurn(chatId, prompt, undefined, retryOfSeq, 'retry');
    const delayMs = SDK_RETRY_BACKOFF_MS[attempt - 1] ?? 0;
    this.opts.logger.warn({ chatId, attempt, delayMs, err: errMsg }, 'sdk error: scheduling retry');
    const existing = this.sdkRetryTimers.get(chatId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.sdkRetryTimers.delete(chatId);
      this.resendRetriedTurn(chatId, prompt, `sdk-retry-${chatId}-${attempt}`, retryOfSeq);
    }, delayMs);
    timer.unref?.();
    this.sdkRetryTimers.set(chatId, timer);
  }

  /**
   * Hold a turn until the host is in a full wake. Surfaces see
   * `waitingForWakeSince` for as long as it is held. Returns once the host
   * is awake, or the turn is stopped.
   */
  private async holdUntilFullyAwake(
    chatId: string,
    watch: SleepWatch,
    signal: AbortSignal,
  ): Promise<void> {
    this.waitingForWakeSince.set(chatId, this.opts.now());
    this.emitState(chatId);
    this.opts.logger.info(
      { chatId },
      'host is in a dark wake — holding the turn until it is fully awake',
    );
    try {
      while (!signal.aborted) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            clearTimeout(t);
            signal.removeEventListener('abort', done);
            resolve();
          };
          const t = setTimeout(done, WAKE_POLL_MS);
          signal.addEventListener('abort', done);
        });
        if (!signal.aborted && watch.isFullyAwake()) break;
      }
    } finally {
      this.waitingForWakeSince.delete(chatId);
      this.emitState(chatId);
      this.opts.logger.info({ chatId, stopped: signal.aborted }, 'wake hold over');
    }
  }

  private resendRetriedTurn(
    chatId: string,
    prompt: string,
    localIdPrefix: string,
    retryOfSeq: number | undefined,
  ): void {
    this.unparkTurn(chatId);
    // A turn that arrived while we were waiting has already revived the
    // chat, and a stop or delete means nobody wants this one any more.
    const cur = this.chatState.get(chatId);
    if (!cur || cur.activity !== 'errored') return;
    // A FRESH localId per attempt, never the original turn's: (chatId,
    // localId) is the idempotency key, so re-sending under the failed turn's
    // id is silently deduped and the retry never happens. That made the
    // second and third rungs of the ladder unreachable.
    const input = this.owedTurnInput(chatId, prompt, retryOfSeq, 'error');
    void this.sendInput({
      chatId,
      message: input.message,
      localId: `${localIdPrefix}-${this.opts.now()}`,
      // spec/09 § Whose turn it was — a retry is the same turn, so it settles
      // as whatever it was. A user turn that had to go round the error ladder
      // still notifies once; a wake tick that did still says nothing.
      ...(cur.turnOrigin ? { origin: cur.turnOrigin } : {}),
      // The fresh localId above is what makes the host RUN this rung at
      // all; this is what stops every surface drawing a re-sent prompt as a
      // second message.
      ...(input.deliverDrawn !== undefined ? { deliverDrawn: input.deliverDrawn } : {}),
    }).catch((err: unknown) => {
      this.opts.logger.error({ chatId, err }, 'sdk error: retry could not be sent');
    });
  }

  /**
   * Cancel a still-pending queued turn (spec/04 ## Message queueing) — the user
   * removed a queued message before it ran. No-op if it already started running
   * (stop it with `stopChat` instead) or never existed. Echoes
   * `chat.dequeued{ reason: 'cancelled' }`.
   */
  unqueueInput(chatId: string, localId: string): void {
    const q = this.turnQueues.get(chatId);
    if (!q) return;
    const idx = q.findIndex((it) => it.localId === localId);
    if (idx < 0) return;
    q.splice(idx, 1);
    this.persistPendingTurns(chatId);
    this.emit({ type: 'chat.dequeued', chatId, localId, reason: 'cancelled' });
  }

  /**
   * Replace the typed text of a still-pending queued turn (spec/04 ## Message
   * queueing § Edit). The turn keeps its place, its attachments and whatever
   * was folded around the typed text when it was accepted; `chat.queued` is
   * re-announced with the same `localId` + `queueSeq`. A no-op if the turn
   * already started or never existed — an edit never runs as a new turn.
   */
  editQueuedInput(chatId: string, localId: string, text: string): void {
    const item = this.turnQueues.get(chatId)?.find((it) => it.localId === localId);
    if (!item) return;
    if (!item.compose) {
      // NO FALLBACK: swapping the whole prompt would drop what the host
      // folded around the typed text, so say so rather than guess.
      this.opts.logger.warn(
        { chatId, localId },
        'queued turn cannot be edited: its typed text is not separable from its prompt',
      );
      return;
    }
    item.message = item.compose(text);
    item.text = text;
    this.persistPendingTurns(chatId);
    this.emit({
      type: 'chat.queued',
      chatId,
      localId,
      message: text,
      queueSeq: item.queueSeq,
      ...(item.fork || item.jobTrigger || item.hookTrigger || item.goalTrigger || item.afterTurn
        ? { ownTurn: true }
        : {}),
    });
  }

  /**
   * Promote a still-pending queued turn (spec/04 ## Message queueing — the "I
   * meant this instead, stop what you're doing" control): interrupts the
   * in-flight turn so the queue starts draining NOW instead of waiting for it
   * to finish naturally. It does NOT reorder the queue — turns queued above
   * the promoted one are already scheduled to run sooner and stay there;
   * pushing one turn pushes everything queued above it too, rather than
   * shoving those turns behind the one that was clicked. Turns queued below
   * it are unaffected — they were already behind it.
   *
   * NO FALLBACK: if `localId` isn't a still-pending queued turn, this is a
   * complete no-op — it never interrupts the running turn "anyway", which would
   * be a destructive surprise with nothing promoted to show for it.
   */
  async promoteInput(chatId: string, localId: string): Promise<void> {
    const q = this.turnQueues.get(chatId);
    if (!q) return;
    const idx = q.findIndex((it) => it.localId === localId);
    if (idx < 0) return;
    if (this.refuseUnlessCapable(chatId, 'interrupt')) return;
    // Interrupting closes the SDK query; the pump's drainQueue then picks up
    // the queue head — already the promoted turn, or whatever was already
    // scheduled ahead of it.
    this.promoteStopPending.add(chatId);
    try {
      await this.stopChat(chatId);
    } finally {
      this.promoteStopPending.delete(chatId);
    }
  }

  /**
   * An agent re-ran the same failing tool call until the guard tripped: end the
   * turn and tell the user, rather than let it hammer on (a blocked CLI can
   * raise an OS permission dialog on every attempt).
   */
  private stopRepeatingChat(chatId: string, loop: RepeatTrip): void {
    this.opts.logger.error(
      { chatId, ...loop },
      'agent repeated the same failing tool call; stopping',
    );
    this.emit({
      type: 'notify',
      chatId,
      message: `Stopped: the agent ran the same failing ${loop.tool} call ${loop.count} times (${loop.summary})`,
      priority: 'urgent',
    });
    void this.stopChat(chatId).catch((err: unknown) => {
      this.opts.logger.error({ err, chatId }, 'stopping a repeating chat failed');
    });
  }

  /**
   * spec/04 § Goals — a user stop holds the goal until the next turn starts,
   * whether or not a turn was running: a stop landing while the judge is
   * thinking, or while a watch poll is armed, must not be followed by a
   * `[goal: not met]` resubmit that restarts the chat.
   */
  private pauseGoalForStop(chatId: string): void {
    const state = this.chatState.get(chatId);
    if (!state || state.goal === null || !state.goalProgress) return;
    state.goalProgress = { ...state.goalProgress, pausedByStop: true };
    const timer = this.goalWatchPollTimers.get(chatId);
    if (timer) {
      clearTimeout(timer);
      this.goalWatchPollTimers.delete(chatId);
      state.goalEvalAwaitingWatches = false;
    }
  }

  async stopChat(chatId: string): Promise<void> {
    // spec/06 § Cross-chat tools — "archiving or stopping the parent stops
    // its subagents". Unconditional, before the early return below: a parent
    // that is itself idle (nothing of its OWN to abort) can still have a
    // subagent running, and that is exactly the case this cascade is for.
    // Started, not awaited, and stopped in parallel: Stop must abort THIS
    // chat's turn at once, not wait for each subagent to wind down first.
    const delegatesStopped = this.stopDelegatesOf(chatId);
    this.pauseGoalForStop(chatId);
    const ac = this.aborters.get(chatId);
    if (!ac) {
      // Idle already. Say so again: the server may still believe this chat is
      // running and be holding messages for it, and it releases them only on an
      // idle report — silence here left them queued for ever.
      await delegatesStopped;
      if (this.cancelRetryOnStop(chatId)) return;
      if (!this.pumping.has(chatId) && this.chatState.get(chatId)?.activity === 'idle') {
        this.emitState(chatId);
      }
      return;
    }
    // spec/04 § Message queueing — a turn parked on a permission request is
    // blocked inside `canUseTool`, and the abort below does not reach it: the
    // gate is a host-side promise the SDK is awaiting, so until it resolves
    // the run never settles, `await run` here never returns, `chat.stopped` is
    // never announced and every turn queued behind it waits out the expiry
    // window (an hour, for an approval). Stop ends the turn, so it ends what the
    // turn was paused on too. Resolved BEFORE the abort, so the abort is what
    // the settling run reports rather than a tool call resuming past it.
    this.cancelPendingPermissions(chatId, {
      questionsOnly: false,
      denyMessage: PERMISSION_STOPPED_MESSAGE,
      reason: 'cancelling outstanding permission request: the user stopped the turn',
    });
    this.repeatFailures.clear(chatId);
    this.stopAnnouncePending.add(chatId);
    // spec/09 § A turn the user stopped. Stamped on the state BEFORE the abort,
    // so whichever settling frame the aborted run produces already carries it —
    // `runQuery`'s own idle on a bare stop, or `runTurnsFrom`'s finally when the
    // queue behind it is abandoned. Inferring it from `chat.stopped` instead is
    // not open to the server: that event is emitted by a different awaiter of
    // the same run and lands AFTER the idle on a bare stop.
    const state = this.chatState.get(chatId);
    if (state) state.turnStopped = true;
    ac.abort();
    const run = this.runs.get(chatId);
    if (run) await run.catch(() => undefined);
    await delegatesStopped;
    // Backstop: if no queue drain got there first, announce it here.
    this.announceStopped(chatId);
  }

  /**
   * Stop pressed while a failed turn waits to be sent again (spec/12: the chat
   * reads Running for the whole retry ladder and through an overload backoff,
   * so Stop is on offer). No turn is in flight to abort; what Stop ends is the
   * re-send. The timer is cancelled and the turn is no longer owed, in memory
   * or on disk, so neither the timer nor a host restart brings it back. The
   * chat is left as the failure it already was. Returns whether anything was
   * waiting.
   */
  private cancelRetryOnStop(chatId: string): boolean {
    const retryTimer = this.sdkRetryTimers.get(chatId);
    const overloadTimer =
      this.resumeKindMap.get(chatId) === 'overloaded'
        ? this.rateLimitTimers.get(chatId)
        : undefined;
    if (retryTimer === undefined && overloadTimer === undefined) return false;
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    this.sdkRetryTimers.delete(chatId);
    this.sdkRetryCount.delete(chatId);
    if (overloadTimer !== undefined) {
      clearTimeout(overloadTimer);
      this.rateLimitTimers.delete(chatId);
      this.rateLimitPendingTurns.delete(chatId);
      this.rateLimitResumingAt.delete(chatId);
      this.resumeKindMap.delete(chatId);
      this.limitNext.delete(chatId);
      this.limitHolds.delete(chatId);
    }
    this.overloadRetryCount.delete(chatId);
    this.parkedTurns.delete(chatId);
    this.persistPendingTurns(chatId);
    const state = this.chatState.get(chatId);
    if (state) state.turnRetrying = false;
    this.opts.logger.info({ chatId }, 'stop: cancelled the retry a failed turn was waiting on');
    this.emitState(chatId);
    return true;
  }

  /**
   * Finalise a reply that was still streaming when its turn ended (stopped or
   * failed) as a durable `chat.message` at the seq its deltas reserved, so the
   * partial output stays in the chat and in replay. No-op when nothing streamed.
   */
  private finalisePartialReply(chatId: string): void {
    const pending = this.pendingDelta.get(chatId);
    if (!pending) return;
    this.pendingDelta.delete(chatId);
    if (pending.text.length === 0) return;
    const ts = this.opts.now();
    this.chatState.pushMessage(chatId, {
      role: 'assistant',
      content: pending.text,
      seq: pending.seq,
      ts,
    });
    const ev: ChatMessageEvent = {
      type: 'chat.message',
      chatId,
      role: 'assistant',
      content: pending.text,
      seq: pending.seq,
      createdAt: ts,
    };
    this.emit(ev);
  }

  /**
   * Emit `chat.stopped` ONCE, for whichever of the two awaiters of the aborted
   * run reaches it first.
   *
   * `chat.stopped` carries no localId, so surfaces attach it to the newest user
   * turn that is no longer queued (spec/14 § Running-turn controls). That only
   * works if it arrives BEFORE the next turn is announced as running — and it
   * did not. `stopChat` and the pump await the SAME run promise, and the pump
   * registered first, so on a promote the pump resumed first, `drainQueue`
   * emitted `chat.dequeued{running}` for the promoted turn, and only then did
   * `stopChat` emit the stop. The surface then stamped `Cancelled — turn
   * stopped` on the message that had just STARTED running, while the turn that
   * was actually interrupted got no label at all.
   *
   * So the drain announces the stop before it dequeues anything, and this stays
   * idempotent because `stopChat` still needs to announce when the queue is
   * empty and there is no drain to do it.
   */
  private announceStopped(chatId: string): void {
    if (!this.stopAnnouncePending.delete(chatId)) return;
    // A promote names itself: a surface must not have to guess interrupted from
    // stopped off whether the chat has already flipped back to `running`.
    const reason = this.promoteStopPending.delete(chatId) ? 'interrupted' : 'user-stop';
    const stopped: ChatStoppedEvent = { type: 'chat.stopped', chatId, reason };
    this.emit(stopped);
  }

  // ---- Branching: a chat is a graph, not a line (spec/04 § Branching) -------

  /**
   * The chat's track graph, creating the ROOT branch on first use. A chat that
   * predates branching (or has simply never been forked) gets exactly one root
   * branch here — synthesised from the chat's current `sessionId`, so the
   * graph and the session id can never disagree. Idempotent: once persisted it
   * is read back untouched.
   */
  private ensureBranches(chatId: string): { branches: PersistedBranch[]; activeBranchId: string } {
    const meta = this.opts.metaStore.read(chatId);
    if (!meta) throw new ChatNotFoundError(chatId);
    const existing = meta.branches;
    if (existing && existing.length > 0 && meta.activeBranchId) {
      return { branches: existing, activeBranchId: meta.activeBranchId };
    }
    const state = this.chatState.get(chatId);
    const root: PersistedBranch = {
      branchId: `${chatId}-b0`,
      parentBranchId: null,
      forkFromSeq: null,
      label: 'main',
      createdAt: meta.createdAt,
      ...(state?.sessionId ? { sessionId: state.sessionId } : {}),
    };
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      branches: [root],
      activeBranchId: root.branchId,
      updatedAt: this.opts.now(),
    }));
    return { branches: [root], activeBranchId: root.branchId };
  }

  /** The chat's graph as the wire event surfaces render the track switcher from. */
  branchesEvent(chatId: string): ChatBranchesEvent {
    const { branches, activeBranchId } = this.ensureBranches(chatId);
    return {
      type: 'chat.branches',
      chatId,
      activeBranchId,
      // `sessionId`/`harnessSessions` are daemon-internal plumbing — surfaces
      // switch by branchId and never see which native session backs a track.
      branches: branches.map(({ sessionId: _drop, harnessSessions: _drop2, ...b }) => {
        void _drop;
        void _drop2;
        // spec/14 § Side threads panel — tab status dot. A side branch's own
        // pump (`sideBranchRunning`, below) is the one per-branch activity
        // signal the host tracks; the active branch's own running-ness is
        // already covered by `chat.state` and has no need of this field.
        const running = this.sideBranchRunning.has(this.branchKey(chatId, b.branchId));
        return running ? { ...b, running: true as const } : b;
      }),
    };
  }

  private emitBranches(chatId: string): void {
    this.emit(this.branchesEvent(chatId));
  }

  /**
   * Where a new branch forks from, read from the chat's own record (spec/04 §
   * Branching): the provider's id (`nativeRef`) of the last entry the new
   * branch keeps, found by the rule the surfaces offer the action by
   * (`forkPointIndex`). Patch never reads the provider's session to find it.
   * The fork resumes the session that entry was written in.
   *
   * Returns `null` (the request is refused) when there is no such point: `seq`
   * is not on the track, an edit names something other than a user turn, or
   * the entries it needs were recorded before Patch kept provider ids.
   */
  private recordForkPoint(
    chatId: string,
    branchId: string,
    seq: number,
    kind: 'edit' | 'side',
  ): ForkRun | null {
    const meta = this.opts.metaStore.read(chatId);
    if (!meta) return null;
    const records = readTrackRecords(this.chatLog, chatId, meta, branchId).filter(
      (r) => r.rec.k === 'event',
    );
    const entries: BranchEntry[] = records.map((r) => {
      const ev = (r.rec as { event: WireEvent }).event as { type: string; role?: string };
      return {
        type: ev.type,
        ...(ev.role !== undefined ? { role: ev.role } : {}),
        ...(r.nativeRef ? { branchable: true } : {}),
      };
    });
    const index = records.findIndex((r) => r.seq === seq);
    if (index < 0) return null;
    const point = forkPointIndex(kind, entries, index, this.chatState.get(chatId)?.model);
    if (point === null) return null;
    if (point === 'empty') return { throughNativeId: null };
    const ref = records[point]!.nativeRef!;
    return { throughNativeId: ref.id, fromSessionId: ref.sessionId };
  }

  /**
   * The provider ids a turn's own user message is recorded under, for a
   * provider whose user turns carry one (`branching.userTurnIds`): the id the
   * provider is to keep the message under, and the session it lands in. A new
   * session (fresh, or forked) is given its id here, so the message can name
   * it before the provider reports it.
   */
  private userTurnIds(
    chatId: string,
    resumable: string | undefined,
    forked: boolean,
  ): { promptId: string; newSessionId?: string; ref: NativeRef } | undefined {
    const harness = this.harnessOf(chatId);
    if (!providerDescriptor(harness).branching.userTurnIds) return undefined;
    const promptId = randomUUID();
    const newSessionId = forked || resumable === undefined ? randomUUID() : undefined;
    return {
      promptId,
      ...(newSessionId !== undefined ? { newSessionId } : {}),
      ref: { harness, sessionId: newSessionId ?? resumable!, id: promptId },
    };
  }

  /**
   * Edit a user turn, forking a new TRACK from it (spec/04 § Branching).
   *
   * The prefix up to the turn BEFORE `seq` is shared; `message` replaces the
   * edited turn and runs as the first turn of a brand-new Claude session, so the
   * original track's transcript is untouched and stays switchable-to.
   *
   * NO FALLBACK: a `seq` that is not a user turn in this chat's transcript is a
   * `fork_point_not_found` error and creates no branch — forking from the end
   * instead would silently turn the edit into an ordinary new message.
   */
  async forkChat(req: {
    chatId: string;
    seq: number;
    message: string;
    localId: string;
    attachments?: SendInputOptions['attachments'];
    disabledTools?: SendInputOptions['disabledTools'];
  }): Promise<void> {
    const state = this.chatState.get(req.chatId);
    if (!state) throw new ChatNotFoundError(req.chatId);
    if (!modelHasCapability(state.model, 'editAtMessage')) {
      this.emit({
        type: 'chat.error',
        chatId: req.chatId,
        error: {
          code: 'capability_unsupported',
          message: `editing a message is not supported by this chat's provider`,
        },
        seq: OUT_OF_BAND_SEQ,
      });
      this.opts.logger.warn({ chatId: req.chatId }, 'refused: provider lacks editAtMessage');
      return;
    }
    if (req.message.trim().length === 0 && (req.attachments ?? []).length === 0) {
      this.emit({
        type: 'chat.error',
        chatId: req.chatId,
        error: {
          code: 'fork_empty_message',
          message: 'an edited turn needs text or an attachment',
        },
        seq: OUT_OF_BAND_SEQ,
      });
      this.opts.logger.warn({ chatId: req.chatId, seq: req.seq }, 'fork refused: empty turn');
      return;
    }
    const graph = this.ensureBranches(req.chatId);

    const sessionId = state.sessionId;
    const hasSession = sessionId !== undefined && sessionId.length > 0;
    // A first turn stopped before the provider made a session may not even be
    // in the record yet, though the surface shows it at seq 0. It is the one
    // turn that can exist without a session, and it forks from an empty context.
    const point: ForkRun | null = hasSession
      ? this.recordForkPoint(req.chatId, graph.activeBranchId, req.seq, 'edit')
      : req.seq === 0
        ? { throughNativeId: null }
        : null;
    if (!point) {
      this.emit({
        type: 'chat.error',
        chatId: req.chatId,
        error: {
          code: 'fork_point_not_found',
          message: `no user turn at seq ${req.seq} to fork from`,
        },
        seq: OUT_OF_BAND_SEQ,
      });
      this.opts.logger.warn(
        { chatId: req.chatId, seq: req.seq },
        'fork refused: no fork point for this seq in the record (NO FALLBACK)',
      );
      return;
    }

    const branch: PersistedBranch = {
      branchId: `${req.chatId}-b${graph.branches.length}`,
      parentBranchId: graph.activeBranchId,
      forkFromSeq: req.seq,
      label: `edit ${graph.branches.length}`,
      createdAt: this.opts.now(),
    };
    this.opts.metaStore.update(req.chatId, (m) => ({
      ...m,
      branches: [...graph.branches, branch],
      activeBranchId: branch.branchId,
      updatedAt: this.opts.now(),
    }));
    this.branchIds.delete(req.chatId);
    this.emitBranches(req.chatId);

    // `state.sessionId` is still the PARENT's: that is exactly what the
    // fork resumes from. The new session id arrives on the turn's `result`
    // envelope and is recorded onto this (now active) branch.
    await this.sendInput({
      chatId: req.chatId,
      message: req.message,
      localId: req.localId,
      fork: point,
      ...(req.attachments !== undefined ? { attachments: req.attachments } : {}),
      ...(req.disabledTools !== undefined ? { disabledTools: req.disabledTools } : {}),
      // A fork or side message is typed by a person (spec/04 § Hidden).
      fromUser: true,
    });
  }

  /**
   * Start a SIDE thread off the message at `seq` (spec/04 § Side threads).
   *
   * Same machinery as `forkChat`, one difference that is the whole point: the
   * shared prefix includes the message itself, so `message` is asked ALONGSIDE
   * that turn rather than in place of it, and the main track's continuation
   * below it is left completely alone. The message may be an assistant turn —
   * a side question about an answer is the common case.
   *
   * NO FALLBACK: a `seq` that is not in this chat's transcript is a
   * `fork_point_not_found` error and creates no branch — hanging the side
   * thread off the end instead would silently make it an ordinary main-track
   * message.
   */
  async sideChat(req: {
    chatId: string;
    seq: number;
    message: string;
    localId: string;
    /**
     * Which branch `seq` belongs to (spec/14 § Side threads panel —
     * "branching again from inside the panel"). Absent means the chat's
     * active branch — the ordinary main-track trigger, unchanged.
     */
    branchId?: string;
  }): Promise<void> {
    const state = this.chatState.get(req.chatId);
    if (!state) throw new ChatNotFoundError(req.chatId);

    if (!modelHasCapability(state.model, 'branchAtTurn')) {
      this.emit({
        type: 'chat.error',
        chatId: req.chatId,
        error: {
          code: 'capability_unsupported',
          message: `a side thread is not supported by this chat's provider`,
        },
        seq: OUT_OF_BAND_SEQ,
      });
      this.opts.logger.warn({ chatId: req.chatId }, 'refused: provider lacks branchAtTurn');
      return;
    }
    const graph = this.ensureBranches(req.chatId);

    const fromBranchId = req.branchId ?? graph.activeBranchId;
    const fromBranch = graph.branches.find((b) => b.branchId === fromBranchId);
    if (!fromBranch) {
      this.emit({
        type: 'chat.error',
        chatId: req.chatId,
        error: { code: 'branch_not_found', message: `no branch ${fromBranchId}` },
        seq: OUT_OF_BAND_SEQ,
      });
      return;
    }

    const sessionId = fromBranch.sessionId;
    const point =
      sessionId !== undefined && sessionId.length > 0
        ? this.recordForkPoint(req.chatId, fromBranchId, req.seq, 'side')
        : null;
    if (!point) {
      this.emit({
        type: 'chat.error',
        chatId: req.chatId,
        error: {
          code: 'fork_point_not_found',
          message: `no message at seq ${req.seq} to hang a side thread off`,
        },
        seq: OUT_OF_BAND_SEQ,
      });
      this.opts.logger.warn(
        { chatId: req.chatId, seq: req.seq },
        'side thread refused: no provider id for this seq in the record (NO FALLBACK)',
      );
      return;
    }

    const branch: PersistedBranch = {
      branchId: `${req.chatId}-b${graph.branches.length}`,
      parentBranchId: fromBranchId,
      forkFromSeq: req.seq,
      label: `side ${graph.branches.length}`,
      createdAt: this.opts.now(),
      sideThread: true,
    };
    // spec/04 § Side threads / § Branching ("activeBranchId stays as the
    // chat's main track"): a side branch does NOT become active. It runs
    // independently, alongside whatever the active track is doing — unlike
    // an edit fork (forkChat, above), which still switches.
    this.opts.metaStore.update(req.chatId, (m) => ({
      ...m,
      branches: [...graph.branches, branch],
      updatedAt: this.opts.now(),
    }));
    this.emitBranches(req.chatId);

    await this.sendToBranch({
      chatId: req.chatId,
      branchId: branch.branchId,
      message: req.message,
      localId: req.localId,
      fork: point,
    });
  }

  /**
   * Make `branchId` the chat's active track (spec/04 § Branching): repoint
   * `activeBranchId` — and with it `sessionId` — and tell surfaces, which
   * re-replay to render the newly-active track.
   *
   * NO FALLBACK: an unknown branch, or one whose first turn has not yet produced
   * a session id, is a `branch_not_found` error and leaves the active track
   * exactly as it was.
   */
  async switchBranch(chatId: string, branchId: string): Promise<void> {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const graph = this.ensureBranches(chatId);
    const target = graph.branches.find((b) => b.branchId === branchId);
    if (!target || target.sessionId === undefined || target.sessionId.length === 0) {
      this.emit({
        type: 'chat.error',
        chatId,
        error: {
          code: 'branch_not_found',
          message: !target
            ? `chat ${chatId} has no branch ${branchId}`
            : `branch ${branchId} has no session yet — its first turn hasn't landed`,
        },
        seq: OUT_OF_BAND_SEQ,
      });
      return;
    }
    if (graph.activeBranchId === branchId) return;
    // A running turn belongs to the CURRENT track; switching underneath it would
    // land its output on the wrong branch. Stop it first, explicitly.
    if (this.aborters.has(chatId)) {
      this.emit({
        type: 'chat.error',
        chatId,
        error: {
          code: 'branch_not_found',
          message: 'cannot switch track while a turn is running — stop it first',
        },
        seq: OUT_OF_BAND_SEQ,
      });
      return;
    }
    state.sessionId = target.sessionId;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      activeBranchId: branchId,
      sessionId: target.sessionId,
      updatedAt: this.opts.now(),
    }));
    this.branchIds.delete(chatId);
    this.emitBranches(chatId);
    this.emitState(chatId);
  }

  // -------------------------------------------------------------------------
  // Parallel branches (spec/04 § Branching — "Every branch can take input and
  // run independently"). A SIDE branch (created by `sideChat`, above) never
  // becomes `activeBranchId`, so it cannot run through the single-turn-per-
  // chat pump (`sendInput`/`runQuery`) that path still owns unchanged. It runs
  // through this smaller, independent pump instead — its own queue, its own
  // abort controller, its own session — so it can be mid-turn at the same time
  // as the active branch.
  //
  // Deliberately NOT at parity with the active branch's own runner: no
  // provider/harness switching, no compaction, no SDK-error retry ladder, no
  // rate-limit backoff. A side branch's content (messages, tool calls) is
  // persisted to its own track for replay but NOT broadcast live — no surface
  // today knows how to render a second track, so broadcasting it would
  // interleave it into the one view a surface draws for this chat (step 2,
  // "side threads in a tabbed panel", is what gives it somewhere to go).
  // `chat.state` (aggregate activity) and `chat.permission_request` (branch-
  // tagged) are the two live signals this step DOES surface, because the
  // DONE WHEN list requires them: a side branch's question must reach
  // somebody, and the sidebar must know the chat is still working.

  private branchKey(chatId: string, branchId: string): string {
    return `${chatId}::${branchId}`;
  }

  /** A side branch's own, independent turn-execution state (branchKey-keyed). */
  private readonly sideBranchQueues = new Map<
    string,
    Array<{ message: string; localId: string }>
  >();
  private readonly sideBranchRunning = new Set<string>();
  private readonly sideBranchAborters = new Map<string, AbortController>();
  /** The side branch's own last assistant text, for the send-back summariser. */
  private readonly sideBranchLastAssistantText = new Map<string, string>();
  /** The side branch's first message, for naming + the send-back summariser. */
  private readonly sideBranchFirstMessage = new Map<string, string>();
  /**
   * A send-back still owed to whichever turn next runs on this PARENT branch
   * (branchKey-keyed), folded into that turn's prompt as a note
   * the instant it is accepted — the SAME mechanism every other note uses
   * (spec/04 § Notes to the agent), mirroring `pendingHookAdvice` (spec/04 § Turns a hook resubmits). Consumed
   * once the moment that turn is accepted, then cleared.
   */
  private readonly pendingBranchSendBacks = new Map<
    string,
    Array<{ fromBranchId: string; fromBranchName: string | null; summary: string; at: number }>
  >();

  /**
   * spec/07 § Keeping voice and text as one conversation — exchanges a fast
   * voice (Gemini Live / OpenAI Realtime) had on this chat without the agent
   * running, in order, owed to the agent's next turn. Consumed by
   * `consumeVoiceExchanges` the moment that turn is accepted.
   */
  private readonly pendingVoiceExchanges = new Map<
    string,
    Array<{ role: 'user' | 'assistant'; text: string; seq: number }>
  >();

  /**
   * Write one spoken message into a chat's timeline as an ordinary
   * `chat.message`, with no agent turn: a fast-voice exchange the agent never
   * ran for. Returns the seq it landed on; a reply that is still being spoken
   * is changed later with `updateVoiceMessage` at that seq.
   */
  recordVoiceMessage(req: {
    chatId: string;
    role: 'user' | 'assistant';
    content: string;
    /** When it was said; now when absent. A later update keeps this time. */
    createdAt?: number;
    /** False for a line the agent is about to be given itself (a hand-off), so it is not also owed as a note. */
    owed?: boolean;
  }): number {
    if (!this.chatState.has(req.chatId)) throw new ChatNotFoundError(req.chatId);
    const seq = this.bumpSeq(req.chatId);
    this.emit({
      type: 'chat.message',
      chatId: req.chatId,
      role: req.role,
      content: req.content,
      seq,
      createdAt: req.createdAt ?? this.opts.now(),
    });
    if (req.owed === false) return seq;
    let owed = this.pendingVoiceExchanges.get(req.chatId);
    if (!owed) {
      owed = [];
      this.pendingVoiceExchanges.set(req.chatId, owed);
    }
    owed.push({ role: req.role, text: stripVoiceTag(req.content), seq });
    return seq;
  }

  /**
   * Change a spoken message already in the chat, in place at its own seq: more
   * of a reply being spoken, its cut, a provider's correction. Never adds or
   * moves a message. A line the agent has already been given stays as it was.
   */
  updateVoiceMessage(req: {
    chatId: string;
    role: 'user' | 'assistant';
    seq: number;
    content: string;
    createdAt: number;
  }): void {
    if (!this.chatState.has(req.chatId)) throw new ChatNotFoundError(req.chatId);
    this.emit({
      type: 'chat.message',
      chatId: req.chatId,
      role: req.role,
      content: req.content,
      seq: req.seq,
      createdAt: req.createdAt,
    });
    const owed = this.pendingVoiceExchanges.get(req.chatId)?.find((o) => o.seq === req.seq);
    if (owed) owed.text = stripVoiceTag(req.content);
  }

  /** True while an agent turn is running on `chatId`. */
  isTurnRunning(chatId: string): boolean {
    return this.chatState.get(chatId)?.activity === 'running';
  }

  /** spec/07 § Call cost — the one quiet line a voice session leaves when it ends. */
  recordCallSummary(chatId: string, line: string): void {
    this.recordCallNote(chatId, line);
  }

  /** A quiet `[call]` line in the chat: the call summary, or a hand-off marker. */
  recordCallNote(chatId: string, line: string): void {
    if (!this.chatState.has(chatId)) throw new ChatNotFoundError(chatId);
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `[call] ${line}`,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
    });
  }

  /**
   * spec/07 § Answers after hang-up — an answer a call was owed lands once it
   * has ended. The server reaches the user with it: spoken on the voice device
   * the call was on, else spoken or notified by the account's reach setting.
   */
  deliverVoiceResult(result: { chatId: string; message: string; deviceId?: string }): void {
    if (!this.chatState.has(result.chatId)) throw new ChatNotFoundError(result.chatId);
    this.emit({ type: 'voice.result', ...result });
  }

  /**
   * spec/07 § The voice agent and the chat's agent — where a hand-off stands,
   * recorded so every surface draws it on the hand-off's own row, now and on
   * reload.
   */
  recordVoiceHandoff(handoff: Omit<ChatVoiceHandoffEvent, 'type' | 'seq' | 'branchId'>): void {
    if (!this.chatState.has(handoff.chatId)) throw new ChatNotFoundError(handoff.chatId);
    this.emit({ type: 'chat.voice_handoff', ...handoff, seq: this.bumpSeq(handoff.chatId) });
  }

  /**
   * A tool the voice ran through an MCP server, shown in the chat as any tool
   * call is (`chat.tool_call` then `chat.tool_result`, the same `mcp__<server>__<tool>`
   * name the agent's own calls carry).
   */
  recordVoiceToolCall(req: {
    chatId: string;
    callId: string;
    tool: string;
    args: unknown;
    startedAt: number;
  }): void {
    if (!this.chatState.has(req.chatId)) throw new ChatNotFoundError(req.chatId);
    this.emit({
      type: 'chat.tool_call',
      chatId: req.chatId,
      tool: req.tool,
      args: req.args,
      callId: req.callId,
      startedAt: req.startedAt,
      seq: this.bumpSeq(req.chatId),
    });
  }

  recordVoiceToolResult(req: {
    chatId: string;
    callId: string;
    tool: string;
    result: string;
    isError: boolean;
  }): void {
    if (!this.chatState.has(req.chatId)) throw new ChatNotFoundError(req.chatId);
    this.emit({
      type: 'chat.tool_result',
      chatId: req.chatId,
      tool: req.tool,
      callId: req.callId,
      result: req.result,
      ...(req.isError ? { isError: true } : {}),
      seq: this.bumpSeq(req.chatId),
    });
  }

  /**
   * What a fast voice is seeded with at session start: the chat's name and its
   * MOST RECENT user/agent messages, walking back from the end until
   * `maxChars` of text is used, returned in chronological order. Tool calls,
   * tool output and system notes are left out.
   */
  voiceContext(
    chatId: string,
    opts: { maxChars: number },
  ): {
    name: string | null;
    /** The first thing the user said in the chat, so a call knows how it began. */
    opening: string | null;
    /** The one-line status the host last wrote for the chat, if it has one. */
    status: string | null;
    goal: string | null;
    /** To-dos still to do, in order. */
    openTodos: string[];
    turns: Array<{ role: 'user' | 'model'; text: string }>;
  } {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const meta = this.opts.metaStore.read(chatId);
    if (!meta) throw new ChatNotFoundError(chatId);
    const branchId = meta.activeBranchId ?? this.branchIdFor(chatId);
    const all = readTrack(this.chatLog, chatId, meta, branchId, -1).map(
      (e) => e.event as WireEvent,
    );
    const turns: Array<{ role: 'user' | 'model'; text: string }> = [];
    let used = 0;
    for (let i = all.length - 1; i >= 0; i--) {
      const e = all[i]!;
      if (e.type !== 'chat.message' || (e.role !== 'user' && e.role !== 'assistant')) continue;
      const text = stripVoiceTag(e.content).trim();
      if (text.length === 0) continue;
      if (used + text.length > opts.maxChars) break;
      used += text.length;
      turns.push({ role: e.role === 'assistant' ? 'model' : 'user', text });
    }
    turns.reverse();
    let opening: string | null = null;
    for (const e of all) {
      if (e.type !== 'chat.message' || e.role !== 'user') continue;
      const text = stripVoiceTag(e.content).trim();
      if (text.length > 0) {
        opening = text;
        break;
      }
    }
    return {
      name: meta.name ?? null,
      opening,
      status: state.statusSummary,
      goal: meta.goal ?? null,
      openTodos: state.todos.filter((t) => t.status !== 'completed').map((t) => t.text),
      turns,
    };
  }

  /**
   * spec/07 § Keeping voice and text as one conversation — what a call's start
   * context is written from: the chat's name and goal, the questions to the
   * user still open, its last `recent` messages with their times, and every
   * message before them (what the catch-up summarises). Only what the user and
   * the agent said: tool calls, tool output and notes are left out, and so are
   * the voice agent's own hand-off rows.
   */
  voiceStartFacts(chatId: string, recent: number): StartFacts {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const meta = this.opts.metaStore.read(chatId);
    if (!meta) throw new ChatNotFoundError(chatId);
    const branchId = meta.activeBranchId ?? this.branchIdFor(chatId);
    const messages: StartMessage[] = [];
    for (const { record, event } of readTrack(this.chatLog, chatId, meta, branchId, -1)) {
      const e = event as WireEvent;
      if (e.type !== 'chat.message' || (e.role !== 'user' && e.role !== 'assistant')) continue;
      const text = stripVoiceTag(e.content).trim();
      if (text.length === 0) continue;
      messages.push({ role: e.role, text, at: record.at });
    }
    const split = Math.max(0, messages.length - recent);
    return {
      name: meta.name ?? null,
      goal: meta.goal ?? null,
      openQuestions: this.openQuestions(chatId, state),
      recent: messages.slice(split),
      earlier: messages.slice(0, split),
    };
  }

  /** The questions a chat has put to the user and not had answered. */
  private openQuestions(chatId: string, state: ChatState): string[] {
    const out: string[] = [];
    for (const ev of this.pendingPermissionEvents.values()) {
      if (ev.chatId !== chatId) continue;
      const args = ev.request.args as { questions?: Array<{ question?: unknown }> } | undefined;
      const asked = (args?.questions ?? [])
        .map((q) => (typeof q.question === 'string' ? q.question : ''))
        .filter((q) => q !== '');
      if (asked.length > 0) out.push(...asked);
      else
        out.push(
          `May it run ${ev.request.tool}${ev.request.description ? `: ${ev.request.description}` : ''}?`,
        );
    }
    if (state.declaredStatus?.kind === 'question') out.push(state.declaredStatus.text);
    return out;
  }

  /** The chat agent's last message and when it was written, from the chat's own record. */
  lastAgentMessage(chatId: string): { text: string; at: number } | null {
    const meta = this.opts.metaStore.read(chatId);
    if (!meta || !this.chatState.has(chatId)) throw new ChatNotFoundError(chatId);
    const branchId = meta.activeBranchId ?? this.branchIdFor(chatId);
    const all = readTrack(this.chatLog, chatId, meta, branchId, -1);
    for (let i = all.length - 1; i >= 0; i--) {
      const e = all[i]!.event as WireEvent;
      if (e.type !== 'chat.message' || e.role !== 'assistant') continue;
      // The voice agent's words are written as assistant messages too, tagged; they are not the agent's.
      if (e.content.startsWith('[voice')) continue;
      return { text: e.content, at: all[i]!.record.at };
    }
    return null;
  }

  /** What a chat is doing now; null for one this host does not have. */
  chatActivity(chatId: string): ChatActivity | null {
    return this.chatState.get(chatId)?.activity ?? null;
  }

  /**
   * spec/07 § Keeping voice and text as one conversation — a call's `look_back`: the messages
   * in this chat that best match a few words, for a fast voice to answer from. Plain keyword
   * matching over what the user and the agent said (no model, no cost): the messages that
   * contain the most of the query's words win, newest first among equals, and come back
   * oldest first, each shortened.
   */
  searchChat(chatId: string, query: string, limit = 5): string {
    const meta = this.opts.metaStore.read(chatId);
    if (!meta || !this.chatState.has(chatId)) throw new ChatNotFoundError(chatId);
    const terms = [
      ...new Set(
        query
          .toLowerCase()
          .split(/[^\p{L}\p{N}]+/u)
          .filter((w) => w.length >= 3),
      ),
    ];
    if (terms.length === 0) return 'Give a few key words to look for.';
    const branchId = meta.activeBranchId ?? this.branchIdFor(chatId);
    const hits: Array<{ seq: number; role: string; text: string; score: number }> = [];
    for (const rec of readTrack(this.chatLog, chatId, meta, branchId, -1)) {
      const e = rec.event as WireEvent;
      if (e.type !== 'chat.message' || (e.role !== 'user' && e.role !== 'assistant')) continue;
      const text = stripVoiceTag(e.content).trim();
      const lower = text.toLowerCase();
      const score = terms.filter((t) => lower.includes(t)).length;
      if (score > 0) hits.push({ seq: e.seq, role: e.role, text, score });
    }
    if (hits.length === 0) return `Nothing in this chat matches "${query}".`;
    hits.sort((a, b) => b.score - a.score || b.seq - a.seq);
    return hits
      .slice(0, limit)
      .sort((a, b) => a.seq - b.seq)
      .map((h) => {
        const flat = h.text.replace(/\s+/g, ' ');
        return `${h.role === 'user' ? 'User' : 'Agent'}: ${flat.length > 400 ? `${flat.slice(0, 399).trimEnd()}…` : flat}`;
      })
      .join('\n');
  }

  private consumeVoiceExchanges(chatId: string): string {
    const owed = this.pendingVoiceExchanges.get(chatId);
    if (!owed || owed.length === 0) return '';
    this.pendingVoiceExchanges.delete(chatId);
    const lines = owed.map((m) => `${m.role === 'user' ? 'User' : 'Voice'}: ${m.text}`);
    return noteBlock(
      'Voice conversation',
      'The user talked to this chat by voice since your last turn. A fast voice model answered ' +
        'them without you. The conversation, in order:\n' +
        lines.join('\n'),
    );
  }

  /**
   * Document editor (spec/14 § Document editor, step 1 of 3): a `.md` file a
   * SURFACE saved (`writeFile`, below) since the agent last saw it, keyed
   * chatId -> relative path -> the content that was on disk the first time
   * this batch of edits started (every later save to the SAME path before the
   * agent's next turn only updates the file itself, not this baseline, so the
   * eventual diff covers the whole run of edits in one). Consumed (diffed
   * against the CURRENT on-disk content, then cleared) by `consumeDocumentDiffs`
   * the moment the chat's next turn is accepted — the same capture-and-disclose
   * note mechanism `pendingBranchSendBacks` above uses.
   */
  private readonly pendingDocumentDiffs = new Map<string, Map<string, { before: string }>>();

  /**
   * spec/14 § Document editor — comments both ways, step 2 of 3: a user
   * comment or reply (`docAction`'s `add_comment`/`reply_comment`) owed to
   * this chat's agent, queued here the instant it's made and consumed (as a
   * note, then cleared) by `consumeDocComments` the moment the
   * chat's next turn is accepted — same capture-and-disclose mechanism as
   * `pendingDocumentDiffs` above. The agent's OWN comments/replies
   * (`patch_doc_comment`/`patch_doc_reply`) never land here — they're already
   * visible as that turn's own tool call.
   */
  private readonly pendingDocComments = new Map<
    string,
    Array<{ path: string; threadId: string; anchor: string; text: string }>
  >();

  /**
   * Send input to a SPECIFIC branch (spec/04 § Branching). Mirrors
   * `sendInput`'s accept/queue shape, scoped to this one branch's own pump
   * rather than the chat's: a turn already running on a DIFFERENT branch of
   * the same chat never blocks or is blocked by this.
   */
  async sendToBranch(req: {
    chatId: string;
    branchId: string;
    message: string;
    localId: string;
    fork?: ForkRun;
  }): Promise<void> {
    const state = this.chatState.get(req.chatId);
    if (!state) throw new ChatNotFoundError(req.chatId);
    const graph = this.ensureBranches(req.chatId);
    const branch = graph.branches.find((b) => b.branchId === req.branchId);
    if (!branch) {
      throw new Error(`sendToBranch: chat ${req.chatId} has no branch ${req.branchId}`);
    }
    this.emit({ type: 'chat.input_ack', chatId: req.chatId, localId: req.localId });
    const key = this.branchKey(req.chatId, req.branchId);
    if (this.sideBranchRunning.has(key)) {
      const queue = this.sideBranchQueues.get(key) ?? [];
      queue.push({ message: req.message, localId: req.localId });
      this.sideBranchQueues.set(key, queue);
      this.emit({
        type: 'chat.queued',
        chatId: req.chatId,
        localId: req.localId,
        message: req.message,
        queueSeq: queue.length,
        ownTurn: true,
      });
      return;
    }
    await this.runBranchTurns(req.chatId, req.branchId, req.message, req.localId, req.fork);
  }

  /** Own this branch's own serial pump: run one turn, then drain its own queue. */
  private async runBranchTurns(
    chatId: string,
    branchId: string,
    firstMessage: string,
    localId: string,
    fork?: ForkRun,
  ): Promise<void> {
    const key = this.branchKey(chatId, branchId);
    this.sideBranchRunning.add(key);
    this.emitState(chatId);
    // spec/14 § Side threads panel — the tab's status dot reads this branch's
    // own `running`, not just the chat's aggregate activity.
    this.emitBranches(chatId);
    try {
      await this.runBranchQuery(chatId, branchId, firstMessage, localId, fork);
      for (;;) {
        const next = this.sideBranchQueues.get(key)?.shift();
        if (!next) break;
        this.emit({ type: 'chat.dequeued', chatId, localId: next.localId, reason: 'running' });
        await this.runBranchQuery(chatId, branchId, next.message, next.localId);
      }
    } finally {
      this.sideBranchRunning.delete(key);
      this.sideBranchQueues.delete(key);
      this.sideBranchAborters.delete(key);
      this.emitState(chatId);
      this.emitBranches(chatId);
    }
  }

  /** Command text of each chat's Bash calls that have not returned, by callId. */
  private readonly runningBash = new Map<string, Map<string, string>>();

  private trackRunningBash(event: WireEvent): void {
    if (event.type === 'chat.tool_call' && event.tool === 'Bash') {
      const command = (event.args as { command?: unknown } | null)?.command;
      if (typeof command !== 'string') return;
      let calls = this.runningBash.get(event.chatId);
      if (!calls) {
        calls = new Map();
        this.runningBash.set(event.chatId, calls);
      }
      calls.set(event.callId, command);
      // Calls cut off by a stop never return a result; keep the map small.
      if (calls.size > 20) calls.delete(calls.keys().next().value!);
    } else if (event.type === 'chat.tool_result') {
      this.runningBash.get(event.chatId)?.delete(event.callId);
    }
  }

  /**
   * Cancel one running Bash call (`chat.tool_cancel_request`): SIGINT to what
   * that command started, leaving claude and the turn alone. Logged either
   * way, so "I pressed it and nothing happened" is answerable from the log.
   */
  async cancelToolCall(chatId: string, callId: string): Promise<void> {
    const command = this.runningBash.get(chatId)?.get(callId);
    const durable = this.opts.durableTurns;
    const agentPid = durable ? agentPidFor(durable, chatId) : undefined;
    if (command === undefined || agentPid === undefined) {
      this.opts.logger.warn(
        { chatId, callId, knownCall: command !== undefined, agentPid },
        'tool cancel: nothing to cancel (call not running, or no agent process recorded)',
      );
      return;
    }
    try {
      const pids = await cancelBashCall(agentPid, command);
      this.opts.logger.info({ chatId, callId, pids }, 'tool cancel: interrupted a Bash call');
    } catch (err) {
      this.opts.logger.warn({ chatId, callId, err: (err as Error).message }, 'tool cancel: failed');
    }
  }

  /**
   * Features follow declared capability (spec/02 § Provider adapters). True when
   * the chat's provider does not declare `capability`: the refusal has been said
   * to every surface as `capability_unsupported` and logged, and the caller does
   * nothing more. False when the provider declares it.
   */
  refuseUnlessCapable(chatId: string, capability: ProviderCapability): boolean {
    const model = this.chatState.get(chatId)?.model ?? this.opts.metaStore.read(chatId)?.model;
    if (modelHasCapability(model, capability)) return false;
    const refused = new CapabilityUnsupportedError(chatId, capability);
    this.emit({
      type: 'chat.error',
      chatId,
      error: { code: refused.code, message: refused.message },
      seq: OUT_OF_BAND_SEQ,
    });
    this.opts.logger.warn({ chatId, capability }, `refused: provider lacks ${capability}`);
    return true;
  }

  /** Stop a specific branch's running turn, or no-op if it has none. */
  stopBranch(chatId: string, branchId: string): void {
    const key = this.branchKey(chatId, branchId);
    this.sideBranchAborters.get(key)?.abort();
  }

  /**
   * Stop EVERY branch of this chat (spec/04 § Branching — "Archiving/stopping
   * the chat stops all its branches"). The active branch goes through the
   * ordinary `stopChat`; every other branch through `stopBranch`.
   */
  async stopAllBranches(chatId: string): Promise<void> {
    // Side branches are aborted first: `stopChat` waits for the active turn to
    // wind down, and a side turn must not keep running meanwhile (or for ever,
    // if that wait throws).
    const meta = this.opts.metaStore.read(chatId);
    for (const b of meta?.branches ?? []) {
      if (b.branchId !== meta?.activeBranchId) this.stopBranch(chatId, b.branchId);
    }
    // Before the abort, so the drain that follows it finds nothing from another
    // agent to start.
    this.dropQueuedMachineTurns(chatId);
    await this.stopChat(chatId);
  }

  /**
   * One turn on a side branch: resolve credentials, persist the user turn
   * onto the branch's OWN track, run the SDK, persist what comes back. NO
   * FALLBACK on a credential failure — the branch just stays idle, exactly
   * like the active branch's own turn does.
   */
  private async runBranchQuery(
    chatId: string,
    branchId: string,
    prompt: string,
    localId: string,
    fork?: ForkRun,
  ): Promise<void> {
    const key = this.branchKey(chatId, branchId);
    const state = this.chatState.get(chatId);
    if (!state) return;
    if (!this.sideBranchFirstMessage.has(key)) this.sideBranchFirstMessage.set(key, prompt);

    const abortController = new AbortController();
    this.sideBranchAborters.set(key, abortController);

    const oauth = await this.resolveOAuth(state.model);
    if (abortController.signal.aborted) {
      this.sideBranchAborters.delete(key);
      return;
    }
    if (!oauth.ok) {
      this.sideBranchAborters.delete(key);
      this.emit({
        type: 'host.unauthenticated',
        hostId: this.opts.hostId,
        backendId: harnessTraitsForModel(state.model).backendId,
        reason: oauth.reason,
      });
      return;
    }

    const turnId = randomUUID();
    const reminder = this.consumeBranchSendBacks(chatId, branchId);
    const composedPrompt = reminder + prompt;
    const userContent = persistedUserContent(composedPrompt) ?? '';
    this.emitNotes(chatId, extractNotes(composedPrompt));
    const userSeq = this.bumpSeq(chatId);
    const userEvent: ChatMessageEvent = {
      type: 'chat.message',
      chatId,
      role: 'user',
      content: userContent,
      seq: userSeq,
      localId,
      createdAt: this.opts.now(),
    };
    // The session this turn resumes: a fork's is the one its kept entry was
    // written in; otherwise the branch's own, or the chat's before the branch
    // has run.
    const branch = (this.opts.metaStore.read(chatId)?.branches ?? []).find(
      (b) => b.branchId === branchId,
    );
    const ownSession = branch?.sessionId;
    const sideResumeId =
      fork?.throughNativeId === null
        ? undefined
        : (fork?.fromSessionId ?? ownSession ?? state.sessionId);
    const sideIds = this.userTurnIds(chatId, sideResumeId, fork !== undefined);
    try {
      // The side branch's turn opens in the log like any other, so the server
      // sees it start as well as end (spec/12 § Chat status).
      this.chatLog.append(
        chatId,
        {
          k: 'turn.start',
          harness: this.harnessOf(chatId),
          model: state.model ?? null,
          origin: 'user',
          ...(branch0SessionId(this.opts.metaStore.read(chatId), branchId) !== undefined
            ? { sessionId: branch0SessionId(this.opts.metaStore.read(chatId), branchId)! }
            : {}),
        },
        { branchId, sync: true },
        turnId,
      );
      this.chatLog.append(
        chatId,
        { k: 'event', event: userEvent },
        { branchId, sync: true, ...(sideIds ? { nativeRef: sideIds.ref } : {}) },
        turnId,
      );
    } catch (err) {
      this.sideBranchAborters.delete(key);
      this.opts.logger.error(
        { chatId, branchId, err },
        'side branch: could not record its user turn',
      );
      return;
    }

    const mcpServer = this.opts.mcpServer
      ? {
          ...this.opts.mcpServer,
          env: {
            ...this.opts.mcpServer.env,
            PATCH_CHAT_ID: chatId,
            PATCH_BRANCH_ID: branchId,
          },
          args: mcpArgsOmitting(this.opts.mcpServer.args, state.model),
        }
      : undefined;
    const sideSession = await this.readySession(chatId, this.harnessOf(chatId), sideResumeId);
    const sdkOpts: SdkRunOptions = {
      prompt: composedPrompt,
      cwd: state.folder,
      resumeSessionId: sideResumeId,
      ...sideSession,
      ...(fork ? { fork } : {}),
      ...(sideIds ? { promptId: sideIds.promptId } : {}),
      ...(sideIds?.newSessionId !== undefined ? { newSessionId: sideIds.newSessionId } : {}),
      abortController,
      ...sdkCredential(oauth),
      ...(oauth.accountId ? { accountId: oauth.accountId } : {}),
      ...(mcpServer ? { mcpServer } : {}),
      ...(state.model !== undefined ? { model: state.model } : {}),
      ...(state.effort !== undefined ? { effort: state.effort } : {}),
      permissionMode: this.chatPermissionMode(chatId),
      disabledTools: this.effectiveDisabledTools(state.disabledTools),
      onReapRefused: (message: string) => this.announceReapRefused(chatId, message),
      onPermissionRequest: (req: {
        tool: string;
        args: Record<string, unknown>;
        description?: string;
        decisionReason?: string;
      }) =>
        this.requestPermission(
          chatId,
          req.tool,
          req.args,
          req.description,
          branchId,
          req.decisionReason,
        ),
      extraMcpServers: await this.shareMcp(
        this.opts.discoverMcpServers(state.folder),
        state.folder,
      ),
      ...(this.harnessConfig.patchMcpEnabled === false ? { patchMcpOff: true } : {}),
    };

    let newSessionId: string | undefined;
    let outcome: TurnOutcome;
    try {
      for await (const env of untilAborted(
        this.opts.sdkBackend.run(sdkOpts),
        abortController.signal,
        (env) => env.type === 'tool_result',
      )) {
        if (env.sessionId !== undefined) newSessionId = env.sessionId;
        const r = this.handleBranchEnvelope(chatId, branchId, turnId, env, newSessionId);
        if (r.sessionId !== undefined) newSessionId = r.sessionId;
      }
      outcome = abortController.signal.aborted ? 'stopped' : 'completed';
    } catch (err) {
      outcome = abortController.signal.aborted ? 'stopped' : 'failed';
      this.opts.logger.error({ chatId, branchId, err }, 'side branch turn failed');
    } finally {
      this.sideBranchAborters.delete(key);
    }

    if (newSessionId !== undefined) {
      this.opts.metaStore.update(chatId, (m) => ({
        ...m,
        branches: (m.branches ?? []).map((b) =>
          b.branchId === branchId ? { ...b, sessionId: newSessionId } : b,
        ),
        updatedAt: this.opts.now(),
      }));
    }
    try {
      this.chatLog.append(chatId, { k: 'turn.end', outcome }, { branchId, sync: true }, turnId);
    } catch (err) {
      this.opts.logger.error({ chatId, branchId, err }, 'side branch: could not close its turn');
    }
    this.emitState(chatId);
    try {
      this.mirrorSeqToMeta(chatId);
    } catch (err) {
      this.opts.logger.error(
        { chatId, branchId, err },
        'could not mirror seq to meta after a side branch turn',
      );
    }
    const anotherBranchStillRunning = [...this.sideBranchAborters.keys()].some((branchKey) =>
      branchKey.startsWith(`${chatId}:`),
    );
    if (!this.runs.has(chatId) && !anotherBranchStillRunning && !this.hasQueuedTurns(chatId)) {
      this.closeBrowserWork(chatId);
    }
    if (branch && !branch.name) this.maybeGenerateBranchName(chatId, branchId, prompt);
  }

  /**
   * Fold one SDK envelope into a side branch's OWN track. Deliberately
   * smaller than `handleEnvelopeInner`: logs what happened for later replay,
   * but does not broadcast it live (see § Parallel branches, above) and skips
   * everything the active branch's runner does that a side branch does not
   * need for step 1 (file-browser dirty tracking, plan-mode restore, context
   * ring). Permission envelopes (the mock backend's non-blocking trigger, the
   * only path that yields one here — a blocking `canUseTool` request arrives
   * via `onPermissionRequest` above instead) route through the same
   * `handlePermissionEnvelope` the active branch uses, branch-tagged.
   */
  private handleBranchEnvelope(
    chatId: string,
    branchId: string,
    turnId: string,
    env: SdkEnvelope,
    /** The session this envelope belongs to, for the entries' `nativeRef`. */
    sessionId: string | undefined,
  ): { sessionId?: string } {
    if (env.permission) {
      this.handlePermissionEnvelope(chatId, env, undefined, branchId);
      return { sessionId: env.sessionId };
    }
    // The provider's id rides on each entry, as on the active branch, so a
    // side thread can itself be branched from (spec/04 § Side threads).
    const nativeRef: NativeRef | undefined =
      env.nativeId !== undefined && sessionId
        ? { harness: this.harnessOf(chatId), sessionId, id: env.nativeId }
        : undefined;
    const append = (event: LoggedEvent): void => {
      try {
        this.chatLog.append(
          chatId,
          { k: 'event', event },
          { branchId, ...(nativeRef ? { nativeRef } : {}) },
          turnId,
        );
      } catch (err) {
        this.opts.logger.error({ chatId, branchId, err }, 'side branch: could not record an event');
      }
    };
    const lastTextKey = this.branchKey(chatId, branchId);
    switch (env.type) {
      case 'tool_use':
        if (env.tool) {
          append({
            type: 'chat.tool_call',
            chatId,
            tool: env.tool.name,
            args: env.tool.args,
            callId: env.tool.callId,
            seq: this.bumpSeq(chatId),
            startedAt: Date.now(),
          });
        }
        break;
      case 'tool_result':
        if (env.toolResult) {
          append({
            type: 'chat.tool_result',
            chatId,
            tool: env.toolResult.name,
            callId: env.toolResult.callId,
            result: env.toolResult.result,
            ...(env.toolResult.isError !== undefined ? { isError: env.toolResult.isError } : {}),
            seq: this.bumpSeq(chatId),
          });
        }
        break;
      case 'assistant':
      case 'user':
      case 'system':
        if (env.content) {
          if (env.type === 'assistant')
            this.sideBranchLastAssistantText.set(lastTextKey, env.content);
          const seq = this.bumpSeq(chatId);
          const msgEvent: ChatMessageEvent = {
            type: 'chat.message',
            chatId,
            role: env.type,
            content: env.content,
            seq,
            createdAt: this.opts.now(),
          };
          append(msgEvent);
        }
        break;
      case 'assistant_delta':
        if (env.content) {
          this.sideBranchLastAssistantText.set(
            lastTextKey,
            (this.sideBranchLastAssistantText.get(lastTextKey) ?? '') + env.content,
          );
        }
        break;
      case 'error':
        this.opts.logger.warn(
          { chatId, branchId, err: env.errorMessage },
          'side branch turn: SDK error envelope',
        );
        break;
      default:
        break;
    }
    return { sessionId: env.sessionId };
  }

  /** Same mechanism as a chat's own name (spec/04 § Name), scoped to one branch. */
  private maybeGenerateBranchName(chatId: string, branchId: string, firstMessage: string): void {
    const gen = this.opts.generateTitle;
    if (!gen) return;
    const state = this.chatState.get(chatId);
    if (!state) return;
    const folder = state.folder;
    void (async () => {
      try {
        const name = await gen({
          chatId,
          firstUserMessage: firstMessage,
          folder,
          ...(state.model !== undefined ? { chatModel: state.model } : {}),
        });
        if (name === null || name.trim() === '') return;
        const meta = this.opts.metaStore.read(chatId);
        const current = meta?.branches?.find((b) => b.branchId === branchId);
        // Only when still unnamed — a rename the user made in the meantime wins.
        if (!current || current.name) return;
        this.opts.metaStore.update(chatId, (m) => ({
          ...m,
          branches: (m.branches ?? []).map((b) => (b.branchId === branchId ? { ...b, name } : b)),
          updatedAt: this.opts.now(),
        }));
        this.emitBranches(chatId);
      } catch (err) {
        this.opts.logger.warn({ chatId, branchId, err }, 'branch name generation failed');
      }
    })();
  }

  /**
   * Surface → host rename of a side branch (spec/04 § Branching). NO
   * FALLBACK: an unknown branch is a `branch_not_found` error.
   */
  renameBranch(chatId: string, branchId: string, name: string): void {
    const meta = this.opts.metaStore.read(chatId);
    const branch = meta?.branches?.find((b) => b.branchId === branchId);
    if (!branch) {
      this.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'branch_not_found', message: `chat ${chatId} has no branch ${branchId}` },
        seq: OUT_OF_BAND_SEQ,
      });
      return;
    }
    const trimmed = name.trim();
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      branches: (m.branches ?? []).map((b) =>
        b.branchId === branchId ? { ...b, name: trimmed } : b,
      ),
      updatedAt: this.opts.now(),
    }));
    this.emitBranches(chatId);
  }

  /**
   * Record each note a turn carries as its own `chat.note` entry (spec/04 §
   * Notes to the agent), ahead of the message it went with. The text is what
   * the model was sent, unaltered. Each is registered under its canonical seq
   * so a later replay of the provider transcript lands on the same one.
   */
  private emitNotes(chatId: string, notes: NoteItem[]): void {
    for (const note of notes) {
      const ev: ChatNoteEvent = {
        type: 'chat.note',
        chatId,
        label: note.label,
        text: note.text,
        seq: this.bumpSeq(chatId),
        createdAt: this.opts.now(),
      };
      this.emit(ev);
    }
  }

  /**
   * Pull (and clear) whatever a side branch has sent back to THIS branch,
   * rendered as a leading note ("From <branch>") for the turn about to run on
   * it — recorded as its own `chat.note` entry (spec/04 § Notes to the agent).
   * Empty string when nothing is owed.
   */
  private consumeBranchSendBacks(chatId: string, branchId: string): string {
    const key = this.branchKey(chatId, branchId);
    const owed = this.pendingBranchSendBacks.get(key);
    if (!owed || owed.length === 0) return '';
    this.pendingBranchSendBacks.delete(key);
    const now = this.opts.now();
    return owed
      .map((sb) =>
        noteBlock(
          `From ${(sb.fromBranchName ?? 'a side branch').replace(/[\]\r\n]+/g, ' ')}`,
          `From ${sb.fromBranchName ?? 'a side branch'} (${spokenTime(sb.at, now, accountTimeZone())}): ${sb.summary}`,
        ),
      )
      .join('');
  }

  /**
   * Document editor (spec/14 § Document editor, step 1 of 3): pull (and
   * clear) every `.md` file this chat's surfaces have saved since the agent
   * last saw it, rendered as one leading note per file for
   * the turn about to run — the same mechanism `consumeBranchSendBacks` above
   * uses, so it shows up in the transcript as its own entry (principles.md). A file
   * saved back to EXACTLY what it already was (baseline === current) is not
   * reported — nothing actually changed for the agent to be told about.
   * Empty string when nothing is owed.
   */
  private consumeDocumentDiffs(chatId: string): string {
    const owed = this.pendingDocumentDiffs.get(chatId);
    if (!owed || owed.size === 0) return '';
    this.pendingDocumentDiffs.delete(chatId);
    const state = this.chatState.get(chatId);
    /* v8 ignore next -- defensive only: `owed` only has entries because `writeFile` resolved this exact chatId's state to record them, and a chat's state is never removed while the chat exists. */
    if (!state) return '';
    const root = state.folder;
    let out = '';
    for (const [relPath, { before }] of owed) {
      let after: string;
      try {
        after = readFileSync(join(root, relPath), 'utf8');
      } catch {
        // Deleted since the save that queued this diff — nothing left to show.
        continue;
      }
      if (after === before) continue;
      out += noteBlock(
        'Document edited',
        `The user edited ${relPath} since you last saw it. Diff:\n` +
          '```diff\n' +
          unifiedDiff(relPath, before, after) +
          '```',
      );
    }
    return out;
  }

  /**
   * spec/14 § Document editor — comments both ways, step 2 of 3: pull (and
   * clear) every comment/reply the user left on this chat's documents since
   * the agent last saw it, one note per comment naming the file and
   * thread so the agent can reply with `patch_doc_reply`. Same mechanism
   * `consumeDocumentDiffs` above uses.
   */
  private consumeDocComments(chatId: string): string {
    const owed = this.pendingDocComments.get(chatId);
    if (!owed || owed.length === 0) return '';
    this.pendingDocComments.delete(chatId);
    return owed
      .map((c) =>
        noteBlock(
          'New comment',
          `The user left a comment on ${c.path} (thread ${c.threadId}), anchored to: "${c.anchor}"\n` +
            `Comment: ${c.text}\n` +
            `Reply with patch_doc_reply({ path: ${JSON.stringify(c.path)}, threadId: ${JSON.stringify(c.threadId)}, text: ... }).`,
        ),
      )
      .join('');
  }

  /**
   * A side branch posts its conclusion back to its parent track (spec/04 §
   * Send back). Two halves, both from the SAME generated summary: a quiet
   * `From <branch name>:` row lands in the parent's track RIGHT NOW (visible
   * even if the parent's next turn is a long way off — principles.md § no
   * invisible injection), and the summary is ALSO queued to ride as a
   * note on the parent's next turn, so its agent reads it as
   * part of that turn's own context rather than having to notice the row.
   *
   * NO FALLBACK: a branch with no parent, or one that has already sent back,
   * refuses naming why. A summariser failure still records the attempt — the
   * row says the summary could not be generated rather than saying nothing.
   */
  async sendBackToParent(
    chatId: string,
    branchId: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const meta = this.opts.metaStore.read(chatId);
    const branch = meta?.branches?.find((b) => b.branchId === branchId);
    if (!branch) return { ok: false, error: `chat ${chatId} has no branch ${branchId}` };
    if (branch.parentBranchId === null) {
      return { ok: false, error: 'the root branch has no parent to send back to' };
    }
    if (branch.sentBack) {
      return { ok: false, error: 'this branch has already sent back to its parent' };
    }
    const state = this.chatState.get(chatId);
    if (!state) return { ok: false, error: `chat ${chatId} not found` };
    const parentBranchId = branch.parentBranchId;
    const key = this.branchKey(chatId, branchId);
    const firstMessage = this.sideBranchFirstMessage.get(key) ?? '';
    const lastAssistantText = this.sideBranchLastAssistantText.get(key) ?? '';

    let summary: string;
    const gen = this.opts.summarizeBranchSendBack;
    if (gen) {
      try {
        summary = await gen({
          chatId,
          branchId,
          folder: state.folder,
          firstMessage,
          lastAssistantText,
        });
      } catch (err) {
        summary = `(could not summarise: ${err instanceof Error ? err.message : String(err)})`;
      }
    } else {
      summary =
        lastAssistantText.trim() !== '' ? lastAssistantText.trim() : '(no conclusion recorded)';
    }

    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      branches: (m.branches ?? []).map((b) =>
        b.branchId === branchId ? { ...b, sentBack: true } : b,
      ),
      updatedAt: this.opts.now(),
    }));
    this.emitBranches(chatId);

    const fromBranchName = branch.name ?? null;
    const parentKey = this.branchKey(chatId, parentBranchId);
    const owed = this.pendingBranchSendBacks.get(parentKey) ?? [];
    owed.push({ fromBranchId: branchId, fromBranchName, summary, at: this.opts.now() });
    this.pendingBranchSendBacks.set(parentKey, owed);

    const seq = this.bumpSeq(chatId);
    const row: ChatMessageEvent = {
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `From ${fromBranchName ?? 'a side branch'}: ${summary}`,
      seq,
      createdAt: this.opts.now(),
      branchSendBack: { fromBranchId: branchId, fromBranchName },
    };
    try {
      this.chatLog.append(
        chatId,
        { k: 'event', event: row },
        { branchId: parentBranchId, sync: true },
      );
    } catch (err) {
      this.opts.logger.error({ chatId, branchId, err }, 'send back: could not record the row');
    }
    // Live-emit only when the parent IS the active branch — the chat's one
    // live view. A parent that is itself a side branch gets the row on its
    // own track's next replay, same as the rest of its content (§ Parallel
    // branches, above).
    if (parentBranchId === (meta?.activeBranchId ?? parentBranchId)) this.emit(row);
    return { ok: true };
  }

  /**
   * Status in the sidebar as a WHOLE (spec/04 § Branching — "working if any
   * branch is working, needs-you if any branch needs you"). The active
   * branch's own activity is the floor — unchanged from before branches could
   * run in parallel — raised by any OTHER branch currently running or
   * awaiting permission. `errored` never raises past what the active branch
   * itself reports: a side branch failing silently is not something the
   * sidebar escalates on its own.
   */
  private aggregateActivity(chatId: string): ChatActivity {
    const state = this.chatState.get(chatId);
    if (!state) return 'idle';
    // `awaiting-permission` outranks `running`: it is the more specific,
    // more actionable state (the single-branch model never shows both at
    // once for the same turn — a question always wins), so a side branch
    // blocked on one must not be masked by another branch merely running.
    const rank: Record<ChatActivity, number> = {
      'awaiting-permission': 3,
      running: 2,
      errored: 1,
      idle: 0,
    };
    let best = state.activity;
    const prefix = `${chatId}::`;
    for (const key of this.sideBranchRunning) {
      if (key.startsWith(prefix) && rank.running > rank[best]) best = 'running';
    }
    for (const ev of this.pendingPermissionEvents.values()) {
      if (ev.chatId === chatId && rank['awaiting-permission'] > rank[best]) {
        best = 'awaiting-permission';
      }
    }
    // A blocking browser hand-off stops the agent until the user finishes with
    // the tab: the same "waiting on you" as a permission, to the sidebar and
    // the notifier alike.
    if (this.browserHandoff_.isWaiting(chatId)) best = 'awaiting-permission';
    return best;
  }

  // -------------------------------------------------------------------------
  // Retiring the old copy of a chat a move before linked chats took over from
  // the server's copy (spec/04 § Moving to another host). Moves no longer copy
  // chats; a copy already owed its retire is still set aside when the server
  // asks. `chatMove.ts` does the files.

  private patchHome(): string {
    return dirname(dirname(dirname(this.opts.metaStore.pathFor('_'))));
  }

  private attachmentsDirFor(folder: string): string {
    return attachmentsDirFor(join(this.patchHome(), 'attachments'), folder);
  }

  private movePaths(): ChatMovePaths {
    const chatsRoot = dirname(dirname(this.opts.metaStore.pathFor('_')));
    const patchHome = this.patchHome();
    return { chatsRoot, movedRoot: join(patchHome, 'moved') };
  }

  /**
   * The chat lives on another host now: it stops being one of this host's.
   * Its directory is set aside, not deleted.
   */
  private retireMovedChat(chatId: string): string {
    if (!this.movingOut.has(chatId)) {
      throw new ChatMoveError('not_found', `chat ${chatId} is not being moved from this host`);
    }
    this.chatLog.close(chatId);
    const keptAt = setAsideMovedChat(chatId, this.movePaths(), this.opts.now());
    this.chatState.delete(chatId);
    this.hydratedFromDisk.delete(chatId);
    this.seenLocalIds.delete(chatId);
    this.movingOut.delete(chatId);
    this.opts.logger.info({ chatId, keptAt }, 'chat moved to another host; retired here');
    return keptAt;
  }

  /**
   * Another host has taken this chat over from the server's copy, so this one
   * was never asked to export it. Whatever is running for the chat here is
   * stopped, it takes no new turns, and its directory is set aside as in any
   * move. Works mid-turn: the takeover is the user's choice to leave.
   */
  async retireTakenOverChat(chatId: string): Promise<string> {
    if (!this.chatState.get(chatId)) {
      throw new ChatMoveError('not_found', `no chat ${chatId} on this host`);
    }
    if (isReservedSpecialThread(chatId)) {
      throw new ChatMoveError(
        'unsupported',
        'a special thread stays on the host that runs the Manager',
      );
    }
    this.movingOut.add(chatId);
    await this.stopAllWork(chatId);
    return this.retireMovedChat(chatId);
  }

  /** Chats left out of hydrate because their meta.json could not be read. */
  unreadableChats(): UnreadableChat[] {
    return this.opts.metaStore.unreadable();
  }

  /** Every chat id on this host, loaded or not, read from the directory listing alone. */
  allChatIds(): string[] {
    return this.opts.metaStore.ids();
  }

  /** The chats this host is holding in memory: those with live or owed work, and any opened since. */
  list(): ChatState[] {
    return this.chatState.list();
  }

  /**
   * Every chat on this host, loaded or not. A chat that is not loaded is read
   * from its meta for this call and not kept (spec/02 § Chat loading): a
   * listing or search over all chats must not load them all.
   */
  listAll(): ChatState[] {
    const out = new Map<string, ChatState>();
    for (const s of this.chatState.list()) out.set(s.chatId, s);
    for (const m of this.opts.metaStore.list()) {
      if (!out.has(m.chatId)) out.set(m.chatId, chatStateFromMeta(m));
    }
    return [...out.values()];
  }

  /**
   * `patch host clean` (spec/02-host.md ## CLI, spec/13 § Subcommands):
   * remove meta.json entries for chats Claude Code has lost. A chat is "lost"
   * when it captured a Claude session id (so it expects to RESUME from a
   * transcript) but that transcript JSONL no longer exists on disk — the
   * Agent SDK can never resume it, so the meta entry is dead weight. Chats
   * with no session id yet (freshly spawned, never queried) are NOT lost and
   * are left untouched; a running chat (in-flight aborter) is also skipped.
   *
   * NO FALLBACK: a chat is removed only when its loss is positively
   * established (session id present + transcript absent), never on a probe
   * error. Removal deletes the on-disk meta dir and the in-memory chat_state.
   * Returns the removed chatIds.
   */
  cleanStaleChats(): { removed: string[] } {
    const removed: string[] = [];
    for (const state of this.listAll()) {
      // Skip in-flight chats — a running query is by definition not lost.
      if (this.aborters.has(state.chatId)) continue;
      // A chat with no session id has never produced a transcript; it is a
      // fresh chat, not a lost one. Leave it.
      if (!state.sessionId) continue;
      // Lost iff the captured session's transcript is gone on disk.
      if (
        this.sessionProbe.hasSession({
          folder: state.folder,
          sessionId: state.sessionId,
          chatDir: this.chatDirFor(state.chatId),
        })
      )
        continue;

      // Delete the on-disk meta dir (meta.json + seq sidecar) and the
      // in-memory state. pathFor returns .../chats/<id>/meta.json; its parent
      // is the chat's meta dir.
      const metaDir = dirname(this.opts.metaStore.pathFor(state.chatId));
      this.chatLog.close(state.chatId);
      rmSync(metaDir, { recursive: true, force: true });
      this.chatState.delete(state.chatId);
      this.hydratedFromDisk.delete(state.chatId);
      removed.push(state.chatId);
      this.opts.logger.info(
        { chatId: state.chatId, folder: state.folder, sessionId: state.sessionId },
        'host clean: removed lost chat (transcript gone)',
      );
    }
    return { removed };
  }

  /**
   * Startup cleanup (`cleanupPeriodDays`): delete the logs of chats idle since
   * before `cutoff`, then sweep idle, clean, pushed worktrees of any location (shorter cutoff). Pinned chats, the
   * special threads and anything running (a turn, a watch, a delegate) stay.
   */
  async cleanupOldData(
    cutoff: number,
  ): Promise<{ chats: string[]; worktrees: WorktreeSweepResult }> {
    const special = new Set<string>(Object.values(SPECIAL_THREAD_IDS));
    const all = this.listAll();
    const chats: string[] = [];
    for (const state of all) {
      if (special.has(state.chatId) || state.pinned) continue;
      if (this.aborters.has(state.chatId)) continue;
      if (this.watch.count(state.chatId) > 0 || this.hasRunningDelegates(state.chatId)) continue;
      if (state.lastUpdated > cutoff) continue;
      const metaDir = dirname(this.opts.metaStore.pathFor(state.chatId));
      this.chatLog.close(state.chatId);
      rmSync(metaDir, { recursive: true, force: true });
      this.chatState.delete(state.chatId);
      this.hydratedFromDisk.delete(state.chatId);
      chats.push(state.chatId);
    }
    if (chats.length > 0)
      this.opts.logger.info({ count: chats.length }, 'cleanup: removed old chats');
    const gone = new Set(chats);
    const remaining = all.filter((s) => !gone.has(s.chatId));
    // Worktrees go on their own, shorter idle cutoff (never longer than the chat one).
    const wtCutoff = Math.max(cutoff, cutoffMs(Date.now(), WORKTREE_IDLE_DAYS));
    // A chat has not ended while it is running, watched, delegating or recently updated.
    const inUse = remaining
      .filter(
        (s) =>
          this.aborters.has(s.chatId) ||
          this.watch.count(s.chatId) > 0 ||
          this.hasRunningDelegates(s.chatId) ||
          s.lastUpdated > wtCutoff,
      )
      .map((s) => s.folder);
    const worktrees = await sweepAgentWorktrees({
      folders: remaining.map((s) => s.folder),
      inUse,
      cutoff: wtCutoff,
      logger: this.opts.logger,
    });
    return { chats, worktrees };
  }

  // -------------------------------------------------------------------------
  // Internal: run one SDK query for the chat. Emits wire events as they
  // arrive, persists nextSeq + sessionId after every emit.

  /** Subagents whose last update told the parent they are out of credit. */
  private readonly pausedDelegates = new Set<string>();

  /**
   * Run one turn. Starting a turn takes several steps after the chat has been
   * marked as running (the session is made ready, remote MCP tokens are read
   * from Secrets, the shared MCP pool is listened on) and any of them can
   * throw. A throw there must fail the turn in the chat and give the chat
   * back: left alone it keeps the abort handle registered and the turn open,
   * and every later message is refused as "already running" until the host
   * restarts.
   */
  private async runQuery(
    chatId: string,
    prompt: string,
    fork?: ForkRun,
    localId?: string,
    origin?: TurnOrigin,
    retryOfSeq?: number,
    jobTrigger?: boolean,
    hookTrigger?: HookTriggerInfo,
    goalTrigger?: GoalTriggerInfo,
  ): Promise<boolean> {
    const starting: TurnStartGuard = { held: false };
    try {
      return await this.runQueryFrom(
        starting,
        chatId,
        prompt,
        fork,
        localId,
        origin,
        retryOfSeq,
        jobTrigger,
        hookTrigger,
        goalTrigger,
      );
    } catch (err) {
      // Once the run itself owns the turn it cleans up after itself; so does a
      // throw from before anything was held (another turn's handle is not ours).
      if (!starting.held) throw err;
      starting.held = false;
      const reason = err instanceof Error ? err.message : String(err);
      this.opts.logger.error({ chatId, err }, 'a turn threw while starting');
      this.aborters.delete(chatId);
      this.runs.delete(chatId);
      this.runningTurn.delete(chatId);
      this.toolsInFlight.delete(chatId);
      this.persistPendingTurns(chatId);
      const turnOpen = this.chatLog.currentTurnId(chatId) !== undefined;
      const message = `The turn could not be started: ${reason}`;
      this.failPreflight(chatId, 'sdk_error', message);
      if (turnOpen) this.closeTurnInHistory(chatId, 'failed', { code: 'sdk_error', message });
      this.maybeSettleDelegate(chatId);
      // Still thrown: the pump ends here and settles whatever was queued behind
      // this turn (`runTurnsFrom`), as it does for any turn that throws.
      throw err;
    }
  }

  private async runQueryFrom(
    /** Set while this call holds the chat's turn state and no run owns it yet. */
    starting: TurnStartGuard,
    chatId: string,
    prompt: string,
    fork?: ForkRun,
    /** The surface's id for this turn, echoed on the persisted user message. */
    localId?: string,
    /** Who started this turn (spec/09 § Whose turn it was); absent means `user`. */
    origin?: TurnOrigin,
    /**
     * spec/12 § A turn is owed until it settles — the seq of the ORIGINAL user
     * message when this run is the host RE-SENDING a turn that already has a
     * bubble. Rides out on the user `chat.message` as `retryOfSeq`.
     */
    retryOfSeq?: number,
    /** {@link SendInputOptions.jobTrigger} — rides out on the user `chat.message` as `jobTrigger`. */
    jobTrigger?: boolean,
    /** {@link SendInputOptions.hookTrigger} — rides out on the user `chat.message` as `hookTrigger`. */
    hookTrigger?: HookTriggerInfo,
    /** {@link SendInputOptions.goalTrigger} — rides out on the user `chat.message` as `goalTrigger`. */
    goalTrigger?: GoalTriggerInfo,
  ): Promise<boolean> {
    // The bubble this whole run belongs to. On a re-send it is the anchor the
    // caller handed us; on a first attempt it is this run's own user message,
    // filled in below once that message has taken its seq. Everything that has
    // to name the turn later — the crash marker, the park, the retry ladder —
    // reads THIS, so every rung points at the original rather than at the rung
    // before it.
    // A turn already in the record that the provider never received is
    // delivered now under the entry it already has (`deliverDrawn`).
    const drawnKey = localId !== undefined ? `${chatId}\u0000${localId}` : undefined;
    const deliverDrawn = drawnKey !== undefined ? this.drawnDeliveries.get(drawnKey) : undefined;
    if (drawnKey !== undefined) this.drawnDeliveries.delete(drawnKey);
    let turnAnchorSeq: number | undefined = deliverDrawn ?? retryOfSeq;
    /* v8 ignore next 3 -- defensive invariant only: every path into runQuery (runTurnsFrom / drainQueue) is serialized behind the synchronous `pumping` add/check with no `await` in between, so a second runQuery for the same chatId can never observe an existing aborter. Unreachable via the public API. */
    if (this.aborters.has(chatId)) {
      throw new Error(`runQuery: chat ${chatId} is already running`);
    }
    const state = this.chatState.get(chatId);
    if (!state) throw new Error(`runQuery: unknown chatId ${chatId}`);
    // Whatever started this turn (not only `sendInput`: a retry, a resend, a
    // held or restart-resumed turn), a settled child that runs again is running
    // again — else this turn's final report is dropped as already delivered.
    this.rearmDelegate(chatId);

    // A chat on Patch's retired local-model loop keeps its history but cannot
    // continue (spec/02 § Provider adapters): say so, never run it elsewhere.
    const retired = retiredModelNotice(state.model);
    if (retired) {
      this.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'model_retired', message: retired.message },
        seq: OUT_OF_BAND_SEQ,
      });
      this.chatState.setActivity(chatId, 'idle');
      this.emitState(chatId);
      return false;
    }
    if (state.subagent?.userPaused) {
      // A turn is running again, whoever started it: no longer paused.
      this.setDelegatePaused(chatId, false);
      this.emitDelegateUpdate(state.subagent.parentChatId, chatId, state.subagent.label, 'running');
    } else if (state.subagent && this.pausedDelegates.has(chatId)) {
      this.emitDelegateUpdate(state.subagent.parentChatId, chatId, state.subagent.label, 'running');
    }

    // G2-d4: capture a one-line snippet of the FIRST user message as the chat's
    // durable `preview`. The sidebar uses it to give otherwise-unnamed rows —
    // especially archived ones, which are never opened and so carry no live
    // timeline — an individually distinguishing label even when several chats
    // share a folder basename. Captured once (never overwritten) and mirrored
    // to meta.json so it survives a host restart.
    if (state.preview === null) {
      const snippet = makePreviewSnippet(prompt);
      if (snippet !== null) {
        state.preview = snippet;
        this.opts.metaStore.update(chatId, (m) => ({
          ...m,
          preview: snippet,
          updatedAt: this.opts.now(),
        }));
        this.emitState(chatId);
      }
    }

    // spec/04 § Name: summarise the FIRST user message into a human title as
    // soon as it is accepted — before the turn itself runs, so a long-running
    // first turn never delays the title landing. Fire-and-forget.
    this.maybeGenerateTitle(chatId, prompt);

    // spec/06 § Bounded context — the Manager's session carries at most
    // its window of messages. Past that it starts a fresh session, and the
    // recent conversation goes in as a visible note on this turn.
    if (chatId === SPECIAL_THREAD_IDS.manager && !fork) {
      // A folder change waiting for the Manager to be idle lands first, so
      // this turn starts its fresh session in the new folder.
      this.applyManagerFolder();
      prompt = this.managerHandover(chatId) + prompt;
      // A fresh Manager session starts knowing every open chat; a later turn
      // reaches them with patch_list_open_chats. A roster that cannot be read
      // fails the turn rather than start the Manager believing it knows them all.
      if (!state.sessionId && this.opts.openChatsRoster) {
        prompt = noteBlock('Open chats', await this.opts.openChatsRoster()) + prompt;
      }
    }

    // A RESUME is any query on a chat restored from disk (pre-existing across
    // a host restart). A chat created live this process (spawn / special
    // thread bootstrap) is on its legitimate first turn — resume undefined is
    // correct there (spec/04 behaviour 3).
    const isResume = this.hydratedFromDisk.has(chatId);

    // F5 — validate the pinned folder still exists at RESUME time, mirroring
    // the spawn-time FolderNotFoundError check. A chat hydrated after the
    // folder was deleted must NOT hand a bad cwd to the SDK (spec/04 ## Resume,
    // NO FALLBACK). Mark errored and surface `folder_missing`.
    if (!existsSync(state.folder) || !statSync(state.folder).isDirectory()) {
      this.failPreflight(chatId, 'folder_missing', `chat folder no longer exists: ${state.folder}`);
      return false;
    }

    // The track this turn writes to must be the track meta calls active.
    // A fork flips `activeBranchId` the moment it is CALLED, so a turn that
    // keeps running on the old track while its fork never gets to run (a host
    // restart cut it off) writes every event to an inactive branch and the
    // surfaces' replay of the active one stops dead. A queued fork is the one
    // legitimate reason for the two to differ. NO FALLBACK: say so, loudly.
    if (!fork) {
      const activeBranch = this.opts.metaStore.read(chatId)?.activeBranchId;
      const writingTo = this.branchIdFor(chatId);
      const forkQueued = (this.turnQueues.get(chatId) ?? []).some((q) => q.fork !== undefined);
      const meta = this.opts.metaStore.read(chatId);
      const activeEntry = meta?.branches?.find((b) => b.branchId === activeBranch);
      const writingEntry = meta?.branches?.find((b) => b.branchId === writingTo);
      // A fork that was cut off before its turn ever ran leaves a phantom
      // active track: no session, nothing queued to run on it. Nothing can ever
      // land there, so abandon it and carry on on the track whose session this
      // turn resumes — otherwise every later message is refused forever.
      const phantom =
        activeEntry !== undefined &&
        (activeEntry.sessionId === undefined || activeEntry.sessionId.length === 0) &&
        writingEntry?.sessionId !== undefined &&
        writingEntry.sessionId.length > 0;
      if (activeBranch !== undefined && activeBranch !== writingTo && !forkQueued && phantom) {
        this.opts.logger.warn(
          { chatId, abandoned: activeBranch, resumed: writingTo },
          'active track is a fork that never ran; reactivating the track being resumed',
        );
        this.opts.metaStore.update(chatId, (m) => ({
          ...m,
          activeBranchId: writingTo,
          updatedAt: this.opts.now(),
        }));
        this.emitBranches(chatId);
        this.emitState(chatId);
      } else if (activeBranch !== undefined && activeBranch !== writingTo && !forkQueued) {
        this.failPreflight(
          chatId,
          'sdk_error',
          `history would be written to track ${writingTo} but the chat's active track is ${activeBranch}; refusing to write to an inactive track`,
        );
        return false;
      }
    }

    // F1 — a RESUME with no sessionId would silently start a brand-new
    // contextless session. Distinguish the legitimate first query of a
    // freshly-spawned chat (resume undefined is correct) from a resume of a
    // pre-existing/hydrated chat whose session id is missing/empty. The latter
    // is marked errored (spec/04 line 46, NO FALLBACK) — the next user action
    // can explicitly start fresh.
    //
    // A chat that was hydrated from disk but has never emitted a single event
    // (`nextSeq === 0`) has never had a turn — it lost no context, so its first
    // query is a legitimate fresh start (resume undefined is correct). This is
    // the normal case for special threads (Manager/Speakers): they are
    // bootstrapped into meta.json on first boot, persist across host
    // restarts, and may receive their very first user turn only after a
    // restart. Guarding those with `claude_session_missing` would make the
    // first turn of every special thread permanently impossible. We only treat
    // a missing session as an error when the chat HAS produced events before
    // (nextSeq > 0) and therefore genuinely lost a session it once had.
    const hasPriorTurns = state.nextSeq > 0;
    // A chat already in `errored` status with no session id had its session
    // CLEARED by the invalid-session path (spec/04 line 46) — its transcript
    // is provably gone. A subsequent user turn is a deliberate RECOVERY, and
    // the spec promises it "starts fresh". So do NOT apply the resume-only
    // guard to it: that guard exists to catch a chat that silently lost a
    // session it should still have (crash), not one we already determined is
    // unrecoverable and cleared. Without this carve-out a lost-session chat
    // (e.g. a special thread whose transcript was pruned) deadlocks forever.
    const wasClearedForRecovery = state.status === 'errored';
    if (
      isResume &&
      hasPriorTurns &&
      !wasClearedForRecovery &&
      (state.sessionId === undefined || state.sessionId === '')
    ) {
      // No provider session to resume. That is NOT lost work: the chat's own
      // history is Patch's, in ~/.patch/chats/<id>, and a turn killed mid-flight
      // is held in `pendingTurns`. The Claude session is a pointer into the
      // provider's context cache — useful, and not the record.
      //
      // So start one and get on with it. Refusing meant the chat sat `errored`
      // until a person re-sent the message, which is no recovery at all for an
      // unattended chat: a job's `continue` action resolves to the same durable
      // chat on every fire, so the refusal was permanent and the work was never
      // done. Nothing is written into the transcript about it — there is
      // nothing a reader needs to act on, and a chat is not the place for
      // plumbing notices.
      this.opts.logger.info(
        { chatId, priorSeq: state.nextSeq },
        'no provider session to resume; rebuilding one from the chat log',
      );
    }

    // F1 — orphaned resume id against the REAL SDK. The real Claude Agent SDK
    // `query({ resume })` HANGS indefinitely (no first message, no result, no
    // error — observed as "starting SDK query (resume)" with zero completions)
    // when the resume session id has no transcript JSONL on disk. This happens
    // when `sessionId` was persisted by a prior MOCK run (which writes
    // `mock-session-*.jsonl`, never `<sessionId>.jsonl`) or the transcript was
    // pruned. The mock backend resumes fine without the file, so we only apply
    // this for the real backend. Per spec/04 ## Resume, a session we provably
    // cannot resume is treated as session-lost: clear it and start fresh on
    // this turn rather than hanging forever (NO FALLBACK to a phantom resume).
    if (
      isResume &&
      this.opts.sdkBackendKind === 'real' &&
      typeof state.sessionId === 'string' &&
      state.sessionId.length > 0 &&
      !this.sessionProbe.hasSession({
        folder: state.folder,
        sessionId: state.sessionId,
        chatDir: this.chatDirFor(chatId),
      })
    ) {
      this.opts.logger.warn(
        { chatId, orphanedSessionId: state.sessionId, folder: state.folder },
        'resume session id has no transcript on disk (mock-origin or pruned); ' +
          'the session is gone, so this turn starts a fresh one',
      );
      this.endSessionMemory(chatId, 'its session is no longer on this host');
    }

    // Register the abort controller BEFORE the first await (the session load
    // below, then the OAuth gate, which may await a token refresh) so a
    // `stopChat` issued in the window between sendInput and the SDK call still
    // aborts the in-flight query. Without this, a stop landing during either
    // would find no aborter and silently no-op, and the turn would run on.
    const abortController = new AbortController();
    this.aborters.set(chatId, abortController);
    starting.held = true;

    // macOS holds the first read of ~/Documents, ~/Desktop and ~/Downloads until
    // the user answers a privacy prompt. Say so now rather than leave the chat
    // on its typing dots; the next message re-checks.
    // AFTER the abort controller is registered: this is the turn's first
    // await, and it can last seconds (the probe waits on the prompt). Run
    // before the registration, a Stop pressed meanwhile found nothing to stop
    // and the turn ran on, and the chat had "no running work" to snooze on.
    // Only macOS can hold the read; skipping the await elsewhere keeps the
    // preflight's timing unchanged. A stop during the probe wins over its
    // advice, and is honoured at the aborted check below.
    const folderAdvice =
      process.platform === 'darwin' ? await checkChatFolderAccess(state.folder) : null;
    if (folderAdvice !== null && !abortController.signal.aborted) {
      this.aborters.delete(chatId);
      this.failPreflight(chatId, 'sdk_error', folderAdvice);
      return false;
    }

    // A turn never starts while the host is in a dark wake: it would die when
    // the host drops back to sleep. Before the credential is read, so a long
    // wait never runs on a stale token; a stop during the wait lands on the
    // aborted check below.
    if (this.opts.sleepWatch?.isFullyAwake() === false) {
      await this.holdUntilFullyAwake(chatId, this.opts.sleepWatch, abortController.signal);
    }

    // OAuth gate (spec/10-auth.md): re-read the credential BEFORE the SDK query,
    // self-refreshing an expiring token (see makeResolveOAuth). Missing/expired
    // and unrefreshable → emit `host.unauthenticated`, refuse the query. NO
    // FALLBACK to an API key. The chat stays idle (not errored): once the user
    // runs `claude login` the next message just works. The account is the
    // host's business, not the chat's: this resolves the stored keys in order
    // and takes the first with credit (spec/10 § Backend credentials).
    const credential = await this.resolveOAuth(state.model, {
      chatId,
      ...(state.preferredAccountId !== undefined
        ? { preferredAccountId: state.preferredAccountId }
        : {}),
      // The key the live session sits on: moving off it throws the session away.
      ...(state.sessionId !== undefined && state.sessionAccountId !== undefined
        ? { sessionAccountId: state.sessionAccountId }
        : {}),
      ...(this.anyAccountChats.has(chatId) ? { anyAccount: true } : {}),
    });
    // spec/10 § Spending caps — the turn would start on an account at a cap
    // Patch enforces. It does not start: no model is asked and nothing is
    // spent. It meets the limit below exactly as if the provider had refused
    // it, so it pauses until the reset or moves on as the limit behaviour says.
    const refusedAtLimit =
      !credential.ok && credential.limit !== undefined
        ? { ...credential.limit, reason: credential.reason }
        : undefined;
    const oauth: OAuthCheckResult =
      refusedAtLimit !== undefined
        ? { ok: true, accessToken: '', accountId: refusedAtLimit.accountId }
        : credential;
    // Which key this turn is actually spending, for as long as it runs. Not a
    // preference and never persisted — it is re-decided next turn — but a
    // failure has to name the key that spent, or a host whose first key is out
    // marks the wrong one and never learns.
    if (oauth.ok) {
      const previous = this.runningOnAccount.get(chatId);
      // A reattached turn is still running on the account it was started on,
      // whatever the host resolves to now: a refusal has to be blamed there.
      const carriedOn =
        this.durableAttach.has(chatId) && this.durableAttach.get(chatId)?.localId === localId
          ? this.durableAccount.get(chatId)
          : undefined;
      this.durableAccount.delete(chatId);
      if (carriedOn !== undefined) this.runningOnAccount.set(chatId, carriedOn);
      else if (oauth.accountId === undefined) this.runningOnAccount.delete(chatId);
      else this.runningOnAccount.set(chatId, oauth.accountId);
      if (
        carriedOn === undefined &&
        refusedAtLimit === undefined &&
        previous !== undefined &&
        oauth.accountId !== undefined &&
        previous !== oauth.accountId
      ) {
        this.sayAccountSwitch(chatId, state.model, previous, oauth.accountId);
      }
    }
    // A stop that landed during OAuth resolution is a clean user-stop, not an
    // auth failure: honour the abort and emit chat.stopped (stopChat already
    // queued the event path via the aborter).
    if (abortController.signal.aborted) {
      this.aborters.delete(chatId);
      // Same rule as the aborted branch in the catch below: a stop that landed
      // with turns still queued (a promote fired while this turn was still
      // resolving its credential) is mid-drain, not the end of it. Hold
      // `running` so the drain reports one settle at its true end.
      if (this.hasQueuedTurns(chatId)) return false;
      this.chatState.setActivity(chatId, 'idle');
      this.emitState(chatId);
      return false;
    }
    if (!oauth.ok && oauth.code !== undefined) {
      // Refused for a reason that is not a sign-in (no account may run it, or
      // its account is on another host): said in the chat in those words.
      this.aborters.delete(chatId);
      this.opts.logger.warn({ chatId, reason: oauth.reason }, 'runQuery refused');
      const refusal = { code: oauth.code, message: oauth.reason };
      this.emit({ type: 'chat.error', chatId, error: refusal, seq: OUT_OF_BAND_SEQ });
      this.recordRefusedTurn(chatId, refusal);
      this.chatState.setActivity(chatId, 'idle');
      this.emitState(chatId);
      return false;
    }
    if (!oauth.ok) {
      this.aborters.delete(chatId);
      this.emit({
        type: 'host.unauthenticated',
        hostId: this.opts.hostId,
        backendId: harnessTraitsForModel(state.model).backendId,
        reason: oauth.reason,
      });
      this.opts.logger.error(
        { chatId, reason: oauth.reason },
        'runQuery refused: no credential for this provider (NO API-key fallback)',
      );
      // SAY SO IN THE CHAT. `host.unauthenticated` tells Settings, and the
      // activity going idle tells the composer it may type again — but the turn
      // itself simply vanished: the message sat there with no reply and no
      // reason, which reads as the app being broken rather than as a credential
      // that needs renewing. A refused turn is an outcome, not a non-event.
      this.emit({
        type: 'chat.error',
        chatId,
        error: {
          code: ChatErrorCode.parse(
            providerDescriptor(harnessOfModel(state.model)).loginRequiredCode,
          ),
          message: harnessTraitsForModel(state.model).signedOutMessage(
            this.opts.hostId,
            oauth.reason,
          ),
        },
        seq: OUT_OF_BAND_SEQ,
      });
      this.recordRefusedTurn(chatId, {
        code: ChatErrorCode.parse(
          providerDescriptor(harnessOfModel(state.model)).loginRequiredCode,
        ),
        message: harnessTraitsForModel(state.model).signedOutMessage(
          this.opts.hostId,
          oauth.reason,
        ),
      });
      this.chatState.setActivity(chatId, 'idle');
      this.emitState(chatId);
      return false;
    }

    // A turn on another account than the one its session was made on resumes
    // the same session: the provider's own resume carries it across accounts
    // (spec/10 § Limits — continue on another account). Patch does not rebuild
    // or replace it; only the prompt cache is the old account's.
    if (
      state.sessionId !== undefined &&
      state.sessionAccountId !== undefined &&
      oauth.accountId !== undefined &&
      state.sessionAccountId !== oauth.accountId
    ) {
      this.opts.logger.info(
        { chatId, sessionId: state.sessionId, runningOn: oauth.accountId },
        'account changed — resuming the same provider session on the new account',
      );
    }

    // Clear any pending rate-limit auto-resume timer: a new turn starting (either
    // the auto-retry firing, or the user sending manually before it fires) means
    // the chat is back in play — we don't want to double-retry.
    const rlTimer = this.rateLimitTimers.get(chatId);
    if (rlTimer) {
      clearTimeout(rlTimer);
      this.rateLimitTimers.delete(chatId);
    }
    this.rateLimitResumingAt.delete(chatId);
    this.limitBlocks.delete(chatId);
    this.clearLimitWait(chatId);
    this.resumeKindMap.delete(chatId);
    this.rateLimitPendingTurns.delete(chatId);

    // spec/09 § Whose turn it was. Stamped as the turn goes running and left
    // standing when it settles, because the frame the server acts on is the
    // running → idle edge — it needs to know whose turn just ENDED, not who is
    // about to start the next one.
    state.turnOrigin = origin ?? 'user';
    if (state.turnOrigin === 'user') this.drainHadUserTurn.add(chatId);
    if (state.turnOrigin === 'user' && !jobTrigger && !hookTrigger) this.personTurns.add(chatId);
    else this.personTurns.delete(chatId);
    // A job/hook-fired turn has no one at the other end even though its
    // origin is `user`; requestPermission denies auto-mode Bash escalations on
    // it instead of parking the turn on a card. Cleared if a person's message
    // is delivered into the turn (see below). A goal-fired turn is NOT here: a
    // goal is set by a person in a chat they are usually watching, so it is
    // tracked apart and only denied when the chat is hidden.
    if (jobTrigger || hookTrigger) this.unattendedTurns.add(chatId);
    else this.unattendedTurns.delete(chatId);
    if (goalTrigger) this.goalTurns.add(chatId);
    else this.goalTurns.delete(chatId);
    // spec/09 § A turn the user stopped. A stop belongs to the turn it killed,
    // so the flag is cleared here rather than when the stop settles: a chat
    // that is stopped and then given a fresh turn announces that turn's real
    // completion like any other, and a promoted turn that starts because the
    // one before it was stopped is a completion in its own right too.
    state.turnStopped = false;
    state.turnRetrying = false;
    // spec/09 § What the message says. The closing text describes ONE settled
    // turn, so it is cleared here for the same reason `turnStopped` is: without
    // this, a turn that ends on a tool call — or that is stopped, or that dies
    // in the SDK ladder — would settle still carrying the PREVIOUS turn's words,
    // and the doorbell would announce work that had already been announced.
    state.turnSummary = null;
    // `lastMessages` is a rolling window across turns, not this turn's
    // transcript, so "the last assistant message" is only THIS turn's if it is
    // newer than everything that was already there. Remembered here rather than
    // counted at the end, because a turn that says nothing at all leaves the
    // previous turn's reply sitting at the end of the window looking exactly
    // like a fresh one.
    const assistantSeqBeforeTurn = lastAssistantMessage(state)?.seq ?? -1;

    // The re-run (if any) has begun: from here activity itself says it is working.
    this.failoverRerunPending.delete(chatId);
    this.clearInterrupted(chatId);
    this.chatState.setActivity(chatId, 'running');
    // A turn is starting, so a goal held by an earlier stop is live again.
    if (
      state.goalProgress?.pausedByStop ||
      state.goalProgress?.waitingOnUser ||
      state.goalProgress?.waitingOnOthers
    ) {
      // The goal's "waiting on you" question is answered once the goal runs
      // again, so the declared question it raised must not outlive the hold.
      if (state.goalProgress.waitingOnUser && state.declaredStatus?.kind === 'question') {
        state.declaredStatus = null;
        state.statusKind = null;
        state.statusSummary = null;
        this.opts.metaStore.update(chatId, (m) => ({
          ...m,
          declaredStatus: null,
          updatedAt: m.updatedAt,
        }));
      }
      state.goalProgress = {
        ...state.goalProgress,
        pausedByStop: false,
        waitingOnUser: false,
        waitingOnOthers: false,
      };
    }
    this.cancelGoalHoldTimer(chatId);
    this.emitState(chatId);
    this.resumeSnoozeAfterAnswer(chatId);

    // Record the turn as in-flight BEFORE the SDK is asked to run it. Everything
    // above this line is a preflight that either ran to completion or refused
    // loudly; from here on the turn can be killed halfway through with no trace,
    // and this is the trace. Cleared in the `finally` below, so it only survives
    // a host that never got to run one — which is every deploy.
    this.resumeOwed.delete(chatId);
    this.runningTurn.set(chatId, {
      message: prompt,
      ...(localId !== undefined ? { localId } : {}),
      ...(fork ? { fork: { throughNativeId: fork.throughNativeId } } : {}),
      // Persisted with the turn so a restart re-sends it as what it was — a
      // wake tick killed mid-turn must not come back as a user turn.
      ...(origin ? { origin } : {}),
      // spec/12 — an attempt that dies here is still an attempt at the ORIGINAL
      // turn, so the anchor rides on the crash marker too. Absent on a first
      // attempt until its `chat.message` lands (see the re-persist below).
      ...(turnAnchorSeq !== undefined ? { retryOfSeq: turnAnchorSeq } : {}),
      // Persisted with the turn for the same reason `origin` is — a restart
      // must not resume a job's fire as a plain user bubble just because it
      // happened to die mid-turn (spec/14 § Job trigger turn).
      ...(jobTrigger ? { jobTrigger } : {}),
    });
    this.persistPendingTurns(chatId);

    // The user turn is a `chat.message` like any other (spec/03 § Session
    // events: `{chatId, role, content, seq}`), so it is emitted HERE, live, at
    // its own canonical seq — the same slot it occupies in the server's record
    // and in `GET /api/chats/:id/history`.
    //
    // It has to be. Claude Code persists the prompt as a user turn, so replay
    // reconstructs it; if it never took a canonical seq live, the live and
    // persisted numbering drift by one per turn, and a surface reconnecting
    // with `fromSeq = <highest seq it saw>` gets the assistant reply it has
    // already rendered handed back to it at a higher number (spec/12 §
    // Replay vs history cursors — `fromSeq` is exclusive precisely so that
    // cannot happen). Emitting it also means a SECOND surface watching this
    // chat sees the message as it is sent rather than only after a reload.
    //
    // Content is what the transcript will yield for the same turn — internal
    // wrappers stripped (`persistedUserContent`), attachment block lifted into
    // structured refs (`hydrateReplayAttachments`) — so the live event and its
    // persisted twin share ONE identity and therefore one seq. The index entry
    // is written against the PERSISTED text (the block still inline), which is
    // the form the transcript reader will key on.
    // Emitted after every preflight gate above: a turn that never reaches the
    // SDK never lands in the transcript, so it must not consume a seq either.
    // spec/04 § History — the turn opens in the chat's own history log before
    // anything it produces is written there.
    const turnId = randomUUID();
    const turnStartedAt = this.opts.now();
    let turnOutcome: TurnOutcome = 'failed';
    let turnError: { code: ChatErrorCode; message: string } | undefined;
    /** The turn ended on a limit and is owed: said on its end as a fact (`chat.turn_ended.limit`). */
    let turnLimit: TurnLimit | undefined;
    this.branchIds.delete(chatId);
    // This turn opens a new track (fork/side thread): it is that track's OWN
    // inaugural turn, so it belongs to `activeBranchId` directly — `forkChat`/
    // `sideChat` already made it active — never to `branchIdFor`'s
    // session-matching fallback, which would find the PARENT's branch instead
    // (the new branch has no session of its own yet; the parent's still does,
    // since this turn resumes the parent's session under the hood).
    this.turnBranches.set(
      chatId,
      fork
        ? (this.opts.metaStore.read(chatId)?.activeBranchId ?? `${chatId}-b0`)
        : this.branchIdFor(chatId),
    );
    if (fork) this.runningForks.set(chatId, fork);
    this.chatLog.beginTurn(chatId, turnId);
    try {
      this.logRecord(chatId, {
        k: 'turn.start',
        harness: this.harnessOf(chatId),
        model: state.model ?? null,
        ...(state.sessionId ? { sessionId: state.sessionId } : {}),
        origin: origin ?? 'user',
        ...(localId !== undefined ? { localId } : {}),
        ...(retryOfSeq !== undefined ? { retryOfSeq } : {}),
      });
    } catch (err) {
      if (!(err instanceof HistoryWriteError)) throw err;
      this.abandonTurnOnHistoryFailure(chatId, err);
      return false;
    }
    const userContent = persistedUserContent(prompt);
    // The persisted user turn's OWN seq — captured here so a later failure
    // (either branch below) can attach itself to this exact message. Not
    // `localId`: the surface reconciles and drops its optimistic localId the
    // moment this chat.message lands, which is BEFORE the SDK query below
    // even starts, so by the time a failure can occur the localId is already
    // gone from the client's copy of this entry. The seq survives that
    // reconciliation (spec/12), so it is the only identity that still works.
    let userMessageSeq: number | undefined;
    // spec/04 § Handoff budget — a retried provider switch delivers the message
    // already in the log; it does not append a second copy of it.
    // spec/02 § Turns outlive the host — a reattached turn is the SAME turn
    // still running, so its prompt already has a bubble: nothing is re-recorded.
    const reattachesDrawnTurn =
      retryOfSeq !== undefined &&
      this.durableAttach.has(chatId) &&
      this.durableAttach.get(chatId)?.localId === localId;
    // Already drawn, never received: delivered now, recorded once.
    const deliversDrawnTurn = !reattachesDrawnTurn && deliverDrawn !== undefined;
    // The session this turn resumes: a fork's is the one its kept entry was
    // written in; otherwise the chat's own, unless another provider made it
    // (that one is ended below and the turn starts fresh).
    const ownSession =
      state.sessionId !== undefined &&
      harnessOfSessionId(state.sessionId) === this.harnessOf(chatId)
        ? state.sessionId
        : undefined;
    const turnResumeId =
      fork?.throughNativeId === null ? undefined : (fork?.fromSessionId ?? ownSession);
    // A drawn turn being reattached already has its message and ids.
    const turnIds =
      reattachesDrawnTurn || deliversDrawnTurn
        ? undefined
        : this.userTurnIds(chatId, turnResumeId, fork !== undefined);
    if (reattachesDrawnTurn) {
      userMessageSeq = retryOfSeq;
    } else if (deliversDrawnTurn) {
      userMessageSeq = deliverDrawn;
      if (localId !== undefined) this.opts.onDrawnTurnStarted?.(chatId, localId);
    } else if (userContent !== null) {
      // spec/04 § Notes to the agent — each note this turn carries is its own
      // entry, ahead of the message it went with.
      this.emitNotes(chatId, extractNotes(prompt));
      const raw: ChatMessageEvent = {
        type: 'chat.message',
        chatId,
        role: 'user',
        content: userContent,
        seq: this.bumpSeq(chatId),
        createdAt: this.opts.now(),
        // Echo the surface's id so it reconciles its optimistic bubble with
        // this persisted copy instead of rendering the turn twice.
        ...(localId !== undefined ? { localId } : {}),
        // spec/12 § A turn is owed until it settles — this attempt is a RE-SEND
        // of a turn already drawn, so it NAMES the bubble it belongs to instead
        // of asking every surface for one of its own.
        ...(retryOfSeq !== undefined ? { retryOfSeq } : {}),
        // spec/08 § Action, spec/14 § Job trigger turn — a job's fire, not the user
        // typing, whichever turn of the chat this is.
        ...(jobTrigger ? { jobTrigger } : {}),
        // spec/20-hooks.md § On the agent's response — this turn IS a hook
        // block's resubmit, or carries a deferred advise note (or both are
        // absent, the ordinary case).
        ...(hookTrigger ? { hookTrigger } : {}),
        // spec/04 § Goals — this turn IS a goal's `not_met` resubmit.
        ...(goalTrigger ? { goalTrigger } : {}),
        // spec/09 § Whose turn it was, spec/06 § patch_activity — the host
        // started this turn itself (self-wake, a finished-chats delivery, a delegate
        // relay, the todo list advancing), not a person. Never 'user', which
        // is the default and so omitted.
        ...(origin === 'machine' ? { origin } : {}),
      };
      userMessageSeq = raw.seq;
      const [hydrated] = this.hydrateReplayAttachments(chatId, [raw]);
      // The message is recorded under the id the provider will keep it under.
      if (turnIds) this.envelopeRefs.set(chatId, turnIds.ref);
      try {
        this.emit(hydrated as ChatMessageEvent);
      } catch (err) {
        if (!(err instanceof HistoryWriteError)) throw err;
        this.abandonTurnOnHistoryFailure(chatId, err);
        return false;
      } finally {
        if (turnIds) this.envelopeRefs.delete(chatId);
      }
      if (retryOfSeq === undefined) {
        // FIRST attempt: the turn now HAS a bubble, so from here on it can be
        // named. Re-persist the crash marker with it, or a host killed after
        // this point resumes the turn with no anchor and draws a second bubble
        // — which is exactly the duplicate this whole field exists to stop.
        turnAnchorSeq = raw.seq;
        const running = this.runningTurn.get(chatId);
        if (running !== undefined) {
          this.runningTurn.set(chatId, { ...running, retryOfSeq: raw.seq });
          this.persistPendingTurns(chatId);
        }
      }
    }

    // Per-query MCP child env: bake PATCH_CHAT_ID in here, NOT at host
    // boot, because the chatId is per-query. patch-tools-server.ts hard-fails
    // (NO FALLBACK) when PATCH_CHAT_ID is missing, so a missed injection
    // 100% breaks every Claude SDK query. Group 10 BLOCKER A.2.
    const mcpServer = this.opts.mcpServer
      ? {
          ...this.opts.mcpServer,
          env: {
            ...this.opts.mcpServer.env,
            PATCH_CHAT_ID: chatId,
          },
          args: mcpArgsOmitting(this.opts.mcpServer.args, state.model),
        }
      : undefined;
    // The mode the turn runs under: the chat's own, stamped when it was created
    // and changed only from within the chat (spec/02 § Permission mode) — then
    // resolved against what this chat's MODEL can actually do.
    //
    // `auto` needs a model that supports it, and Claude Code does not refuse the
    // combination: it substitutes `default` and says nothing, so an unattended
    // chat quietly starts asking a human to approve every tool call. Resolving
    // it here makes the degrade patch's own decision, announced once in the chat
    // rather than discovered from the outside. The `init` check in sdkBackend
    // stays as the backstop for anything this table gets wrong.
    const configuredMode = this.chatPermissionMode(chatId);
    const resolved =
      state.model === undefined || !harnessTraitsForModel(state.model).resolvesPermissionModeByModel
        ? { mode: configuredMode }
        : resolvePermissionModeForModel(configuredMode, state.model);
    // `auto` is a model classifier judging every tool call, which on an API-key
    // account is billed usage Tom never chose. Patch must not run it there on
    // its own: the turn runs on `default` and the chat says so.
    const apiKeyBlocksAuto =
      resolved.mode === 'auto' &&
      state.model !== undefined &&
      harnessTraitsForModel(state.model).resolvesPermissionModeByModel &&
      isAnthropicApiKey(oauth.accessToken);
    const permissionMode: SdkPermissionMode = apiKeyBlocksAuto ? 'default' : resolved.mode;
    if (apiKeyBlocksAuto) {
      this.announcePermissionModeDegrade(chatId, 'auto', 'default', state.model, 'apiKey');
    } else if (resolved.degradedFrom !== undefined) {
      this.announcePermissionModeDegrade(
        chatId,
        resolved.degradedFrom,
        permissionMode,
        state.model,
      );
    }
    const targetHarness = this.harnessOf(chatId);
    if (chatId === SPECIAL_THREAD_IDS.manager && !modelHasCapability(state.model, 'systemPrompt')) {
      this.noteManagerPromptNotApplied(chatId, state.model);
    }
    // A session made by another provider cannot be resumed here: a chat whose
    // model was switched in place before linked chats (or a special thread
    // that has just changed provider) starts a fresh session. Patch never
    // carries one provider's session into another's (spec/04 § Provider switches).
    const sessionHarness: HarnessId | undefined = harnessOfSessionId(state.sessionId);
    if (sessionHarness !== undefined && sessionHarness !== targetHarness && !fork) {
      this.endSessionMemory(chatId, 'it was made by another provider');
    }
    const resumeId: string | undefined =
      fork?.throughNativeId === null
        ? // Editing the FIRST message: the shared prefix is empty, so there is
          // nothing to resume. Resuming the parent would carry the original
          // message and everything after it into the new track.
          undefined
        : (fork?.fromSessionId ?? state.sessionId);
    // The provider makes the session ready for the turn in its own way (spec/02
    // § Provider adapters); Patch never edits or reads it for display.
    const session = await this.readySession(chatId, targetHarness, resumeId);
    const sdkPrompt = prompt;
    // Continuing the provider's own saved session is the resume capability
    // (spec/02 § Provider adapters): refused, never replaced with a fresh one.
    if (resumeId !== undefined && !modelHasCapability(state.model, 'resume')) {
      throw new CapabilityUnsupportedError(chatId, 'resume');
    }
    const sdkOpts: SdkRunOptions = {
      prompt: sdkPrompt,
      cwd: state.folder,
      // Keys the persistent warm-session map (PATCH_PERSISTENT_SESSIONS=1);
      // ignored by the one-shot default path.
      chatId,
      resumeSessionId: resumeId,
      ...session,
      // spec/04 § Branching — this turn opens a new TRACK: resume the parent
      // session only up to the shared prefix and land the turn in a fresh
      // session, leaving the parent transcript intact.
      ...(fork ? { fork } : {}),
      ...(turnIds ? { promptId: turnIds.promptId } : {}),
      ...(turnIds?.newSessionId !== undefined ? { newSessionId: turnIds.newSessionId } : {}),
      abortController,
      ...sdkCredential(oauth),
      ...(oauth.accountId ? { accountId: oauth.accountId } : {}),
      ...(mcpServer ? { mcpServer } : {}),
      ...(state.model !== undefined ? { model: state.model } : {}),
      ...(state.effort !== undefined ? { effort: state.effort } : {}),
      permissionMode,
      // spec/02 § Native subagent dispatch — talking to the user is the
      // PARENT's job, so a subagent never gets the tools that do it, on top
      // of whatever the user has toggled off for this chat.
      disabledTools: state.subagent
        ? [
            ...(this.effectiveDisabledTools(state.disabledTools) ?? []),
            ...(state.subagent.disallowedTools ?? []),
            ...SUBAGENT_DISALLOWED_PATCH_TOOLS,
          ]
        : this.effectiveDisabledTools(state.disabledTools),
      // Wired for EVERY mode: the underlying SDK decides internally whether
      // to actually invoke this, based on its own per-mode rules AND its own
      // safety checks — `auto`'s classifier and `bypassPermissions` normally
      // resolve an ordinary tool call themselves without reaching here, but
      // we've proven live that the SDK can still escalate a rare
      // safety-check case (e.g. a write to a "sensitive file") through this
      // same callback even under those modes. Second-guessing that with our
      // own mode check meant such an escalation had nowhere to go and hung
      // forever, so patch no longer omits this for any mode — it trusts the
      // SDK's own gating instead.
      onReapRefused: (message: string) => this.announceReapRefused(chatId, message),
      ...this.durableTurnFor(chatId, targetHarness, localId),
      onPermissionRequest: (req: {
        tool: string;
        args: Record<string, unknown>;
        description?: string;
        decisionReason?: string;
      }) =>
        this.requestPermission(
          chatId,
          req.tool,
          req.args,
          req.description,
          undefined,
          req.decisionReason,
        ),
      onToolBoundary: async () => {
        // What the server holds joins the host's own queue behind this turn, then
        // the whole queue is handed over in order.
        // The server let go of each message as it answered, so one this host
        // cannot take (an attachment that is not on disk, say) is refused by
        // name and the rest still go through: a throw here would lose them all
        // without a word.
        for (const waiting of (await this.opts.pullQueued?.(chatId)) ?? []) {
          try {
            await this.sendInput(chatInputToSendOptions(waiting));
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.opts.logger.error(
              { chatId, localId: waiting.localId, err: message },
              'a message pulled from the server queue could not be taken',
            );
            this.emit({
              type: 'chat.error',
              chatId,
              error: {
                code: 'sdk_error',
                message: `A queued message was not delivered: ${message}`,
              },
              seq: this.bumpSeq(chatId),
              rejectedLocalId: waiting.localId,
            });
          }
        }
        return this.deliverQueuedAtBoundary(chatId);
      },
      // Per-host harness config (Task 3): system prompt and skill list overrides.
      ...(this.harnessConfig.systemPrompt ? { systemPrompt: this.harnessConfig.systemPrompt } : {}),
      // The patch-tools guidance rides alongside as an APPEND, so it adds to
      // whichever prompt is in force rather than replacing it; the Manager's
      // turns also carry the Manager prompt (spec/06 § Manager prompt and folder).
      ...this.appendedPromptFor(chatId),
      ...(this.harnessConfig.skills !== undefined ? { skills: this.harnessConfig.skills } : {}),
      // spec/14 § Agent behavior — the Memory toggle, applied by the adapter
      // as a per-turn override rather than a settings-file write.
      ...(this.harnessConfig.memoryEnabled !== undefined
        ? { memoryEnabled: this.harnessConfig.memoryEnabled }
        : {}),
      // Settings → MCP — the host's enabled MCP servers, wired in after
      // `patch` by `buildSdkEnv` (Claude) or `config.mcp_servers` (Codex) —
      // plus the MCP servers the user's own agent config already names for
      // this folder (`discoverMcpServers`), which the SDK's inline `mcpServers` option
      // would otherwise silently drop. The host's own list is listed second so
      // it wins a name collision: it is the one the user can see and edit
      // inside Patch, so it is the one that should win.
      // Undefined (mock/test callers that never configured harness) reads as
      // none, same as every other harness field's absence.
      extraMcpServers: await this.shareMcp(
        [...this.opts.discoverMcpServers(state.folder), ...(this.harnessConfig.mcpServers ?? [])],
        state.folder,
      ),
      ...(this.harnessConfig.patchMcpEnabled === false ? { patchMcpOff: true } : {}),
    };
    // Record + log the resume argument so it's observable on the live host
    // (control-UDS `lastQueryDiagnostics`, `patch doctor`) — the spec/02
    // restart-resume guarantee (D3-6) without needing the in-process mock hook.
    this.lastQuery.set(chatId, {
      resumeSessionId: state.sessionId,
      at: this.opts.now(),
    });
    this.opts.logger.info(
      {
        chatId,
        resumeSessionId: state.sessionId ?? null,
        // Pass-through SDK options (spec/13): observable on the live host.
        model: state.model ?? null,
        permissionMode,
      },
      state.sessionId ? 'starting SDK query (resume)' : 'starting SDK query (fresh session)',
    );

    let sawResult = false;
    // From here the run's own `finally` gives the chat back.
    starting.held = false;
    const run = (async (): Promise<boolean> => {
      try {
        for await (const env of untilAborted(
          // Any chat: a stream still open just after the result is the SDK
          // process winding down, not more of the turn (see endAfterResult).
          endAfterResult(
            withLimitStall(
              refusedAtLimit !== undefined
                ? refusedRun(refusedAtLimit)
                : this.opts.sdkBackend.run(sdkOpts),
              this.opts.limitStallGraceMs,
            ),
            (env) => env.type === 'result',
          ),
          abortController.signal,
          (env) => env.type === 'tool_result',
        )) {
          if (env.type === 'result' || env.type === 'error') sawResult = true;
          this.handleEnvelope(chatId, env, userMessageSeq);
          // A subagent's result is the end of its turn. Waiting on the stream
          // to close as well would hang the settle (and so the parent's reply)
          // for as long as a command the agent detached keeps the process's
          // pipes open. Leaving the loop closes the stream.
          if (env.type === 'result' && state.subagent !== undefined) break;
        }
        // A stream that closes without the provider's final `result` (or an error
        // it has already reported) did not
        // finish the turn: the connection dropped or the process went away
        // mid-work. Counting that as completed ended the turn in silence with
        // the work half done, so it fails here, loudly, and takes the retry
        // ladder like any other dropped stream. A stop closes the stream
        // early on purpose.
        if (!sawResult && !abortController.signal.aborted) {
          throw new Error('Model stream ended before the turn finished (no final result)');
        }
        turnOutcome = 'completed';
        // A turn that completes cleanly RECOVERS an errored chat: drop the
        // errored status and the persisted error detail so it no longer counts
        // toward doctor's erroredChats and stops advertising a stale lastError.
        const settled = this.chatState.get(chatId);
        // The status is not the only carrier: a retried failure leaves the chat
        // `active` with its `lastError` persisted, and that stale reason kept
        // showing under a conversation whose retry had succeeded.
        if (
          settled &&
          (settled.status === 'errored' || this.opts.metaStore.read(chatId)?.lastError)
        ) {
          settled.status = 'active';
          this.opts.metaStore.update(chatId, (m) => {
            const { lastError: _drop, ...rest } = m;
            void _drop;
            return { ...rest, status: 'active', updatedAt: this.opts.now() };
          });
        }
        // If the turn ended while a permission request is still outstanding,
        // the chat is paused on the user, not finished — keep it
        // `awaiting-permission` so the surface badge + `waiting on you` pill
        // stay up. (With the real SDK the `canUseTool` callback blocks the
        // iterator until the user responds, so the loop wouldn't complete with
        // a pending request; the dev mock yields the permission envelope then
        // returns, so we must hold the state here.) The chat settles back to
        // idle once `submitPermissionResponse` resolves the request.
        if (this.hasPendingPermission(chatId)) {
          this.chatState.setActivity(chatId, 'awaiting-permission');
          this.emitState(chatId);
          return true;
        }
        // Successful turn clears any overload backoff count so the next retry
        // starts fresh from 5 s if the server is overloaded again (Task 2).
        this.overloadRetryCount.delete(chatId);
        // A settled turn also ends any run of generic SDK failures, so the
        // next one starts from the first backoff step rather than inheriting
        // an old chat's exhausted budget.
        this.sdkRetryCount.delete(chatId);
        this.sessionAbortCount.delete(chatId);
        // A turn that got through owes nothing to the accounts it was bounced
        // between: the next turn starts with every account eligible again.
        this.failoverTriedAccounts.delete(chatId);
        this.anyAccountChats.delete(chatId);
        this.unparkTurn(chatId);
        // spec/04 § Message queueing — a turn that settles with more turns still
        // queued behind it has NOT finished the chat's work: `drainQueue` starts
        // the next one on the very next tick. Reporting `idle` here and `running`
        // again a moment later is a lie the whole system acts on — the server's
        // Manager watch loop reads the running → idle edge as "finished its turn"
        // (spec/06 § The watch loop) and pages the user to go and look at a chat
        // that is still working, and every surface's badge blinks "done"
        // mid-queue. The chat holds `running` until the queue is empty. An auth
        // refusal, a rate-limit park and `awaiting-permission` are NOT gated:
        // they settle for reasons the queue cannot fix, so they stay exactly as
        // they were. A stop IS gated, on the same condition — see the aborted
        // branches: a promote stops the turn precisely BECAUSE there is a
        // queued turn waiting to run.
        if (this.hasQueuedTurns(chatId)) return true;
        // The drain is over, so this frame reports the whole drain ending. If the
        // user sent anything into it they are waiting on it, whatever the last
        // turn happened to be (spec/09 § Whose turn it was).
        this.settleTurnOrigin(chatId);
        this.clearAnsweredQuestion(chatId);
        // spec/09 § What the message says — stamp the turn's own closing words
        // onto the state BEFORE the settling frame goes out, so the frame the
        // server's doorbell fires on already carries them. This is the whole
        // point of the field: `maybeGenerateStatus` below produces a nicer line
        // but does it in a separate model call that lands on a later frame, by
        // which time the notification has already been sent.
        this.stampTurnSummary(chatId, assistantSeqBeforeTurn);
        this.chatState.setActivity(chatId, 'idle');
        this.emitState(chatId);
        // patch/todo.md § Features to add — "Current status": summarise the
        // thread's current status after EACH turn settles (not just the first).
        // Fire-and-forget — the assistant response was already emitted, so this
        // never delays the surface. Skipped mid-queue with the idle transition
        // above: the summary describes a SETTLED turn (`maybeGenerateStatus`
        // discards it unless the chat is still idle when it lands), so firing it
        // between queued turns only spends a model call on a line that is thrown
        // away — the last turn of the drain generates the one that sticks.
        if (harnessTraitsForModel(state.model).generatesStatus)
          this.maybeGenerateStatus(chatId, prompt);
        // A first title that failed every attempt (host busy at deploy time,
        // provider timeout) cleared its guard; the settled turn is the next
        // chance, so a chat is never left "New chat" while turns keep landing.
        if (state.name === null && !this.titleGenerated.has(chatId)) {
          this.maybeGenerateTitle(chatId, prompt);
        }
        // patch/todo.md § "todo list": the turn has settled idle with nothing
        // outstanding — if the agent's todo list still has a pending item, fire
        // the next one back into the chat so it works the list one focused turn
        // at a time. Fire-and-forget (starts a new turn), like the self-wake.
        // Also gated on the empty queue: the user's own waiting messages come
        // first, and the todo the host would pick now is chosen from a list
        // those turns are about to rewrite. Nothing is lost — the item is
        // re-selected from fresh state when the last queued turn settles.
        this.maybeAdvanceTodos(chatId);
        // spec/20-hooks.md § On the agent's response — fire the check for
        // EVERY turn, Claude and Codex alike (unlike `maybeGenerateStatus`
        // above, this is not an extra model call of its own unless the hook
        // itself is a `prompt` one, and that is the user's own hook config,
        // not this host's choice to make on a model's behalf).
        this.maybeCheckAgentResponseHooks(chatId);
        // spec/04 § Goals — judge the chat's active goal (if any) against the
        // turn that just settled. Claude and Codex alike, like the hook check
        // above, since this is the host's own choice to spend a model call,
        // not something the user configured.
        this.maybeEvaluateGoal(chatId);
        return true;
      } catch (err) {
        // spec/04 § History — the chat's history could not be written. Checked
        // before the stop below: a failed append aborts the turn itself, and
        // that abort is not the user's.
        const historyFailure =
          this.historyFailures.get(chatId) ?? (err instanceof HistoryWriteError ? err : undefined);
        if (historyFailure) {
          turnError = { code: 'history_write_failed', message: historyFailure.message };
          this.reportHistoryFailure(chatId, historyFailure, userMessageSeq);
          return false;
        }
        // A user-initiated stop (`patch stop` / stopChat → abortController.abort)
        // is NOT an error: the SDK iterator throws an AbortError, but the chat
        // was terminated deliberately. `stopChat` already emits `chat.stopped`
        // (reason: user-stop). Settle the chat back to `idle` WITHOUT emitting a
        // spurious chat.error or marking it `errored` (which would otherwise
        // inflate doctor's errored-chat count and surface a red error in the
        // UI). spec/13 + spec/17: `patch stop` = clean termination.
        if (abortController.signal.aborted) {
          turnOutcome = 'stopped';
          // ...but a stop with turns still QUEUED is not the end of the chat's
          // work, it is the middle of it. `promoteInput` stops the in-flight
          // turn precisely BECAUSE there is a queued turn waiting to run (the
          // up-arrow, and the head-of-queue 30 s auto-interrupt), so the queue
          // is exactly what resolves this stop: `drainQueue` starts the
          // promoted turn on the very next tick. Reporting `idle` here emitted
          // a running -> idle edge indistinguishable from a real finish, and
          // sending a second message into a working chat pushed a "<chat>
          // finished" notification for a chat that went straight back to
          // `running`. Hold `running` across the interrupted drain like the
          // settled-turn path does, so the drain produces ONE settling frame at
          // its true end. `chat.stopped{user-stop}` is emitted independently
          // (see `announceStopped`), so the surface still labels the
          // interrupted turn, and `runTurnsFrom`'s finally still settles a chat
          // whose queue is abandoned. A BARE stop — nothing queued — is
          // unchanged: it has no turn to hand `running` on to and the composer
          // must reopen.
          if (this.hasQueuedTurns(chatId)) return false;
          // spec/04 § Goals — a bare stop skips the evaluation, so the goal
          // stays set but nothing drives it: show it as paused.
          if (state.goalProgress)
            state.goalProgress = { ...state.goalProgress, pausedByStop: true };
          this.chatState.setActivity(chatId, 'idle');
          this.emitState(chatId);
          return false;
        }
        const errMsg = (err as Error).message ?? String(err);
        turnError = { code: 'sdk_error', message: errMsg };
        // A turn that died because the host slept under it did not fail:
        // it is owed again once the host is properly awake, and none of the
        // retry budgets below are spent on it.
        this.opts.sleepWatch?.check();
        const sleptThrough =
          /went to sleep/i.test(errMsg) || this.opts.sleepWatch?.sleptSince(turnStartedAt) === true;
        if (sleptThrough) {
          // Not reported as an error: nothing is wrong with the turn. It goes
          // round again at once, the wake gate at the top of the next attempt
          // holds it (visibly) until the host is fully awake, and the
          // re-send folds onto the turn's own bubble.
          this.opts.logger.warn(
            { chatId, errMsg },
            'turn died while the host slept — re-sending it, held until the host is fully awake',
          );
          turnOutcome = 'interrupted';
          turnError = undefined;
          const cur = this.chatState.get(chatId);
          const input = this.owedTurnInput(chatId, prompt, turnAnchorSeq, 'sleep');
          void this.sendInput({
            chatId,
            message: input.message,
            localId: `sleep-retry-${chatId}-${++this.sleepRetrySeq}-${this.opts.now()}`,
            ...(cur?.turnOrigin ? { origin: cur.turnOrigin } : {}),
            ...(input.deliverDrawn !== undefined ? { deliverDrawn: input.deliverDrawn } : {}),
          });
          return false;
        }
        // What the provider said about the limit, structured — carried through
        // the error boundary rather than re-read out of the sentence. Undefined
        // for a failure that stated no limit (a crash, an abort).
        const limit = err instanceof TurnFailedError ? err.limit : undefined;
        // A rate-limit or overloaded error is temporary — the limit resets on a
        // known schedule (the SDK's `rate_limit_event` carries `resetsAt`). When
        // `autoResumeRateLimit` is on, park the turn and retry at `resetsAt`
        // instead of leaving the chat in a permanent `errored` state. The chat
        // moves to `idle` immediately (so a manual re-send is also possible) and
        // surfaces see `rateLimitResumingAt` so they can show "paused — resuming
        // at HH:MM". A chat stopped by the user mid-turn has its aborter set, so
        // the aborted-check above already returned — this branch is only reached
        // for genuine API-side limit rejections.
        // THIS ACCOUNT is out of credit, and the host may have another with
        // funds. Re-run the turn: the account resolver has just been told this
        // account is spent, so the re-run resolves to one that is not.
        //
        // The chat's own account preference is deliberately NOT rewritten. It is
        // re-resolved every turn, so the moment the spent account's limit resets
        // this chat is back on it — it is the higher priority and always was.
        // Re-pinning would strand it on the second account, spending the wrong
        // credit indefinitely, and would need undoing later by something that
        // remembered why.
        //
        // Only THIS turn pays a failure. Every other chat routes around the
        // spent account without failing at all.
        //
        // IS THERE CREDIT ANYWHERE ON THIS HOST? Asked of the host rather than
        // of this error, so it is true for a turn that died of something else
        // entirely while every key was spent, and settled BEFORE the failover
        // walk below can mark another account and change the answer.
        // This aggregate reads Claude's account rotation. Codex failures must
        // use their own structured limit or account probe below.
        let hostOutOfCredit =
          harnessTraitsForModel(state.model).hostCreditAggregate &&
          this.opts.hostOutOfCredit?.(chatId) === true;
        // spec/10 § Limits: a turn pauses only when no account it may use has
        // credit. Which accounts it may use is the route's business — every
        // account for an Automatic chat, its own for a locked one, whatever the
        // limit behaviour (only the user's per-turn "another account" moves a
        // lock) — so the walk below is the same for all three behaviours.
        if (
          harnessTraitsForModel(state.model).turnRetrySafe(err) &&
          this.accountOutOfCredit(chatId, limit) &&
          this.opts.nextAccountAfterExhausted
        ) {
          const cur = this.chatState.get(chatId);
          const failed = this.runningOnAccount.get(chatId);
          const next = this.opts.nextAccountAfterExhausted(chatId, failed, errMsg, limit);
          const tried = this.failoverTriedAccounts.get(chatId) ?? new Set<string>();
          if (failed !== undefined) tried.add(failed);
          if (next !== undefined && next !== failed && !tried.has(next)) {
            // `next` counts as tried from here: a host that keeps handing out the
            // spent key while its rotation keeps naming another would otherwise
            // re-run this turn for ever. Under round-robin another chat's turn
            // can move the rotation on so the re-run lands elsewhere; the key it
            // skipped then waits for the reset rather than being tried — the
            // price of the loop being impossible.
            tried.add(next);
            this.failoverTriedAccounts.set(chatId, tried);
            this.opts.logger.warn(
              { chatId, spentAccount: failed ?? null, runningOn: next },
              'account out of credit — re-running this turn on an account that has some',
            );
            if (prompt !== undefined) {
              this.failoverRerunPending.add(chatId);
              const input = this.owedTurnInput(chatId, prompt, userMessageSeq, 'account');
              void this.sendInput({
                chatId,
                message: input.message,
                localId: `acct-failover-${chatId}-${this.opts.now()}`,
                // A re-sent prompt already has a bubble: name it rather than
                // replay the message as a new one.
                ...(input.deliverDrawn !== undefined ? { deliverDrawn: input.deliverDrawn } : {}),
                ...(cur?.turnOrigin === 'machine' ? { origin: 'machine' as const } : {}),
              }).catch((err: unknown) => {
                // The re-run never started: nothing is pending, so a snooze may end.
                this.failoverRerunPending.delete(chatId);
                this.wakeIfSnoozeComplete(chatId);
                this.opts.logger.error({ chatId, err }, 'account failover re-run failed to start');
              });
            }
            this.chatState.setActivity(chatId, 'idle');
            this.emitState(chatId);
            return false;
          }
          this.failoverTriedAccounts.set(chatId, tried);
          // Nowhere left to go: this IS a host with no credit, whatever a
          // store-less `hostOutOfCredit` was able to say a moment ago.
          hostOutOfCredit = true;
          this.opts.logger.warn(
            { chatId, spentAccount: failed ?? null, alreadyTried: [...tried] },
            'account out of credit and no other untried account has any — waiting for the reset',
          );
        }
        // A limit always pauses visibly (spec/12 § A usage or rate limit); what
        // follows is the user's `limitBehaviour`, or the user when the account
        // is out of credit.
        if (
          harnessTraitsForModel(state.model).turnRetrySafe(err) &&
          (!harnessTraitsForModel(state.model).limitMustStateReset ||
            this.opts.accountLimitInfo?.(this.runningOnAccount.get(chatId))?.resetsAt !==
              undefined) &&
          // A failure that STATES when it lifts is a limit whatever its wording:
          // the structured `resetsAt`, or a reset the prose gives. Without this
          // such a failure matched neither phrase list and went down the 10/30/90s
          // ladder against a limit that was already known to last hours.
          (isOverloadedError(errMsg) ||
            statedLimitOf(limit, errMsg) !== undefined ||
            (limit?.resetsAt !== undefined && statedLimitOf(limit, errMsg) !== undefined))
        ) {
          const now = this.opts.now();
          const isOverload = isOverloadedError(errMsg);
          /**
           * The instant to re-run the turn at — or UNDEFINED for "park it and
           * wait to be told", which is a real and correct outcome rather than a
           * missing value.
           *
           * It is undefined when nothing stated a reset AND the host has no
           * credit on any account. There is then no instant worth arming for:
           * the only honest wait is for one of `creditResume.ts`'s events — a
           * key added, a key reconnected, or a usage reading that shows an
           * account spendable again — and a timer is a guess competing with
           * them. The 60-second guess that used to go here re-ran a real turn
           * against a host it had JUST reported as having no credit anywhere,
           * once a minute, for as long as the limit lasted.
           *
           * It also defeated the observation path that was supposed to save it:
           * every re-run refused again and re-marked the account, so
           * `observedUsable`'s "is this reading LATER than the refusal" test
           * never came true and logged the contradiction 334 times instead.
           */
          let resumeAt: number | undefined;
          let resumeKind: 'rate_limit' | 'overloaded';
          /** What releases the pause, said to surfaces as `limitNext`. */
          let next: LimitNext | undefined;
          /**
           * The reset the provider actually STATED, which is not the same thing
           * as the instant a resume was armed for. Only a stated one may reach
           * the block, and through it the countdown (spec/12): where nothing
           * states a reset there is no countdown at all, because a promise the
           * limit has not made is worse than an open-ended wait. Publishing the
           * 60-second fallback here made every unstated limit claim to reset in
           * a minute, and a minute later the notice read as though the limit
           * were over while the account was still spent for days.
           */
          let statedResetsAt: number | undefined;
          if (isOverload) {
            // 529 overloaded: transient server load, no SDK resetsAt. Use
            // exponential backoff starting at 5 s, doubling per retry, capped
            // at 60 s so the retry stays prompt once load clears (Task 2).
            const retries = (this.overloadRetryCount.get(chatId) ?? 0) + 1;
            this.overloadRetryCount.set(chatId, retries);
            const backoffMs = overloadBackoffMs(retries, 5_000, 60_000);
            resumeAt = now + backoffMs;
            resumeKind = 'overloaded';
          } else {
            // 429 / usage-limit: pick the SOONEST per-scope resetsAt so a
            // 5-hour session limit (resetting hours from now) is not
            // accidentally deferred to the 7-day week's resetsAt (days away).
            // Task 1 fix: track session and week separately.
            this.overloadRetryCount.delete(chatId);
            const scopes = this.lastResetsAtByScope.get(chatId);
            // The failure carries its own reset instant — `quotaLimits.resetsAt`,
            // an exact epoch on the same message as the text. Prefer it over
            // re-deriving one from the prose ("… resets 7pm (UTC)"), which is
            // both lossy and one wording change away from silently returning
            // nothing. The prose parse stays as the fallback for a provider
            // that states a reset but carries no structured field.
            const stated = limit?.resetsAt ?? parseLimitResetsAt(errMsg, now);
            // The account's own window is what the limit card counts down to
            // (`setLimitBlock` prefers it), so it arms the resume too — else a
            // card can promise a reset nothing is waiting for.
            const accountReset = this.opts.accountLimitInfo?.(
              this.runningOnAccount.get(chatId),
            )?.resetsAt;
            const candidates = [scopes?.session, scopes?.week, stated, accountReset].filter(
              (t): t is number => t !== undefined && t > now,
            );
            const soonest = candidates.length > 0 ? Math.min(...candidates) : undefined;
            statedResetsAt = soonest;
            resumeKind = 'rate_limit';
            if (soonest === undefined) {
              // No reset stated: the account is out (billing or credit), not
              // limited until a time. Out of credit stops and asks (decision 25):
              // no timer, and no guessed minute — a pause is never retried on a
              // timer before its reset (spec/10 § Limits). Any account that
              // could take it has already been tried above.
              resumeAt = undefined;
              next = 'ask';
            } else if (this.limitBehaviour === 'switch_provider') {
              // Paused with its reset showing; the chat offers the provider
              // switch and nothing runs until the user chooses.
              resumeAt = undefined;
              next = 'switch_provider';
            } else {
              resumeAt = soonest;
              next = this.limitBehaviour;
            }
          }
          // Surface "paused — resuming at HH:MM" before the timer fires. Only
          // ever a real instant: a park with nothing to arm for has no HH:MM to
          // show, and showing one would promise a resume nobody scheduled.
          if (resumeAt !== undefined) this.rateLimitResumingAt.set(chatId, resumeAt);
          this.resumeKindMap.set(chatId, resumeKind);
          if (next !== undefined) this.limitNext.set(chatId, next);
          else this.limitNext.delete(chatId);
          this.creditReturned.delete(chatId);
          /** The limit this turn met, as held while it is owed (`limitHold`). */
          let hold: TurnLimit | undefined;
          if (resumeKind === 'rate_limit') {
            this.setLimitBlock(chatId, errMsg, limit, statedResetsAt);
            const block = this.limitBlocks.get(chatId);
            hold = {
              ...(block?.accountId !== undefined ? { accountId: block.accountId } : {}),
              scope: block?.scope ?? 'unknown',
              ...(statedResetsAt !== undefined ? { resetsAt: statedResetsAt } : {}),
              message: errMsg,
            };
          }
          if (prompt !== undefined) {
            this.rateLimitPendingTurns.set(chatId, {
              message: prompt,
              localId,
              ...(turnAnchorSeq !== undefined ? { retryOfSeq: turnAnchorSeq } : {}),
            });
            if (hold) this.limitHolds.set(chatId, hold);
            this.parkTurn(chatId, prompt, localId, turnAnchorSeq, 'credit', next, hold);
          }
          // A usage limit is a failed turn that happens to be owed, not a
          // finished one: `idle` drew the green tick and rang "finished". The
          // transcript bubble carries the detail, so no `chat.error` row — but
          // the state is `errored`, with patch's own words as the last error
          // for the triangle and the failure notification. An overload backoff
          // is transient load and stays quiet.
          if (resumeKind === 'rate_limit') {
            const stated = statedLimitOf(limit, errMsg);
            const block = this.limitBlocks.get(chatId);
            const reportedMsg =
              stated === undefined
                ? errMsg
                : limitFailureMessage(stated, {
                    ...(block?.accountLabel !== undefined
                      ? { accountLabel: block.accountLabel }
                      : {}),
                    ...(block?.resetsAt !== undefined ? { resetsAt: block.resetsAt } : {}),
                  });
            const detail = {
              code: 'sdk_error' as const,
              message: reportedMsg,
              at: this.opts.now(),
              outOfCredit: true as const,
            };
            // The turn's end carries the same words: the server reads the
            // failure from it (spec/12 § Chat status).
            turnError = { code: detail.code, message: reportedMsg };
            // And the limit itself, as a fact: the turn is owed, on this
            // account, with the provider's words and stated reset. The server
            // reads the account's state to say whether that is a pause, a
            // sign-in or out of credit (spec/12 § Limits and sign-in).
            if (prompt !== undefined && hold) turnLimit = hold;
            this.chatState.setLastError(chatId, detail);
            this.chatState.setActivity(chatId, 'errored');
            // A wait that is not coming back soon is an error to read, not a
            // pause: a cancelled account resets weeks away, and the chat sat
            // empty with only the banner to say why (18 Nov 2026). A short
            // wait stays quiet — the transcript's pause bubble covers it.
            if (resumeAt === undefined || resumeAt - now > LONG_CREDIT_WAIT_MS) {
              this.emit({
                type: 'chat.error',
                chatId,
                error: { code: 'sdk_error', message: reportedMsg },
                seq: this.bumpSeq(chatId),
                ...(userMessageSeq !== undefined ? { causeSeq: userMessageSeq } : {}),
              });
            }
            // AND ON DISK — not as `status`, which stays `active` because a
            // parked turn is a chat with work owed rather than a dead one (the
            // lifecycle status is what archives and sidebars read), but the
            // DETAIL has to survive a restart. Chat state is memory: a host
            // restarted during a limit forgot both the park and the reason for
            // it, which left the turn on disk with nothing able to say it had
            // ever been about credit. `offerErroredOnExhaustedAccount` and the
            // boot re-arm both read this back.
            this.opts.metaStore.update(chatId, (m) => ({
              ...m,
              lastError: detail,
              updatedAt: this.opts.now(),
            }));
          } else {
            this.chatState.setActivity(chatId, 'idle');
          }
          this.emitState(chatId);
          // Whichever of the two this is, said as what it is. A park with no
          // timer is not a quiet version of a scheduled resume — it is the host
          // declining to guess, and a log that called it "scheduling" would
          // have nothing to show for the schedule it claimed.
          const existing = this.rateLimitTimers.get(chatId);
          if (existing) clearTimeout(existing);
          if (resumeAt === undefined) {
            this.rateLimitTimers.delete(chatId);
            this.opts.logger.warn(
              // The provider's own sentence, in full, for diagnosis: the chat
              // shows Patch's words.
              { chatId, resumeKind, next, errMsg },
              next === 'switch_provider'
                ? 'limit hit — turn paused until the reset; the chat offers a provider switch and nothing runs until the user chooses'
                : 'out of credit or no stated reset — turn parked until the user continues it',
            );
            return false;
          }
          const delayMs = resumeAt - now;
          this.opts.logger.warn(
            { chatId, resumeAt, delayMs, resumeKind },
            'rate limit / overload hit — scheduling auto-resume',
          );
          this.armLimitResetTimer(chatId, resumeAt);
          return false;
        }
        // The credential passed the pre-query gate but the API rejected it, so
        // it is dead and NO turn on this host can run until it is replaced.
        // Same outcome as a gate miss: the chat stays idle and re-runnable, and
        // the host is reported unauthenticated rather than this looking like a
        // one-off SDK fault on one chat.
        if (this.credentialRejectionOf(chatId, errMsg)) {
          this.emitCredentialRejected(chatId, errMsg, userMessageSeq);
          this.chatState.setActivity(chatId, 'idle');
          this.emitState(chatId);
          return false;
        }
        // Claude Code ran the turn in a permission mode nobody chose — and it
        // is not the `plan` exception (spec/02 § Permission mode), which never
        // reaches here: `sdkBackend.ts` yields a `permissionModeAutoDowngrade`
        // envelope for that case instead of throwing, and `handleEnvelope`
        // records it as an ordinary mode change. Every OTHER target is
        // terminal by construction: the mode is unavailable to that `claude`
        // build or that model, so every retry resolves to the same substitution
        // and only buries the reason under three more failures. Report it and
        // stop — the fix is a mode change, a CLI update, or a model change, all
        // of which are a person's decision.
        if (err instanceof PermissionModeDowngradedError) {
          const seq = this.bumpSeq(chatId);
          const detail = {
            code: 'permission_mode_downgraded' as const,
            message: errMsg,
            at: this.opts.now(),
          };
          turnError = { code: detail.code, message: errMsg };
          this.emit({
            type: 'chat.error',
            chatId,
            error: { code: detail.code, message: errMsg },
            seq,
            ...(userMessageSeq !== undefined ? { causeSeq: userMessageSeq } : {}),
          } satisfies ChatErrorEvent);
          this.chatState.setLastError(chatId, detail);
          this.opts.metaStore.update(chatId, (m) => ({
            ...m,
            status: 'errored',
            lastError: detail,
            updatedAt: this.opts.now(),
          }));
          this.chatState.setActivity(chatId, 'errored');
          this.emitState(chatId);
          this.opts.logger.error(
            {
              chatId,
              requested: err.requested,
              effective: err.effective,
              model: this.chatState.get(chatId)?.model ?? null,
            },
            'permission mode downgraded by the agent — turn refused',
          );
          return false;
        }
        // The SDK aborted a turn nobody stopped (the user-stop branch above has
        // already returned), typically after a long or hung tool call. It is a
        // dead session, not a transient fault: the ladder re-sends into the
        // same wedged state and cannot succeed, so it is skipped. Re-send at
        // once, resuming the session; if that aborts too, restart the turn on
        // a fresh session; only then leave the chat errored.
        if (isSessionAbort(err, errMsg)) {
          const aborts = (this.sessionAbortCount.get(chatId) ?? 0) + 1;
          if (aborts <= SESSION_ABORT_RESTARTS) {
            this.sessionAbortCount.set(chatId, aborts);
            const cur = this.chatState.get(chatId);
            const restartFresh = aborts === SESSION_ABORT_RESTARTS;
            if (restartFresh && cur) {
              // The fresh session has no memory of the task in progress, and
              // Patch does not rebuild it: say so in the record and in the
              // re-sent turn's own note.
              this.endSessionMemory(chatId, 'its session failed twice and was restarted');
            }
            this.opts.logger.warn(
              { chatId, aborts, restartFresh, error: errMsg },
              'session aborted without a stop — re-sending the turn instead of the retry ladder',
            );
            // A fresh session has none of the turn, so it gets the prompt; the
            // same session already has it and is asked to continue.
            // (On the fresh session the old one's work is gone, so the check
            // finds nothing it holds and the prompt is delivered once more.)
            const input = this.owedTurnInput(chatId, prompt, turnAnchorSeq, 'abort');
            void this.sendInput({
              chatId,
              message: input.message,
              localId: `session-abort-${chatId}-${aborts}-${this.opts.now()}`,
              ...(cur?.turnOrigin ? { origin: cur.turnOrigin } : {}),
              ...(input.deliverDrawn !== undefined ? { deliverDrawn: input.deliverDrawn } : {}),
            });
            this.chatState.setActivity(chatId, 'idle');
            this.emitState(chatId);
            return false;
          }
          // Restarts spent: fall through and report the failure. The ladder
          // below still does not run for it (see `scheduleSdkRetry` call).
        }
        // Distinguish a stale/missing session from generic SDK failures
        // (spec/04 line 46), in the provider's own words: clear the session so
        // the next input starts fresh, and surface the provider's lost-session code.
        const lostTraits = harnessTraitsForModel(this.chatState.get(chatId)?.model);
        const isSessionInvalid = lostTraits.sessionLost(err);
        const code: ChatErrorCode = isSessionInvalid ? lostTraits.sessionLostCode : 'sdk_error';
        // A turn that was resumed onto a session with no transcript behind it
        // (one whose first attempt died on a usage limit before Claude wrote
        // anything) has done no work, so the owed turn is sent again as the
        // first turn of a fresh session. Without this it ended `errored` with
        // its prompt dropped, and every chat parked on the 10:00 and 15:00
        // limit resets that had never completed a turn was lost that way.
        // Loud on purpose: the log names the dead session.
        if (isSessionInvalid && this.owedResend.delete(chatId)) {
          const cur = this.chatState.get(chatId);
          const deadSessionId = cur?.sessionId;
          this.endSessionMemory(chatId, 'the provider could not resume its session');
          this.opts.logger.warn(
            { chatId, deadSessionId: deadSessionId ?? null, error: errMsg },
            'resumed onto a session with no transcript — re-sending the owed turn as a fresh session',
          );
          // A continue message means nothing to a fresh session: it gets the
          // turn's original prompt, folded onto the original bubble.
          const original = this.continuedTurns.get(chatId);
          this.continuedTurns.delete(chatId);
          const anchor = original?.anchorSeq ?? turnAnchorSeq;
          void this.sendInput({
            chatId,
            message: original?.prompt ?? prompt,
            localId: this.resumeLocalId('rl', chatId),
            ...(cur?.turnOrigin === 'machine' ? { origin: 'machine' as const } : {}),
            ...(anchor !== undefined ? { deliverDrawn: anchor } : {}),
          });
          this.chatState.setActivity(chatId, 'idle');
          this.emitState(chatId);
          return false;
        }
        if (isSessionInvalid) {
          const cur = this.chatState.get(chatId);
          if (cur) {
            cur.sessionId = undefined;
            cur.status = 'errored';
            this.opts.metaStore.update(chatId, (m) => {
              const { sessionId: _drop, ...rest } = m;
              void _drop;
              return {
                ...rest,
                status: 'errored',
                lastError: { code, message: errMsg, at: this.opts.now() },
                updatedAt: this.opts.now(),
              };
            });
          }
          // The session is gone and has been cleared, so the chat's NEXT turn
          // must be allowed to start a genuinely fresh session. A chat
          // hydrated-from-disk is otherwise pinned to RESUME-only (F1 guard):
          // with no session id that guard would reject every future turn with
          // `claude_session_missing`, deadlocking the chat forever. Drop it
          // from the hydrated set so the recovery turn is treated as a
          // legitimate first turn (spec/04 line 46: "starts fresh").
          this.hydratedFromDisk.delete(chatId);
          this.endSessionMemory(chatId, 'the provider could not resume its session');
        }
        // A LIMIT THE PROVIDER STATED, THAT NOBODY PARKED — auto-resume off, or
        // its retry budget spent. Patch renders its own structured account of
        // this exact failure (spec/12), so the provider's sentence must not be
        // what any surface shows: it is reported in patch's words, from the
        // fields it stated, and the sentence stays in the log and on the block's
        // `raw` where a diagnosis needs it.
        //
        // The block is published HERE and not only on the park path, so there is
        // something in the sentence's place — removing it and leaving nothing
        // would be the worse bug. Driven off the structured facts, never off a
        // match on the wording.
        const stated = statedLimitOf(limit, errMsg);
        // A failure that stated NOTHING about a limit, on a host with no credit
        // on any account, is still a turn blocked on credit — and it must be
        // RECORDED as one. A chat's stored `lastError` is the only evidence the
        // credit-return sweep has (`offerErroredOnExhaustedAccount` classifies
        // it by text, and so does the re-arm at boot), so a message that says
        // only "Claude Code process exited with code 143" is a turn that can
        // never be picked up again however much credit arrives.
        //
        // Patch's own account of the credit state goes FIRST, so it is what a
        // reader and the sweep both see, and the real failure is preserved in
        // full after it — patch does not get to replace a message it has no
        // account of (see `limitFailure.ts`), only to say what else it knows.
        const blockedOnCredit =
          stated !== undefined || hostOutOfCredit || limit?.resetsAt !== undefined;
        if (blockedOnCredit) {
          this.setLimitBlock(chatId, errMsg, limit, undefined);
        }
        // Written off the BLOCK, so the sentence and the bubble state the same
        // account and the same instant rather than two readings of one limit.
        const block = blockedOnCredit ? this.limitBlocks.get(chatId) : undefined;
        const limitWords =
          stated === undefined
            ? undefined
            : limitFailureMessage(stated, {
                ...(block?.accountLabel !== undefined ? { accountLabel: block.accountLabel } : {}),
                ...(block?.resetsAt !== undefined ? { resetsAt: block.resetsAt } : {}),
              });
        // `errMsg` stays the provider's words for every predicate above; what
        // the bubble and the job's run row show is said in plain terms — a
        // slept-through turn is owed, not failed, and a session crash is
        // named by its error rather than its field dump.
        const reportedMsg =
          limitWords ??
          (hostOutOfCredit
            ? `Usage limit reached — every account on this host is out of credit. The turn also failed with: ${errMsg}`
            : describeTurnFailure(errMsg, {
                sleptThrough: sleptThrough && !isSessionInvalid && !blockedOnCredit,
              }));
        turnError = { code, message: reportedMsg };
        const seq = this.bumpSeq(chatId);
        const errorEvent: ChatErrorEvent = {
          type: 'chat.error',
          chatId,
          error: { code, message: reportedMsg },
          seq,
          // Lets the surface attach this failure to the turn's own message
          // (spec/12) instead of a standalone error row.
          ...(userMessageSeq !== undefined ? { causeSeq: userMessageSeq } : {}),
        };
        this.emit(errorEvent);
        // m6: stash on chat_state so patch_peek and chat.state surface the
        // most-recent error reason without forcing surfaces to read history.
        const lastErr = {
          code,
          message: reportedMsg,
          at: this.opts.now(),
          ...(blockedOnCredit ? { outOfCredit: true as const } : {}),
        };
        this.chatState.setLastError(chatId, lastErr);
        // chat_state is memory: a host restart drops it, and with it the only
        // record of WHY a chat died. The session-invalid branch above persists
        // its own; every other code needs the same, or a chat that failed
        // before a restart comes back looking untouched (`lastError: null`,
        // `activity: idle`) and is indistinguishable from one that never ran.
        if (!isSessionInvalid) {
          this.opts.metaStore.update(chatId, (m) => ({
            ...m,
            lastError: lastErr,
            updatedAt: this.opts.now(),
          }));
        }
        this.chatState.setActivity(chatId, 'errored');
        // spec/09 § A turn that failed — say on THIS frame whether the ladder
        // below will run the turn again, because the server decides whether to
        // notify on the edge into `errored` and the retry is armed after it.
        // Same condition as the branch below plus `scheduleSdkRetry`'s budget.
        const failureClass = classifyFailure(errMsg);
        const failing = this.chatState.get(chatId);
        if (failing) {
          failing.turnRetrying =
            !blockedOnCredit &&
            failureClass.kind === 'transient' &&
            !isSessionInvalid &&
            !isSessionAbort(err, errMsg) &&
            (this.sdkRetryCount.get(chatId) ?? 0) < SDK_RETRY_BACKOFF_MS.length;
        }
        this.emitState(chatId);
        this.opts.logger.error({ chatId, err, code }, 'SDK run errored');
        // Everything above reports the failure; this retries it. A turn should
        // only die for a reason someone chose - the user stopped it, the
        // credential was refused, the session is gone, or the retries ran out.
        // A dropped connection or a 5xx mid-stream is none of those, and used
        // to discard the turn in silence. The chat still goes `errored` and
        // still emits chat.error, so surfaces show the failure; the retry then
        // either clears it or exhausts its budget in the open.
        if (blockedOnCredit) {
          // A STATED LIMIT IS NOT ON THE LADDER, and neither is ANY failure on
          // a host with no credit anywhere. The window resets hours away, so
          // three attempts a minute apart only fail three more times, each
          // reporting itself again everywhere a failure is reported — and the
          // last of them is what the chat is left reading, which is how a turn
          // parked for credit came to be recorded as a bare process exit. The
          // turn is still owed, and stays owed: parked with no timer, so `Try
          // now`, the credit-return sweep and the next host boot each have
          // the turn to run, and a turn that settles clears it.
          this.parkTurn(chatId, prompt, localId, turnAnchorSeq, 'credit');
        } else if (!isSessionInvalid && failureClass.kind === 'permanent') {
          // A PERMANENT failure (bad request, refused credential, over-long
          // prompt...) fails identically every time: no ladder, the chat
          // settles errored with the real message.
          this.opts.logger.warn(
            { chatId, errMsg, reason: failureClass.reason },
            'failure classified permanent — not retrying',
          );
        } else if (isSessionAbort(err, errMsg)) {
          this.opts.logger.error(
            { chatId, errMsg },
            'session aborted again after its restarts — leaving the chat errored',
          );
        } else if (!isSessionInvalid) {
          // Loud on purpose: a failure that reaches the ladder carried no reset
          // patch recognised. If it WAS a limit, this line is the unrecognised
          // shape that needs teaching — so it logs the raw error and limit facts.
          this.opts.logger.warn(
            { chatId, errMsg, limit: limit ?? null },
            `failure matched no stated limit and no reset — transient (${failureClass.reason}), falling to the retry ladder`,
          );
          this.scheduleSdkRetry(chatId, prompt, errMsg, turnAnchorSeq);
        }
        return false;
        /* v8 ignore next -- coverage-v8 records a phantom always-0 branch at the try/catch->finally boundary; both the try's normal-return and this catch's return are exercised by tests, so this is an instrumentation artifact, not a reachable path. */
      } finally {
        this.aborters.delete(chatId);
        this.runs.delete(chatId);
        this.closeTurnInHistory(chatId, turnOutcome, turnError, turnLimit);
        // However it ended, the line need not wait on it any longer; a refusal
        // has parked it again by now, and the line holds on that.
        this.admitResume(chatId);
        // However the turn ended — settled, stopped, errored — it is no longer
        // in flight, so it must stop looking like a turn a restart interrupted.
        this.runningTurn.delete(chatId);
        this.toolsInFlight.delete(chatId);
        this.persistPendingTurns(chatId);
        // A turn aborted/errored before its final `assistant` envelope leaves
        // a streaming accumulator: keep what had streamed as the reply (the
        // deltas are live-only, so dropping it makes the output vanish on
        // reload), and clear it so the next turn doesn't reuse the reserved seq.
        this.finalisePartialReply(chatId);
        // Keep pages across a queued drain, because the next queued turn is
        // still part of the same piece of work and may refer to its tab id.
        // Once the drain really ends, release every renderer this chat opened.
        // The logged-in profile itself remains resident, so sessions/cookies
        // survive and a later turn can simply open a fresh page.
        const sideBranchStillRunning = [...this.sideBranchAborters.keys()].some((key) =>
          key.startsWith(`${chatId}:`),
        );
        if (!this.hasQueuedTurns(chatId) && !sideBranchStillRunning) {
          this.closeBrowserWork(chatId);
        }
        // spec/06 § Cross-chat tools — a subagent chat delivers its result (or
        // failure) to its parent the moment ITS OWN turn truly settles. Every
        // turn this chat ever runs passes through this one finally, so this is
        // the single hook, whatever branch above got it here.
        this.maybeSettleDelegate(chatId);
      }
    })();
    this.runs.set(chatId, run);
    return run;
  }

  /**
   * spec/04 § Name — as soon as a chat's FIRST user message is accepted,
   * summarise it into a short human-readable title. Fired asynchronously so it
   * never blocks the turn that is about to start (or delays on a long-running
   * one). Triggered at most ONCE per chat (`titleGenerated` guard): a title is
   * set once and never regenerated. Special threads keep their fixed names.
   *
   * A job-spawned chat (`dispatcher.ts` `spawn` action) gets exactly one user
   * message ever, so this single trigger gets `TITLE_GEN_ATTEMPTS` real
   * attempts (with `TITLE_GEN_RETRY_DELAY_MS` between them) before giving up —
   * a transient SDK error or empty first reply must not permanently strand
   * that chat as "New chat" with no later message to retry it. On success the
   * name is set + persisted + re-emitted via `chat.state`; once every attempt
   * is spent, the name stays as-is (NO FALLBACK to dumping the first user
   * message — the client shows folder/"New chat" when the name is null).
   */
  private maybeGenerateTitle(chatId: string, userPrompt: string): void {
    const gen = this.opts.generateTitle;
    if (!gen) return;
    if (!this.titleGenerationEnabled) return;
    if (isReservedSpecialThread(chatId)) return;
    const state = this.chatState.get(chatId);
    if (!state) return;

    if (this.titleGenerated.has(chatId) || state.name !== null) return;

    // Mark BEFORE the async work so a second message arriving while this one
    // is in flight can never kick off a duplicate generation.
    this.titleGenerated.add(chatId);

    // Strip the folded [Attachments] block so a pasted image never leaks a raw
    // path into the title prompt; an attachment-only turn passes a short note.
    const parsed = parseAttachmentBlock(userPrompt);
    const messageText = parsed
      ? parsed.text.trim() !== ''
        ? parsed.text.trim()
        : '(image attachment)'
      : userPrompt;

    const folder = state.folder;
    const chatModel = state.model;
    void (async () => {
      try {
        // A single attempt has no second chance: a job-spawned chat gets
        // exactly one user message ever (dispatcher.ts `spawn` action), so a
        // transient SDK error or empty reply here would otherwise strand it
        // as "New chat" forever. Retry once after a short delay first.
        const retryDelayMs = this.opts.titleGenRetryDelayMs ?? TITLE_GEN_RETRY_DELAY_MS;
        let title: string | null = null;
        for (let attempt = 0; attempt < TITLE_GEN_ATTEMPTS; attempt++) {
          if (attempt > 0)
            await new Promise((r) => setTimeout(r, retryDelayMs * 2 ** (attempt - 1)));
          try {
            title = await gen({
              chatId,
              firstUserMessage: messageText,
              folder,
              ...(chatModel !== undefined ? { chatModel } : {}),
            });
          } catch (err) {
            if (attempt === TITLE_GEN_ATTEMPTS - 1) throw err;
            continue;
          }
          if (title !== null && title.trim() !== '') break;
        }
        if (title === null || title.trim() === '') {
          this.opts.logger.warn(
            { chatId },
            'title generation produced no title; leaving name unchanged',
          );
          // Re-arm a failed FIRST title so the turn settling retries it.
          this.titleGenerated.delete(chatId);
          return;
        }
        const cur = this.chatState.get(chatId);
        if (!cur) return;
        // Only set when still unnamed (no user override meanwhile).
        if (cur.name !== null) return;
        const now = this.opts.now();
        cur.name = title;
        this.opts.metaStore.update(chatId, (m) => ({ ...m, name: title, updatedAt: now }));
        this.emitState(chatId);
        this.opts.logger.info({ chatId, title }, 'chat title generated');
      } catch (err) {
        this.opts.logger.warn({ chatId, err }, 'title generation failed; leaving name unchanged');
        this.titleGenerated.delete(chatId);
      }
    })();
  }

  /**
   * spec/09 § What the message says. Put the closing text of the turn that has
   * just settled onto the chat state, ready for the settling `chat.state`.
   *
   * `assistantSeqBeforeTurn` is where the assistant's messages stood when this
   * turn started. Anything at or below it belongs to an EARLIER turn, and
   * quoting it would make a turn that did nothing but run a tool announce work
   * somebody has already been told about.
   *
   * NO FALLBACK: a turn that ended without saying anything gets `null`, not the
   * nearest available sentence.
   */
  private stampTurnSummary(chatId: string, assistantSeqBeforeTurn: number): void {
    const state = this.chatState.get(chatId);
    if (!state) return;
    const reply = lastAssistantMessage(state);
    state.turnSummary =
      reply && reply.seq > assistantSeqBeforeTurn ? toTurnSummary(reply.content) : null;
  }

  /**
   * patch/todo.md § Features to add — "Current status". After a turn settles,
   * summarise the thread's current status into a one-line `{ kind, summary }`
   * and re-emit it on `chat.state`. Fired asynchronously so it never blocks the
   * assistant response (already emitted). Runs after EVERY turn (the status
   * reflects the latest exchange), but never for a special thread. On
   * null/failure the previous summary is left unchanged (NO FALLBACK to a stale
   * or fabricated status).
   */
  private maybeGenerateStatus(chatId: string, userPrompt: string): void {
    const gen = this.opts.generateStatus;
    if (!gen) return;
    if (!this.statusGenerationEnabled) return;
    if (isReservedSpecialThread(chatId)) return;
    const state = this.chatState.get(chatId);
    if (!state) return;

    // The reply half of the exchange — the most recent assistant text.
    const assistantReply =
      [...state.lastMessages].reverse().find((m) => m.role === 'assistant')?.content ?? '';

    // Strip the folded [Attachments] block so a pasted image never leaks a raw
    // path into the status prompt; an attachment-only turn passes a short note.
    const parsed = parseAttachmentBlock(userPrompt);
    const lastUserMessage = parsed
      ? parsed.text.trim() !== ''
        ? parsed.text.trim()
        : '(image attachment)'
      : userPrompt;

    const folder = state.folder;
    void (async () => {
      try {
        const status = await gen({
          chatId,
          lastUserMessage,
          assistantReply,
          folder,
        });
        if (status === null) {
          this.opts.logger.warn(
            { chatId },
            'status generation produced nothing; leaving previous status unchanged',
          );
          return;
        }
        const cur = this.chatState.get(chatId);
        if (!cur) return;
        // A newer turn may have started meanwhile — only apply if the chat is
        // still idle (this summary describes a settled turn, not a running one).
        if (cur.activity !== 'idle') return;
        // A status the AGENT declared outranks one a model inferred. The agent
        // said it is blocked on the user; a summariser reading the transcript a
        // moment later is not entitled to decide it is `complete` and drop the
        // chat back out of the list.
        if (cur.declaredStatus !== null) return;
        cur.statusSummary = status.summary;
        cur.statusKind = status.kind;
        this.emitState(chatId);
        this.opts.logger.info({ chatId, kind: status.kind }, 'chat status summary generated');
      } catch (err) {
        this.opts.logger.warn(
          { chatId, err },
          'status generation failed; leaving status unchanged',
        );
      }
    })();
  }

  /** Write the task list to meta.json so it survives a host restart. */
  private persistTodos(chatId: string, todos: TodoItem[]): void {
    this.opts.metaStore.update(chatId, (m) => ({ ...m, todos }));
  }

  /**
   * patch/todo.md § "todo list". Mirror a native TodoWrite tool call's list onto
   * chat state and re-emit chat.state so surfaces show what the agent is working
   * through. NO FALLBACK: if the args aren't the TodoWrite shape the existing
   * list is left untouched (a warning is logged), never overwritten with junk.
   */
  private mirrorTodoWrite(chatId: string, args: unknown): void {
    if (isReservedSpecialThread(chatId)) return;
    const state = this.chatState.get(chatId);
    if (!state) return;
    const todos = parseTodoWriteArgs(args);
    if (todos === null) {
      this.opts.logger.warn({ chatId }, 'TodoWrite args unrecognised; leaving todo list unchanged');
      return;
    }
    state.todos = keepCompletedHistory(carryTodoAttachments(todos, state.todos), state.todos);
    this.persistTodos(chatId, state.todos);
    state.lastUpdated = this.opts.now();
    this.emitState(chatId);
  }

  /**
   * patch/todo.md § "todo list". Called when a turn settles idle: if the agent's
   * todo list still has a pending item, fire the next one back into the chat as a
   * fresh `[todo]`-prefixed turn so the agent works its list one focused turn at
   * a time. The `lastFiredTodo` guard (see `selectNextTodo`) stops it re-firing a
   * head item the agent left incomplete — that would nag it in a loop and
   * steamroll the user; that item is marked in progress instead, so the list
   * stops claiming a turn was never spent on it. Fire-and-forget (starts a new
   * turn), like the self-wake delivery.
   */
  private maybeAdvanceTodos(chatId: string): void {
    if (!this.opts.autoAdvanceTodos) return;
    if (isReservedSpecialThread(chatId)) return;
    const state = this.chatState.get(chatId);
    if (!state) return;
    const decision = selectNextTodo(state.todos, state.lastFiredTodo);
    if (decision.action === 'clear') {
      state.lastFiredTodo = null;
      return;
    }
    if (decision.action === 'stalled') {
      // A whole turn ran on this item and it came back incomplete. Not re-fired
      // (see above) and NEVER auto-completed — but it has demonstrably been
      // started, so leaving it reading `pending` on every surface is a lie.
      // Promote it to in progress; the agent's own next TodoWrite still wins.
      const started = markTodoStarted(state.todos, decision);
      if (started === null) return;
      state.todos = started;
      this.persistTodos(chatId, started);
      state.lastUpdated = this.opts.now();
      this.emitState(chatId);
      this.opts.logger.info(
        { chatId, todo: decision.text },
        'todo turn settled without completing its item; marked in progress, not re-fired',
      );
      return;
    }
    state.lastFiredTodo = { text: decision.text, occurrence: decision.occurrence };
    void (async () => {
      try {
        await this.sendInput({
          chatId,
          // The bare `[todo] x` line never told the agent that x is one of its
          // own TodoWrite items, so it had no cue to close the item out when the
          // turn finished. The reminder is stripped from the persisted turn, so
          // surfaces still show only `[todo] x`.
          message: buildTodoFireNote(decision.text) + `${TODO_PREFIX}${decision.text}`,
          localId: randomUUID(),
          ...(decision.attachments ? { attachments: decision.attachments } : {}),
          // spec/09 § Whose turn it was — the host is advancing the list on
          // the agent's behalf. One request from the user became many turns;
          // notifying per item would notify per item rather than per request.
          origin: 'machine',
        });
      } catch (err) {
        this.opts.logger.warn({ chatId, err }, 'todo auto-advance failed to fire next item');
      }
    })();
  }

  /**
   * spec/04 § Goals. Called at every turn settle on a chat with an active
   * goal. Skips (and arms a poll to retry) while `patch_watch` tasks are still
   * running — "Evaluation waits... and runs after they finish". Otherwise asks
   * the evaluator. Fire-and-forget like `maybeCheckAgentResponseHooks`.
   */
  private maybeEvaluateGoal(chatId: string): void {
    const evaluator = this.opts.evaluateGoal;
    if (!evaluator) return;
    if (isReservedSpecialThread(chatId)) return;
    const state = this.chatState.get(chatId);
    if (!state || state.goal === null) return;
    if (state.goalProgress?.pausedByStop) return;
    if (state.status !== 'active') {
      this.opts.logger.warn(
        { chatId, status: state.status },
        'goal evaluation skipped: chat is not active',
      );
      return;
    }

    // A running delegate is work this chat is waiting on, exactly like a watch:
    // judging the goal now would call an idle parent done while it is in flight.
    // Every deferral is logged at warn level once per episode (not per 15 s
    // poll) with its reason; the poll re-checks until the blocker clears.
    const watches = this.watch.count(chatId);
    const delegates = this.hasRunningDelegates(chatId);
    const pendingPermission = this.hasPendingPermission(chatId);
    // A time check-in that has come due is not held back by running watches or
    // delegates: a watcher that never ends must not stop the goal being checked
    // for ever. A pending permission still defers — the user is the blocker.
    const checkInEveryNow = state.goalCheckInEvery;
    const checkInDue =
      checkInEveryNow !== null &&
      checkInEveryNow.unit === 'minutes' &&
      this.opts.now() - state.goalCheckInLastAt >= checkInEveryNow.n * 60_000;
    if ((watches > 0 || delegates) && checkInDue && !pendingPermission) {
      this.opts.logger.warn(
        { chatId, runningWatches: watches, runningDelegates: delegates },
        'goal check-in due: evaluating despite background work',
      );
    } else if (watches > 0 || delegates || pendingPermission) {
      if (!this.goalDeferLogged.has(chatId)) {
        this.goalDeferLogged.add(chatId);
        this.opts.logger.warn(
          { chatId, runningWatches: watches, runningDelegates: delegates, pendingPermission },
          'goal evaluation deferred: waiting on ' +
            [
              watches > 0 ? 'a running patch_watch task' : null,
              delegates ? 'a running delegated agent' : null,
              pendingPermission ? 'a pending permission request' : null,
            ]
              .filter(Boolean)
              .join(' and ') +
            '; re-checking until it clears',
        );
      }
      this.armGoalWatchPoll(chatId);
      return;
    }
    if (this.goalDeferLogged.delete(chatId)) {
      this.opts.logger.warn({ chatId }, 'goal evaluation unblocked; evaluating now');
    }

    const condition = state.goal;
    const transcript = renderGoalTranscript(state.lastMessages);
    const userScope = renderUserScope(state.lastMessages);
    const agentStatement = renderAgentStatement(state.lastMessages);
    const turnsEvaluated = (state.goalProgress?.turnsEvaluated ?? 0) + 1;
    const folder = state.folder;
    const chatModel = state.model;
    const background = this.describeBackgroundForGoal(chatId);
    const recentTools = this.goalToolSummary(chatId);
    // spec/04 § Goals — check-in: on its cadence the same call also says whether
    // the work is on track.
    const checkInEvery = state.goalCheckInEvery;
    const checkIn =
      checkInEvery !== null &&
      (checkInEvery.unit === 'turns'
        ? state.goalCheckInTurnsSince + 1 >= checkInEvery.n
        : this.opts.now() - state.goalCheckInLastAt >= checkInEvery.n * 60_000);
    this.goalEvalsInFlight.add(chatId);
    void (async () => {
      try {
        const result = await evaluator({
          chatId,
          condition,
          transcript,
          turnsEvaluated,
          folder,
          background,
          recentTools,
          userScope,
          agentStatement,
          ...(checkIn ? { checkIn: true } : {}),
          ...(chatModel ? { chatModel } : {}),
        });
        const reviewed = result
          ? await this.reviewImpossibleVerdict(chatId, result, {
              condition,
              transcript,
              turnsEvaluated,
              folder,
              background,
              recentTools,
              userScope,
              agentStatement,
              ...(chatModel ? { chatModel } : {}),
            })
          : null;
        this.settleGoalEvaluation(chatId, condition, turnsEvaluated, reviewed);
      } catch (err) {
        this.opts.logger.warn({ chatId, err }, 'goal evaluation failed');
        this.noteGoalEvalFailure(chatId, err instanceof Error ? err.message : String(err));
      } finally {
        this.goalEvalsInFlight.delete(chatId);
        // A verdict that left the goal open and queued nothing leaves the chat stranded.
        this.watchForStrandedSnooze(chatId);
      }
    })();
  }

  /**
   * spec/04 § Goals — impossible. An "impossible" verdict is checked a second
   * time before it can end a goal: when the only obstacle is something the user
   * must do or supply, it becomes `blocked` (the goal waits for them). Returns
   * the result to act on, or null when the review gave no answer (NO FALLBACK:
   * the goal is not ended on an unreviewed "impossible").
   */
  private async reviewImpossibleVerdict<
    R extends { verdict: string; reason: string; onTrack?: unknown; onTrackReason?: unknown },
  >(
    chatId: string,
    result: R,
    base: {
      condition: string;
      transcript: string;
      turnsEvaluated: number;
      folder: string;
      background: string;
      userScope: string;
      agentStatement: string;
      recentTools?: string;
      chatModel?: string;
    },
  ): Promise<R | null> {
    if (result.verdict !== 'impossible') return result;
    const evaluator = this.opts.evaluateGoal;
    if (!evaluator) return result;
    const review = await evaluator({
      chatId,
      ...base,
      ...(base.chatModel ? { chatModel: base.chatModel } : {}),
      reviewImpossible: { reason: result.reason },
    });
    if (review === null) return null;
    if (review.verdict === 'blocked')
      return { ...result, verdict: 'blocked', reason: review.reason };
    return result;
  }

  /** Consecutive goal-judge failures per chat; reset by any real verdict. */
  private readonly goalEvalFailures = new Map<string, number>();

  /**
   * A judge that cannot answer must not leave the goal silently unchecked: the
   * chat could stop with the goal unmet and nobody would know. Tell the user
   * once the judge has failed twice running (NO FALLBACK — the goal stays set).
   */
  private noteGoalEvalFailure(chatId: string, why: string): void {
    const n = (this.goalEvalFailures.get(chatId) ?? 0) + 1;
    this.goalEvalFailures.set(chatId, n);
    if (n !== 2) return;
    void this.declareStatus(
      chatId,
      'report',
      `Goal is not being checked: the goal judge failed ${n} turns running (${why}). The chat may stop without meeting its goal.`,
      { keepSnoozed: true },
    ).catch((err) => {
      this.opts.logger.warn({ chatId, err }, 'goal judge failure: declareStatus failed');
    });
  }

  /**
   * What the host actually knows about this chat's background work, for the
   * goal judge. Evaluation only gets here when nothing is running, so this is
   * what lets the judge reject an agent's claim that it is "waiting on" a
   * monitor or background task that has in fact already finished or died.
   */
  private describeBackgroundForGoal(chatId: string): string {
    const recs = this.watch.list(chatId);
    const running = recs.filter((r) => r.status === 'running');
    const delegates = this.chatState
      .list()
      .filter((c) => c.subagent?.parentChatId === chatId && c.subagent.outcome === undefined);
    const wake = this.wake.peek(chatId);
    const lines: string[] = [];
    for (const r of running) lines.push(`- RUNNING watch: ${r.description}`);
    for (const d of delegates)
      lines.push(`- RUNNING delegated agent: ${d.subagent?.label ?? d.chatId}`);
    if (wake !== null) {
      lines.push(
        `- PENDING ${wake.every !== undefined ? 'recurring wake (loop)' : 'wake'} due ${spokenTime(wake.fireAt, Date.now(), accountTimeZone())}: ${wake.message.slice(0, 120)}`,
      );
    }
    const ended = recs
      .filter((r) => r.status !== 'running')
      .slice(0, 5)
      .map(
        (r) =>
          `- ended watch: ${r.description}: ${r.status} (exit ${r.exitCode ?? 'unknown'}${r.signal ? `, signal ${r.signal}` : ''})`,
      );
    if (lines.length === 0 && ended.length === 0) {
      return 'No background tasks or monitors are running or have run.';
    }
    const head =
      lines.length > 0
        ? `Running or pending now:\n${lines.join('\n')}`
        : 'Nothing is running or pending now.';
    return ended.length > 0 ? `${head}\nRecently ended:\n${ended.join('\n')}` : head;
  }

  private recordGoalToolActivity(
    chatId: string,
    r: { name: string; callId: string; result: unknown; isError?: boolean },
  ): void {
    const key = `${chatId}:${r.callId}`;
    const args = this.goalToolArgs.get(key);
    this.goalToolArgs.delete(key);
    const list = this.goalToolActivity.get(chatId) ?? [];
    list.push({
      name: r.name,
      args: args ?? '',
      result: clip(textOf(r.result), 400),
      isError: r.isError === true,
    });
    if (list.length > 15) list.splice(0, list.length - 15);
    this.goalToolActivity.set(chatId, list);
  }

  private goalToolSummary(chatId: string): string {
    return renderToolActivity(this.goalToolActivity.get(chatId) ?? []);
  }

  /** Re-check `maybeEvaluateGoal` once this chat's `patch_watch` tasks finish. */
  private armGoalWatchPoll(chatId: string): void {
    if (this.goalWatchPollTimers.has(chatId)) return;
    const state = this.chatState.get(chatId);
    if (state) state.goalEvalAwaitingWatches = true;
    const timer = setTimeout(() => {
      this.goalWatchPollTimers.delete(chatId);
      const cur = this.chatState.get(chatId);
      if (!cur || cur.goal === null) return;
      cur.goalEvalAwaitingWatches = false;
      this.maybeEvaluateGoal(chatId);
    }, this.opts.goalWatchPollMs ?? GOAL_WATCH_POLL_MS);
    timer.unref?.();
    this.goalWatchPollTimers.set(chatId, timer);
  }

  /**
   * Act on the evaluator's answer (spec/04 § Goals). `null` (a failure) is
   * NO FALLBACK — the goal is left exactly as it was, logged, and the next
   * settle tries again. A stale answer (the goal changed/cleared while the
   * model call was in flight) is dropped.
   */
  private settleGoalEvaluation(
    chatId: string,
    condition: string,
    turnsEvaluated: number,
    result: {
      verdict: 'met' | 'not_met' | 'refused' | 'blocked' | 'waiting' | 'impossible';
      reason: string;
      onTrack?: 'on_track' | 'off_track';
      onTrackReason?: string;
    } | null,
  ): void {
    const state = this.chatState.get(chatId);
    if (!state || state.goal !== condition) return;
    // The chat was archived or deleted while the judge was thinking: a
    // continuation turn now would be a host message, which un-archives it.
    if (state.status !== 'active') {
      this.opts.logger.warn(
        { chatId, status: state.status },
        'goal verdict dropped: chat not active (goal stays set but nothing re-checks until the chat is active and a turn settles)',
      );
      return;
    }
    // The user stopped the chat while the judge was thinking: drop the verdict
    // so no resubmit restarts it. Judged again once a turn starts and settles.
    if (state.goalProgress?.pausedByStop) return;
    if (result === null) {
      this.opts.logger.warn({ chatId }, 'goal evaluation produced nothing; trying again next turn');
      this.noteGoalEvalFailure(chatId, 'the judge gave no answer');
      return;
    }
    this.goalEvalFailures.delete(chatId);
    const now = this.opts.now();
    const progress = state.goalProgress;
    state.goalProgress = {
      startedAt: progress?.startedAt ?? now,
      turnsEvaluated,
      tokensSpent: progress?.tokensSpent ?? 0,
      lastVerdict:
        result.verdict === 'not_met' ||
        result.verdict === 'refused' ||
        result.verdict === 'blocked' ||
        result.verdict === 'waiting'
          ? 'not_met'
          : null,
      lastReason: result.reason,
      ...(progress?.lastCheckIn !== undefined ? { lastCheckIn: progress.lastCheckIn } : {}),
    };
    if (state.goalCheckInEvery !== null) state.goalCheckInTurnsSince += 1;
    if (result.onTrack !== undefined && result.onTrackReason !== undefined) {
      state.goalCheckInTurnsSince = 0;
      state.goalCheckInLastAt = now;
      this.opts.metaStore.update(chatId, (m) => ({ ...m, goalCheckInLastAt: now }));
      state.goalProgress.lastCheckIn = {
        at: now,
        status: result.onTrack,
        reason: result.onTrackReason,
      };
      if (result.onTrack === 'off_track' && result.verdict !== 'met') {
        void this.declareStatus(
          chatId,
          'report',
          `Goal check-in: off track. ${result.onTrackReason}`,
          { keepSnoozed: true },
        ).catch((err) => {
          this.opts.logger.warn({ chatId, err }, 'goal check-in: declareStatus failed');
        });
      }
    }

    if (result.verdict === 'waiting') {
      // The agent is waiting on an outside party, not the user. Hold the goal
      // with no question, no notification and no nudge: it is judged again when
      // the next turn settles. If nothing is left that could wake the chat, the
      // stranded check says so.
      state.goalRefusalStreak = 0;
      state.goalProgress = { ...state.goalProgress, waitingOnOthers: true, waitingOnUser: false };
      this.emitState(chatId);
      return;
    }

    if (result.verdict === 'blocked') {
      // spec/04 § Goals — the agent needs something only the user can give. Hold
      // the goal (no resubmit: nothing the agent can do), put the chat in front of
      // the user as a question, and carry on when their next turn starts.
      state.goalRefusalStreak = 0;
      // Waiting on something outside (a watch, an agent, a wake it set itself) is
      // not waiting on the user: that will wake the chat on its own, and there is
      // nothing for the user to do, so no "needs you" is raised.
      if (
        this.watch.count(chatId) > 0 ||
        this.hasRunningDelegates(chatId) ||
        this.wake.peek(chatId) !== null
      ) {
        this.emitState(chatId);
        return;
      }
      state.goalProgress = { ...state.goalProgress, waitingOnUser: true };
      this.emitState(chatId);
      void this.declareStatus(chatId, 'question', `Goal waiting on you: ${result.reason}`).catch(
        (err) => {
          this.opts.logger.warn({ chatId, err }, 'goal waiting on user: declareStatus failed');
        },
      );
      return;
    }

    if (result.verdict === 'refused') {
      state.goalRefusalStreak += 1;
      if (state.goalRefusalStreak >= this.goalRefusalLimit) {
        // Deadlock: the agent keeps declining. Stop pushing, keep the goal, and
        // put the chat in front of the user.
        state.goalRefusalStreak = 0;
        this.emitState(chatId);
        void this.declareStatus(
          chatId,
          'report',
          `Goal deadlocked: the agent declined ${this.goalRefusalLimit} times running. ${result.reason}`,
        ).catch((err) => {
          this.opts.logger.warn({ chatId, err }, 'goal deadlock guard: declareStatus failed');
        });
        // Needs the user: the one case besides met/impossible that ends a goal chat's snooze.
        this.wakeFromSnooze(chatId);
        this.opts.logger.warn(
          { chatId, limit: this.goalRefusalLimit },
          'goal deadlock guard tripped; chat surfaced instead of pushed',
        );
        return;
      }
    } else if (result.verdict === 'not_met') {
      state.goalRefusalStreak = 0;
    }

    if (result.verdict === 'not_met' || result.verdict === 'refused') {
      this.emitState(chatId);
      // A turn is already running, so the agent is not stopping; the goal is
      // re-evaluated when that turn settles. Nudging now would only queue noise.
      if (this.isTurnRunning(chatId)) return;
      void this.sendInput({
        chatId,
        message: buildGoalNotMetMessage(condition, result.reason),
        localId: randomUUID(),
        // spec/09 § Whose turn it was — the host continuing the goal on its
        // own behalf, not the user. spec/04 § Hidden — `fromUser` omitted, so
        // a hidden/job chat stays hidden.
        origin: 'machine',
        goalTrigger: { reason: result.reason },
      }).catch((err) => {
        this.opts.logger.warn({ chatId, err }, 'goal not-met resubmit failed to send');
      });
      return;
    }

    // met / impossible — the goal is finished. Clear it, record it for the
    // chat header, and append a quiet transcript marker (no new agent turn).
    const startedAt = state.goalProgress.startedAt;
    const tokens = state.goalProgress.tokensSpent;
    // spec/04 § Goals — sequence: `met` starts the next queued goal, with the
    // same cadences; `impossible` stops the sequence (the rest are not started).
    const upcoming = result.verdict === 'met' ? state.goalQueue : [];
    const unstarted = result.verdict === 'met' ? 0 : state.goalQueue.length;
    const carried = { remindEvery: state.goalReminderEvery, checkInEvery: state.goalCheckInEvery };
    state.goal = null;
    state.goalQueue = [];
    state.goalReminderEvery = null;
    state.goalCheckInEvery = null;
    state.goalProgress = null;
    state.goalRefusalStreak = 0;
    state.lastGoal = {
      condition,
      startedAt,
      endedAt: now,
      turns: turnsEvaluated,
      tokens,
      outcome: result.verdict,
      reason: result.reason,
    };
    state.lastUpdated = now;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      goal: null,
      goalQueue: [],
      goalReminderEvery: null,
      goalCheckInEvery: null,
      lastGoal: state.lastGoal,
      updatedAt: now,
    }));
    const seq = this.bumpSeq(chatId);
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: buildGoalOutcomeMessage(result.verdict, result.reason),
      seq,
      createdAt: now,
    });
    // With a goal queued the next one is armed below and emits then: emitting
    // here would show the chat with no goal for a moment, and an
    // until-complete snooze would wake between goals of the sequence.
    if (upcoming.length === 0) this.emitState(chatId);
    if (result.verdict === 'impossible') {
      const tail =
        unstarted > 0
          ? ` The ${unstarted} goal${unstarted === 1 ? '' : 's'} queued after it ${unstarted === 1 ? 'was' : 'were'} not started.`
          : '';
      void this.declareStatus(chatId, 'report', `Goal impossible: ${result.reason}${tail}`).catch(
        (err) => {
          this.opts.logger.warn({ chatId, err }, 'goal impossible: declareStatus failed');
        },
      );
    }
    // 'met' with nothing queued needs nothing further — the ordinary
    // turn-complete path already rings the normal done notification for a turn
    // that was not resubmitted.
    const [next, ...rest] = upcoming;
    if (next !== undefined) {
      this.armGoal(chatId, next, { then: rest, ...carried });
      if (this.isTurnRunning(chatId)) return;
      void this.sendInput({
        chatId,
        message: next,
        localId: randomUUID(),
        origin: 'machine',
        goalTrigger: { reason: 'Previous goal met. Starting the next goal in the sequence.' },
      }).catch((err) => {
        this.opts.logger.warn({ chatId, err }, 'goal sequence: next goal failed to send');
      });
    }
  }

  /**
   * spec/20-hooks.md § On the agent's response. Called at every turn settle
   * (gated on `opts.checkAgentResponseHooks`). Resets the loop-guard counter
   * unless this very settle was itself a `block` resubmit the host fired a
   * moment ago, then asks the server which `agent_response` hooks match —
   * `handleHookAgentResponseOutcome` (below) acts on the answer once it
   * lands. Fire-and-forget: the server round-trip never delays the surface,
   * since the turn it is judging has already settled.
   */
  private maybeCheckAgentResponseHooks(chatId: string): void {
    if (!this.opts.checkAgentResponseHooks) return;
    const state = this.chatState.get(chatId);
    if (!state) return;
    const wasResubmit = state.turnWasHookResubmit;
    state.turnWasHookResubmit = false;
    if (!wasResubmit) state.consecutiveHookBlocks = 0;

    const reply = [...state.lastMessages].reverse().find((m) => m.role === 'assistant')?.content;
    const tally = this.hookToolTally.get(chatId);
    this.hookToolTally.delete(chatId);
    const checkId = randomUUID();
    state.pendingAgentResponseCheckId = checkId;
    this.emit({
      type: 'hook.agent_response_check_request',
      hostId: this.opts.hostId,
      chatId,
      checkId,
      folder: state.folder,
      specialThread: isReservedSpecialThread(chatId),
      reply: reply ?? '',
      toolCallsSummary: Daemon.describeHookToolTally(tally),
    });
  }

  /**
   * spec/20-hooks.md § On the agent's response. The server's answer to the
   * `hook.agent_response_check_request` above: every matching hook's own
   * result, unaggregated — the host (not the server) decides what each
   * means for the chat. A `block` wins over an `advise` in the same batch,
   * matching the user-message card's own stacking rule (spec/20-hooks.md §
   * On the user's message).
   */
  handleHookAgentResponseOutcome(event: HookAgentResponseOutcomeEvent): void {
    const state = this.chatState.get(event.chatId);
    if (!state) return;
    // A slow round-trip answering a check a NEWER settle has already
    // superseded — the newer check's own outcome is what gets acted on.
    if (state.pendingAgentResponseCheckId !== event.checkId) return;
    state.pendingAgentResponseCheckId = null;

    // A failed/timed-out hook is never resubmitted (unlike a `block`, there
    // is nothing to redo) but must not be silent either — deferred onto the
    // chat's next turn exactly like an `advise`, so it still draws a visible
    // disclosure (labelled "Hook failed" — `history.ts`'s
    // `labelSystemReminder`) without forcing anything.
    for (const r of event.results) {
      if (r.status === 'ok') continue;
      this.opts.logger.warn(
        { chatId: event.chatId, hookId: r.hookId, hookName: r.hookName, error: r.error },
        'agent_response hook failed or timed out — not resubmitted',
      );
      state.pendingHookAdvice.push({
        hookId: r.hookId,
        hookName: r.hookName,
        analysis: r.error ?? 'failed with no reason given',
        failed: true,
      });
    }

    const blocking = event.results.filter((r) => r.status === 'ok' && r.decision === 'block');
    if (blocking.length === 0) {
      // No block this cycle — an `advise` defers onto the chat's next turn
      // rather than forcing one now (spec/20-hooks.md § On the agent's
      // response: "without forcing a redo").
      const advising = event.results.filter((r) => r.status === 'ok' && r.decision === 'advise');
      for (const a of advising) {
        state.pendingHookAdvice.push({
          hookId: a.hookId,
          hookName: a.hookName,
          analysis: a.analysis ?? '',
          ...(a.suggestion !== undefined ? { suggestion: a.suggestion } : {}),
        });
      }
      return;
    }

    if (state.consecutiveHookBlocks >= HOOK_BLOCK_LOOP_LIMIT) {
      const summary = blocking
        .map((b) => `"${b.hookName}": ${b.analysis ?? ''}`)
        .join(' · ')
        .slice(0, 300);
      state.consecutiveHookBlocks = 0;
      // `declareStatus` (spec/04 § Current status) is the one place a
      // `report` is persisted, un-hides/un-archives the chat, and emits —
      // the same "needs attention" claim the agent's own `patch_surface`
      // makes, just made by the host on a hook's behalf this time.
      void this.declareStatus(event.chatId, 'report', summary).catch((err) => {
        this.opts.logger.warn(
          { chatId: event.chatId, err },
          'hook loop guard: declareStatus failed',
        );
      });
      this.opts.logger.warn(
        { chatId: event.chatId, limit: HOOK_BLOCK_LOOP_LIMIT },
        'agent_response hook block loop guard tripped; chat surfaced instead of resubmitted',
      );
      return;
    }

    state.consecutiveHookBlocks += 1;
    state.turnWasHookResubmit = true;
    void this.sendInput({
      chatId: event.chatId,
      message: buildHookBlockMessage(blocking),
      localId: randomUUID(),
      // spec/09 § Whose turn it was — the host redoing this on the hook's
      // behalf, not the user. spec/04 § Hidden — `fromUser` omitted, so a
      // hidden chat stays hidden (spec/20-hooks.md: "a block resubmits the
      // same way" for a hidden/job chat).
      origin: 'machine',
      // spec/14 § Agent-response hooks — same quiet furniture treatment as a
      // job trigger turn, not a user bubble.
      hookTrigger: { hooks: blocking.map((b) => ({ hookId: b.hookId, hookName: b.hookName })) },
    }).catch((err) => {
      this.opts.logger.warn({ chatId: event.chatId, err }, 'hook block resubmit failed to send');
    });
  }

  /**
   * The API refused this host's Claude credential (spec/10-auth.md § Backend
   * credentials). Reported exactly like a credential that was missing at the
   * gate: `host.unauthenticated` so Settings and the disconnected banner stop
   * claiming this host is signed in, plus a `chat.error` in words so the turn
   * doesn't just vanish. The raw API JSON stays in the log — it names no action
   * the person reading the chat can take. Callers settle the chat's activity.
   */
  /**
   * A message the server held for this host while it was offline expired
   * undelivered (spec/12 § Host-offline UX). Said in the chat as a logged
   * `chat.error`, so it is part of the chat's record rather than only a notice
   * the server sent surfaces at the time. A chat this host no longer has is
   * logged and left: there is nowhere to write it.
   */
  recordHeldInputExpired(chatId: string, text: string, hostName: string): void {
    if (!this.chatState.get(chatId)) {
      this.opts.logger.warn(
        { chatId },
        'held message expired for a chat this host does not have — nothing to record it in',
      );
      return;
    }
    this.emit({
      type: 'chat.error',
      chatId,
      error: { code: 'held_message_expired', message: heldMessageExpiredText(hostName, text) },
      seq: this.bumpSeq(chatId),
    });
  }

  /**
   * The provider's own way of refusing this host's credential, when `message`
   * is it (the chat's provider traits, spec/02 § Provider adapters).
   */
  private credentialRejectionOf(chatId: string, message: string): CredentialRejection | undefined {
    const traits = harnessTraitsForModel(this.chatState.get(chatId)?.model);
    return traits.credentialRejection?.matches(message) ? traits.credentialRejection : undefined;
  }

  private emitCredentialRejected(
    chatId: string,
    rawMessage: string,
    userMessageSeq?: number,
  ): void {
    const traits = harnessTraitsForModel(this.chatState.get(chatId)?.model);
    const rejection = traits.credentialRejection!;
    this.emit({
      type: 'host.unauthenticated',
      hostId: this.opts.hostId,
      backendId: traits.backendId,
      reason: rejection.reason(rawMessage),
    });
    this.emit({
      type: 'chat.error',
      chatId,
      error: { code: rejection.code, message: rejection.message(this.opts.hostId) },
      seq: this.bumpSeq(chatId),
      ...(userMessageSeq !== undefined ? { causeSeq: userMessageSeq } : {}),
    });
    this.opts.logger.error(
      { chatId, rawMessage, backendId: traits.backendId },
      "the provider rejected this host's credential; treating as unauthenticated (NO API-key fallback)",
    );
  }

  /**
   * Chats whose current turn has produced something REAL — genuine model output
   * or a tool call — as opposed to nothing but injected notices.
   *
   * The safety net behind the error detection, for the failure mode that has now
   * bitten twice: Claude Code reporting a failure in a way patch does not
   * recognise, so the turn settles green having done nothing. Every specific
   * marker we key on can only catch a failure someone has already seen; this
   * catches the SHAPE of it — a turn that claims success while producing nothing.
   *
   * It WARNS rather than failing the turn. A false positive here would kill
   * legitimate work (a turn that only compacted, an older CLI reporting no usage),
   * and the point is to make the unknown case visible, not to guess at it.
   */
  private readonly turnDidSomething = new Set<string>();

  private handleEnvelope(chatId: string, env: SdkEnvelope, userMessageSeq?: number): void {
    // Model output: the provider accepted the turn, so a released chat behind
    // it in the resume line may start (`drainResumeBacklog`).
    if (
      env.type === 'assistant' ||
      env.type === 'assistant_delta' ||
      env.type === 'tool_use' ||
      env.type === 'result'
    ) {
      this.admitResume(chatId);
    }
    // The harness's own id for this message rides on every history record the
    // envelope produces (`logEmitted`), and only for as long as it is handled.
    const sessionForRef = env.sessionId ?? this.chatState.get(chatId)?.sessionId;
    if (env.nativeId !== undefined && sessionForRef) {
      this.envelopeRefs.set(chatId, {
        harness: this.harnessOf(chatId),
        sessionId: sessionForRef,
        id: env.nativeId,
      });
    }
    try {
      this.handleEnvelopeInner(chatId, env, userMessageSeq);
    } finally {
      this.envelopeRefs.delete(chatId);
    }
    this.noteContext(chatId, env);
  }

  /** The API model id behind each chat's latest context reading, to match the result's window. */
  private readonly contextModel = new Map<string, string>();

  /**
   * Fold one envelope into the chat's context reading (spec/14 § Composer —
   * context ring; contextUsage.ts says where each half comes from). Emitted as
   * it moves, so the ring fills during a long turn, and written to meta when
   * the turn's result lands rather than on every request.
   */
  private noteContext(chatId: string, env: SdkEnvelope): void {
    const s = this.chatState.get(chatId);
    if (!s) return;
    if (env.type === 'result') {
      if (!s.context) return;
      const windowTokens = resultContextWindow(env.raw, this.contextModel.get(chatId));
      if (windowTokens !== undefined) s.context = { ...s.context, windowTokens };
      const context = s.context;
      this.opts.metaStore.update(chatId, (m) => ({ ...m, context }));
      this.emitState(chatId);
      return;
    }
    // A compaction boundary replaces the whole context: the reading from before
    // it is stale. Take the reported post-count, or clear the reading until the
    // next request reports a real one — never leave the pre-compaction figure up.
    if (env.compaction) {
      const { postTokens } = env.compaction;
      const windowTokens = s.context?.windowTokens;
      s.context =
        postTokens === undefined
          ? undefined
          : {
              usedTokens: postTokens,
              ...(windowTokens !== undefined ? { windowTokens } : {}),
              at: this.opts.now(),
            };
      this.emitState(chatId);
      return;
    }
    const reading = assistantContextTokens(env.raw);
    if (!reading) return;
    // One message fans out into several envelopes carrying the same reading.
    if (s.context?.usedTokens === reading.tokens) return;
    // spec/04 § Goals — bar contents: each new reading is one real request's
    // worth of input tokens, so summing them while a goal is active approximates
    // its running spend. The evaluator's own one-shot calls run outside this
    // chat's session and never reach `noteContext`, so this counts only the
    // chat's own turns — the spend actually driving the goal forward.
    if (s.goal !== null && s.goalProgress) {
      s.goalProgress = {
        ...s.goalProgress,
        tokensSpent: s.goalProgress.tokensSpent + reading.tokens,
      };
    }
    // A different model has a different window: the old one no longer applies.
    const previousModel = this.contextModel.get(chatId);
    // Unknown on either side (a restart forgets the model) keeps the persisted window.
    const sameModel =
      reading.model === undefined || previousModel === undefined || reading.model === previousModel;
    if (reading.model !== undefined) this.contextModel.set(chatId, reading.model);
    const windowTokens = sameModel ? s.context?.windowTokens : undefined;
    s.context = {
      usedTokens: reading.tokens,
      ...(windowTokens !== undefined ? { windowTokens } : {}),
      at: this.opts.now(),
    };
    this.emitState(chatId);
  }

  /** Claude Code uuids of synthetic replies already shown, per chat. */
  private readonly syntheticShown = new Map<string, Set<string>>();

  /**
   * Show a reply Claude Code wrote itself as a muted `synthetic` system line
   * (spec/02 § Per-turn process). It reaches the host one of two ways — over
   * the SDK stream, or only as an entry written to the session mirror (the
   * resume placeholder never streams) — and when both carry it, the uuid keeps
   * it to one line.
   */
  private emitSyntheticNotice(chatId: string, text: string, uuid: string | undefined): void {
    if (uuid !== undefined) {
      let shown = this.syntheticShown.get(chatId);
      if (!shown) {
        shown = new Set();
        this.syntheticShown.set(chatId, shown);
      }
      if (shown.has(uuid)) return;
      shown.add(uuid);
    }
    this.opts.logger.warn(
      { chatId, text: text.slice(0, 200) },
      'synthetic assistant message shown as an agent notice — the CLI generated it, the model did not',
    );
    // Not pushed onto chat state: that list is the conversation as the agent
    // had it, and this line is not part of it.
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: text,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
      synthetic: true,
    });
  }

  private handleEnvelopeInner(chatId: string, env: SdkEnvelope, userMessageSeq?: number): void {
    if (env.sessionId) {
      const cur = this.chatState.get(chatId);
      if (cur && cur.sessionId !== env.sessionId) {
        // spec/04 § History — the chat moved onto a new harness session. Its
        // first, a fork's own, or one the harness rotated to on its own
        // (/clear, /compact).
        const fork = this.runningForks.get(chatId);
        const previous = cur.sessionId;
        this.logRecord(
          chatId,
          {
            k: 'session',
            harness: this.harnessOf(chatId),
            model: cur.model ?? null,
            sessionId: env.sessionId,
            reason: fork ? 'fork' : previous === undefined ? 'start' : 'rotate',
            ...(fork
              ? {
                  seed: {
                    throughNativeId: fork.throughNativeId,
                    ...(previous !== undefined ? { parentSessionId: previous } : {}),
                  },
                }
              : {}),
          },
          { sync: true },
        );
        cur.sessionId = env.sessionId;
        cur.sessionAccountId = this.runningOnAccount.get(chatId);
        const sessionFromSeq =
          userMessageSeq ?? Math.max(0, this.chatLog.recordedHighWater(chatId));
        this.opts.metaStore.update(chatId, (m) => ({
          // A session the provider moved to on its own was handed nothing, and
          // has not been told what it is missing.
          ...(previous !== undefined
            ? { ...m, sessionCarried: undefined, managerPromptNoted: undefined }
            : m),
          sessionId: env.sessionId,
          sessionFromSeq,
          sessionStartedAt: this.opts.now(),
          ...(cur.sessionAccountId !== undefined ? { sessionAccountId: cur.sessionAccountId } : {}),
          // spec/04 § Branching — `sessionId` always mirrors the ACTIVE
          // branch's session, so a session id captured here (a first turn, or a
          // fork's brand-new session) belongs to whichever track is active.
          // Without this a forked track would never learn its own session and
          // switching back to it would be impossible.
          ...(m.branches && m.activeBranchId
            ? {
                branches: m.branches.map((b) =>
                  b.branchId === m.activeBranchId ? { ...b, sessionId: env.sessionId } : b,
                ),
              }
            : {}),
          updatedAt: this.opts.now(),
        }));
      }
    }

    // A `permission` envelope is signalled by the `permission` field being set
    // (the dev mock + real SDK set `type: 'permission'`; some callers omit the
    // type and rely on the field alone). Route it explicitly, regardless of
    // `type`, so the permission path is never silently skipped.
    if (env.permission) {
      this.handlePermissionEnvelope(chatId, env);
      return;
    }

    // A `rateLimit` envelope carries no chat-visible content — report it
    // upstream and keep falling into the switch below, where the `system`
    // case's empty-content check no-ops it as normal.
    if (env.rateLimit) {
      this.opts.onRateLimit?.(chatId, env.rateLimit.scope, env.rateLimit.window);
      // Track the most recent `resetsAt` per chat AND per scope so auto-resume
      // can pick the SOONEST relevant window. A 5-hour session limit resets
      // hours from now; using the 7-day week's resetsAt would park the retry
      // for days, which is Task 1's bug.
      if (env.rateLimit.window.resetsAt !== undefined) {
        const existing = this.lastResetsAtByScope.get(chatId) ?? {};
        this.lastResetsAtByScope.set(chatId, {
          ...existing,
          [env.rateLimit.scope]: env.rateLimit.window.resetsAt,
        });
      }
    }

    // Claude Code landed this turn on `plan` itself (spec/02 § Permission
    // mode's plan-mode exception to `PermissionModeDowngradedError`) — record
    // it as an ordinary mode change instead of refusing the turn. The `system`
    // envelope for this same init message still falls through the switch
    // below and no-ops there (it carries no content).
    if (env.permissionModeAutoDowngrade) {
      this.recordAutomaticPermissionModeChange(chatId, env.permissionModeAutoDowngrade.effective);
    }

    // Anything REAL this turn produced — genuine model output or a tool call.
    // Injected notices are neither, which is what makes "nothing real happened"
    // a usable signal about a turn that claims to have succeeded.
    if (env.type === 'tool_use' || isModelOutput(env.raw)) this.turnDidSomething.add(chatId);

    // The model's thinking goes to the history log only; nothing renders it.
    if (env.thinking !== undefined) {
      const ref = this.envelopeRefs.get(chatId);
      this.logRecord(
        chatId,
        { k: 'thinking', text: env.thinking },
        ref !== undefined ? { nativeRef: ref } : {},
      );
      return;
    }

    switch (env.type) {
      case 'assistant_delta': {
        // Live-only incremental text for an in-flight assistant turn
        // (includePartialMessages). The first delta reserves the seq the
        // finalising `chat.message` will carry; deltas fan out as transient
        // `chat.message_delta` events (no own seq, not persisted, not replayed
        // — the final `chat.message` is the durable record). Empty chunks are
        // skipped so we never reserve a seq for a no-op.
        if (!env.content || env.content.length === 0) return;
        let pending = this.pendingDelta.get(chatId);
        if (!pending) {
          pending = { seq: this.bumpSeq(chatId), text: '' };
          this.pendingDelta.set(chatId, pending);
          // The reply's record lands only when it finalises; hold its seq in
          // the history log now, so a restart mid-stream never reuses it.
          this.logRecord(chatId, { k: 'seq.reserve' }, { seq: pending.seq });
        }
        pending.text += env.content;
        const ev: ChatMessageDeltaEvent = {
          type: 'chat.message_delta',
          chatId,
          messageSeq: pending.seq,
          delta: env.content,
        };
        this.emit(ev);
        return;
      }
      case 'assistant':
      case 'user':
      case 'system': {
        if (!env.content || env.content.length === 0) return;
        // A SYNTHETIC assistant message is not the agent speaking. Claude Code
        // injects them — `model: "<synthetic>"`, zero input tokens — and the
        // one that prompted this guard read "No response requested.", the CLI
        // answering its own `Continue from where you left off.` after a turn
        // died on a usage limit. Patch rendered it as the reply, so a turn that
        // had produced nothing at all looked like a turn that had answered.
        // It is re-emitted as a `system` message flagged `synthetic`, which
        // surfaces draw as a muted Claude Code line: the gap stays visible
        // without the agent's name on it.
        //
        // A compaction notice arrives the same way and IS worth showing, so it
        // is exempted explicitly rather than by reading the prose.
        //
        // `env.raw === undefined` is NOT synthetic — it is a backend that does
        // not carry the SDK message through at all (the mock one, every test
        // that uses it). Dropping on an absent marker would silently delete
        // every reply those produce, which is a far worse failure than the one
        // being fixed: the guard fires only on a message we can positively
        // identify as CLI-generated.
        if (
          env.type === 'assistant' &&
          !env.compaction &&
          env.raw !== undefined &&
          !isModelOutput(env.raw)
        ) {
          // A reserved delta seq would otherwise be stranded, and the next real
          // message would finalise into it.
          this.pendingDelta.delete(chatId);
          this.emitSyntheticNotice(chatId, env.content, rawUuid(env.raw));
          return;
        }
        // If this assistant turn streamed deltas, finalise at the SAME
        // reserved seq rather than allocating a new one — otherwise the
        // durable `chat.message` would land after the deltas at a higher seq
        // and the surface would render the reply twice.
        const pending = env.type === 'assistant' ? this.pendingDelta.get(chatId) : undefined;
        const seq = pending ? pending.seq : this.bumpSeq(chatId);
        if (pending) this.pendingDelta.delete(chatId);
        const role = env.type === 'system' ? 'system' : env.type;
        const ts = this.opts.now();
        const ev: ChatMessageEvent = {
          type: 'chat.message',
          chatId,
          role,
          content: env.content,
          seq,
          createdAt: ts,
          // spec/02 § Context compression — a compaction boundary is a system
          // message that also carries its figures.
          ...(env.compaction ? { compaction: env.compaction } : {}),
        };
        this.chatState.pushMessage(chatId, { role, content: env.content, seq, ts });
        this.emit(ev);
        return;
      }
      case 'tool_use': {
        if (!env.tool) return;
        const seq = this.bumpSeq(chatId);
        const ev: ChatToolCallEvent = {
          type: 'chat.tool_call',
          chatId,
          tool: env.tool.name,
          args: env.tool.args,
          callId: env.tool.callId,
          seq,
          startedAt: Date.now(),
        };
        this.emit(ev);
        this.goalToolArgs.set(`${chatId}:${env.tool.callId}`, clip(textOf(env.tool.args), 160));
        const inFlight = this.toolsInFlight.get(chatId) ?? new Map<string, number>();
        inFlight.set(env.tool.callId, this.opts.now());
        this.repeatFailures.onToolUse(chatId, env.tool.callId, env.tool.name, env.tool.args);
        this.toolsInFlight.set(chatId, inFlight);
        // patch/todo.md § "todo list": mirror the agent's native TodoWrite list
        // onto chat state so surfaces can show it and the turn-settle
        // auto-advance can pick up the next pending item. Gated on the manager
        // being enabled, so default host behaviour is untouched.
        if (this.opts.autoAdvanceTodos && env.tool.name === 'TodoWrite') {
          this.mirrorTodoWrite(chatId, env.tool.args);
        }
        // spec/02 § Permission mode — the agent's own `EnterPlanMode` tool is a
        // real, immediate SDK mode transition, not something that waits on
        // approval the way `ExitPlanMode` below does. Left unrecorded, the
        // chat's displayed mode (and every surface's composer selector reading
        // it) kept saying whatever the chat was configured to — "Bypass
        // permissions" — while the SDK was, in fact, gating every subsequent
        // tool call through `canUseTool`. Stash the mode to restore ONLY if
        // this is a fresh entry (a chat already on `plan` — configured that
        // way, or already mid-plan-mode — has nothing to remember a second time).
        if (env.tool.name === 'EnterPlanMode') {
          // `chatPermissionMode` (not `state.permissionMode` directly), same
          // resolver `runQuery` uses to stamp a turn's mode — it's the one
          // that's always defined, falling back to the host default when the
          // chat has none of its own.
          const configured = this.chatPermissionMode(chatId);
          if (configured !== 'plan' && !this.planModeRestore.has(chatId)) {
            this.planModeRestore.set(chatId, configured);
          }
          this.recordAutomaticPermissionModeChange(chatId, 'plan');
        }
        // spec/14 § File browser — live updates: record which path this call
        // is about now, while its args are still in hand — `tool_result`
        // carries only a callId + return value, never the args back. Only
        // the matching completed result (not this call itself) means the
        // write actually landed, so nothing is emitted yet.
        if (
          env.tool.name === 'Edit' ||
          env.tool.name === 'Write' ||
          env.tool.name === 'NotebookEdit'
        ) {
          const filePath = editToolFilePath(
            env.tool.name,
            (env.tool.args ?? {}) as Record<string, unknown>,
          );
          const rel = filePath ? this.relativeToChatFolder(chatId, filePath) : null;
          if (rel !== null) {
            this.pendingEditToolCalls.set(`${chatId}:${env.tool.callId}`, rel);
          }
        }
        return;
      }
      case 'tool_result': {
        if (!env.toolResult) return;
        // spec/14 § File browser — live updates: the matching `tool_use`
        // (above) is what named the path; consumed here whether the call
        // succeeded or not, so a failed edit never leaves a stale entry
        // behind. Broadcast only fires for a SUCCESSFUL result — a failed
        // Edit/Write/NotebookEdit never touched disk.
        this.toolsInFlight.get(chatId)?.delete(env.toolResult.callId);
        this.recordGoalToolActivity(chatId, env.toolResult);
        const pendingKey = `${chatId}:${env.toolResult.callId}`;
        const changedPath = this.pendingEditToolCalls.get(pendingKey);
        this.pendingEditToolCalls.delete(pendingKey);
        if (changedPath !== undefined && !env.toolResult.isError) {
          this.emit({ type: 'patch.file_changed', chatId, path: changedPath });
        }
        const seq = this.bumpSeq(chatId);
        const ev: ChatToolResultEvent = {
          type: 'chat.tool_result',
          chatId,
          tool: env.toolResult.name,
          callId: env.toolResult.callId,
          // Deliberately passed through byte-for-byte, not flattened to a
          // string. `env.toolResult.result` is `env.toolResult.result` /
          // `b['content']` from the SDK's own `tool_result` message content
          // (`sdkBackend.ts`'s `translateSdkMessage`) — when a tool (e.g.
          // `Read` on an image file) returns Anthropic content blocks, that
          // includes an inline `{ type: 'image', source: {...} } }` block.
          // Preserving the raw structure here is what lets the web surface
          // (`ChatRoute.tsx`'s `imageDataUri`) detect it and render an actual
          // `<img>` instead of a wall of base64 text — see the comment on
          // `ChatToolResultEvent.result` in `packages/wire/src/events.ts`.
          result: env.toolResult.result,
          ...(env.toolResult.isError !== undefined ? { isError: env.toolResult.isError } : {}),
          seq,
        };
        this.emit(ev);
        const loop = this.repeatFailures.onToolResult(
          chatId,
          env.toolResult.callId,
          env.toolResult.isError === true,
        );
        if (loop !== undefined) this.stopRepeatingChat(chatId, loop);
        // Perf: a completed Edit/Write/NotebookEdit is the moment the
        // agent's own tool execution (not host code — the SDK writes the
        // file itself) landed a change on disk. The file-listing caches
        // (git-dirty.ts, files-recursive.ts) must not keep serving a
        // pre-edit answer for the rest of their TTL after that.
        if (FILE_EDIT_TOOLS.has(env.toolResult.name) && env.toolResult.isError !== true) {
          const state = this.chatState.get(chatId);
          if (state) {
            const root = realpathSync(pathResolve(state.folder));
            this.invalidateFileListCaches(root);
            // spec/14 § Document editor — history: the agent's own direct
            // edit (only reachable in Change mode — Propose/Comment refuse
            // Edit/Write outright, sdkBackend.ts's `denyForDocMode`) is a
            // version too. Read fresh off disk rather than from the tool's
            // own args — `Edit`'s `new_string` is one hunk, not the whole
            // file `recordDocVersion` keeps.
            // Only for a document the doc editor already tracks (sidecar
            // exists): an agent edit of a SKILL.md/README must not litter a
            // `.patch-doc.json` beside a file nobody opened as a document.
            const editedAbs = changedPath !== undefined ? join(root, changedPath) : undefined;
            if (
              editedAbs !== undefined &&
              editedAbs.toLowerCase().endsWith('.md') &&
              existsSync(sidecarPathFor(editedAbs))
            ) {
              const abs = editedAbs;
              try {
                this.recordDocVersion(abs, readFileSync(abs, 'utf8'), 'agent');
              } catch {
                // Deleted/moved between the write and this read — nothing to version.
              }
            }
          }
        }
        // spec/02 § Permission mode — the mirror of `EnterPlanMode` above.
        // Hooked on the RESULT, not the tool_use: `ExitPlanMode` presents the
        // plan and waits on the user's approval before the SDK actually
        // leaves plan mode, so restoring on an ERRORED/denied result would
        // announce a mode change that didn't happen. A chat with nothing
        // stashed (never entered via the tool, or already restored) is a
        // no-op — `recordAutomaticPermissionModeChange` itself no-ops on an
        // unchanged mode too, so this can never regress a deliberate later
        // choice into a stale stash.
        if (env.toolResult.name === 'ExitPlanMode' && env.toolResult.isError !== true) {
          const restore = this.planModeRestore.get(chatId);
          if (restore !== undefined) {
            this.planModeRestore.delete(chatId);
            this.recordAutomaticPermissionModeChange(chatId, restore);
          }
        }
        return;
      }
      case 'error': {
        const message = env.errorMessage ?? 'unknown sdk error';
        // A refused credential reaching us as an error envelope rather than a
        // throw is the same failure and gets the same report (the turn settles
        // idle on its own once the stream ends, so there is no activity to fix
        // here).
        if (this.credentialRejectionOf(chatId, message)) {
          this.emitCredentialRejected(chatId, message, userMessageSeq);
          return;
        }
        const seq = this.bumpSeq(chatId);
        const ev: ChatErrorEvent = {
          type: 'chat.error',
          chatId,
          error: { code: 'sdk_error', message },
          seq,
          // Lets the surface attach this failure to the turn's own message
          // (spec/12) instead of a standalone error row.
          ...(userMessageSeq !== undefined ? { causeSeq: userMessageSeq } : {}),
        };
        this.emit(ev);
        return;
      }
      case 'permission':
        // Permission envelopes are routed by the `env.permission` field check
        // above (before this switch). A `type:'permission'` with no permission
        // payload is a no-op.
        return;
      case 'result': {
        // The result carries session_id + cumulative info; nothing to fan out.
        // But it is also the moment to check the invariant: a turn that reports
        // success having produced NO model output and NO tool call did nothing,
        // whatever the reason. Every marker-based check can only catch a failure
        // someone has already seen; this catches the shape of the ones nobody has.
        //
        // A WARN, not a failure. A false positive would kill legitimate work — a
        // turn that only compacted, an older CLI that reports no usage — and the
        // job here is to make an unknown failure visible, not to guess at it.
        const usage = resultUsage(env.raw);
        if (usage !== undefined) this.turnUsage.set(chatId, usage);
        const didSomething = this.turnDidSomething.delete(chatId);
        if (!didSomething) {
          this.opts.logger.warn(
            { chatId, sessionId: env.sessionId ?? null },
            'turn settled having produced no model output and no tool call — it may have failed in a way patch does not recognise',
          );
        }
        return;
      }
      case 'provider_context': {
        // spec/02 § Provider-level context — Claude Code's OWN attachment-
        // shaped context (environment, model identity, token counts, ...).
        // Dedup/collapse-to-one-row-per-providerType is a SURFACE concern
        // (chatStore.ts upserts on `providerType`) — the host just emits
        // every occurrence, live, exactly like every other wire event.
        if (!env.providerContext) return;
        const seq = this.bumpSeq(chatId);
        const ev: ChatProviderContextEvent = {
          type: 'chat.provider_context',
          chatId,
          providerType: env.providerContext.providerType,
          label: env.providerContext.label,
          text: env.providerContext.text,
          seq,
        };
        this.emit(ev);
        return;
      }
    }
  }

  /**
   * Translate a `permission` SDK envelope into a `chat.permission_request`
   * wire event and flip the chat to `awaiting-permission`. Split out of
   * `handleEnvelope` so the routing is explicit (a `permission` envelope is
   * a first-class case, not a post-switch afterthought).
   */
  private handlePermissionEnvelope(
    chatId: string,
    env: SdkEnvelope,
    expiry?: { at: number; windowMs: number },
    /**
     * Which branch this request belongs to (spec/04 § Branching —
     * "permission … address a branch, not only the chat"). Defaults to the
     * chat's active branch, which is every call site before this existed —
     * so the active branch's own activity bookkeeping (`chatState.activity`)
     * is untouched for them.
     */
    branchId?: string,
  ): void {
    if (env.permission) {
      const resolvedBranchId = branchId ?? this.branchIdFor(chatId);
      const isActiveBranch =
        resolvedBranchId === (this.opts.metaStore.read(chatId)?.activeBranchId ?? resolvedBranchId);
      const seq = this.bumpSeq(chatId);
      // Group 20: when the tool is a file edit, compute proposedDiff +
      // remember the absolute file path so the file browser can mark it
      // dirty. NO FALLBACK: if args are malformed the request still
      // emits without proposedDiff and the surface falls through to the
      // raw permission card.
      const args =
        env.permission.args && typeof env.permission.args === 'object'
          ? (env.permission.args as Record<string, unknown>)
          : {};
      const editInfo: { filePath: string; proposedDiff: string } | null = computeEditInfo(
        env.permission.tool,
        args,
      );
      let proposedDiff: string | undefined;
      if (editInfo) {
        const state = this.chatState.get(chatId);
        /* v8 ignore next -- defensive only: `bumpSeq(chatId)` above (which reads the same chatState map) already throws if this chat's state is missing, so this line can never observe `state` as undefined through the public API. */
        const root = state?.folder ?? '';
        const absPath = resolveAbsForChat(root, (editInfo as { filePath: string }).filePath);
        this.pendingPermissions.set(`${chatId}:${env.permission.requestId}`, {
          chatId,
          requestId: env.permission.requestId,
          tool: env.permission.tool,
          absPath,
          originalArgs: args,
        });
        proposedDiff = (editInfo as { proposedDiff: string }).proposedDiff;
      }
      const ev: ChatPermissionRequestEvent = {
        type: 'chat.permission_request',
        chatId,
        requestId: env.permission.requestId,
        request: {
          tool: env.permission.tool,
          args: env.permission.args,
          ...(env.permission.description !== undefined
            ? { description: env.permission.description }
            : {}),
          ...(proposedDiff !== undefined ? { proposedDiff } : {}),
        },
        seq,
        // The deadline the host will act on, when one was armed (spec/02
        // § Questions are not approvals). Stored on the event, so the replay
        // below hands a reconnecting surface the SAME absolute instant rather
        // than a fresh window starting from when it happened to reconnect.
        ...(expiry !== undefined ? { expiry } : {}),
        // Absent when this is the active branch's own request — the common
        // case, and every call site before branches could run in parallel —
        // so an older surface reads it exactly as it always has.
        ...(isActiveBranch ? {} : { branchId: resolvedBranchId }),
      };
      // G2-d1: remember the full request so a surface reconnecting AFTER this
      // turn (the permission lands in the transcript as a bare `tool_use`, which
      // records as a `chat.tool_call` with no approve/deny) still gets the
      // permission card while it is pending. Keyed like
      // `pendingPermissions` so resolution clears both.
      this.pendingPermissionEvents.set(`${chatId}:${env.permission.requestId}`, ev);
      this.emit(ev);
      // spec/04 § Branching — a side branch's own question does not flip the
      // ACTIVE branch's activity (it may still be running fine); it only
      // raises the chat's AGGREGATE status (`aggregateActivity`, read by
      // `buildStateEvent`). Only the active branch's request still drives
      // `chatState.activity` directly, exactly as before branches existed.
      if (isActiveBranch) this.chatState.setActivity(chatId, 'awaiting-permission');
      this.unarchiveForPermission(chatId);
      this.emitState(chatId);
      // spec/02 § Native subagent dispatch — AskUserQuestion arrives through
      // this SAME path (it is just another `tool`), so a subagent's question
      // is routed to its parent for free, with no separate case for it: the
      // mirror below carries whatever `ev.request.tool` is.
      const subagent = this.chatState.get(chatId)?.subagent;
      if (subagent) this.mirrorPermissionRequestToParent(subagent, ev);
    }
  }

  /**
   * Surface a subagent's permission request (or AskUserQuestion — same path)
   * on the PARENT's own transcript, labelled with the subagent's name, so the
   * user answers it from the one chat they can see (spec/02 § Native
   * subagent dispatch — "the request appears in the PARENT chat's permission
   * card"). The REAL gate stays keyed to the subagent's own chatId — nothing
   * here changes it — `submitPermissionResponse` resolves by `requestId`
   * alone, globally, so answering this mirrored copy resolves the real one.
   *
   * KNOWN LIMITATION: this leans on the existing `awaiting-permission`
   * activity to get the card's prominence and badge for free, so it is
   * stamped on the PARENT too. If the parent's own turn is still running when
   * this fires and settles before the question is answered, that settle
   * overwrites it — a narrow interleaving (most subagents are only started
   * once the parent itself has gone idle).
   */
  private mirrorPermissionRequestToParent(
    subagent: ChatSubagentInfo,
    ev: ChatPermissionRequestEvent,
  ): void {
    const parentChatId = subagent.parentChatId;
    if (!this.chatState.has(parentChatId)) {
      const meta = this.opts.metaStore.read(parentChatId);
      if (!meta) return;
      this.chatState.hydrate([meta]);
    }
    const mirrored: ChatPermissionRequestEvent = {
      ...ev,
      chatId: parentChatId,
      seq: this.bumpSeq(parentChatId),
      request: {
        ...ev.request,
        description: `(from subagent "${subagent.label}") ${ev.request.description ?? ev.request.tool}`,
      },
    };
    this.emit(mirrored);
    this.chatState.setActivity(parentChatId, 'awaiting-permission');
    this.unarchiveForPermission(parentChatId);
    this.emitState(parentChatId);
    this.emitDelegateUpdate(parentChatId, ev.chatId, subagent.label, 'awaiting-permission');
  }

  /** The other half of the mirror above — echo the resolution + restore the
   *  parent's activity. Called from both `submitPermissionResponse` branches. */
  private mirrorPermissionResponseToParent(
    realChatId: string,
    requestId: string,
    approve: boolean,
    decision: 'approve' | 'deny' | 'approve_with_edits' | 'approve_with_session_allow',
  ): void {
    const subagent = this.chatState.get(realChatId)?.subagent;
    if (!subagent) return;
    const parentChatId = subagent.parentChatId;
    if (!this.chatState.has(parentChatId)) return;
    const ev: ChatPermissionResponseEvent = {
      type: 'chat.permission_response',
      chatId: parentChatId,
      requestId,
      approve,
      decision,
    };
    this.emit(ev);
    const parentRunning = this.aborters.has(parentChatId);
    this.chatState.setActivity(parentChatId, parentRunning ? 'running' : 'idle');
    this.emitState(parentChatId);
    this.emitDelegateUpdate(parentChatId, realChatId, subagent.label, 'running');
  }

  /**
   * A chat that has just blocked on the user comes out of Archived (spec/04
   * § Lifecycle, spec/08 ## Action).
   *
   * The case this exists for is a `hidden` job fire: the action spawns it
   * straight into Archived because its runs are ordinarily noise, and then one
   * of them asks a question. Archived means off the active list, so the
   * permission card would be posted somewhere nobody has a reason to look and
   * the turn would wait until it expired.
   *
   * Lives here rather than at the two call sites because `requestPermission`
   * (the blocking `canUseTool` gate, which is also how `AskUserQuestion`
   * arrives) routes through this same method — so one rule covers a permission
   * decision and a question both. Host-side rather than server-side because
   * the un-archive has to persist to `meta.json` and reach surfaces as an
   * ordinary `chat.state`, which is exactly what `setArchived` already does.
   *
   * One-way: nothing re-archives the chat when the request is answered. It
   * surfaced because it needed the user, and from then on it stays where any
   * other chat would until someone archives it by hand.
   */
  /** A chat that notified the user comes into the list, one-way (spec/04 § Current status). */
  unarchiveForNotify(chatId: string): void {
    this.unarchiveForPermission(chatId, false, false);
  }

  private unarchiveForPermission(chatId: string, expires = true, unhide = true): void {
    const state = this.chatState.get(chatId);
    if (!state) return;
    // `setArchived(false)` and `setHidden` are declared async but do no
    // awaiting on these paths, so the state and meta writes have both landed by
    // the time this returns — the `chat.state` the caller emits next already
    // carries them.
    if (state.status === 'archived') {
      void this.setArchived(chatId, false).catch((err: unknown) => {
        this.opts.logger.error(
          { chatId, err },
          'failed to unarchive a chat that is awaiting permission',
        );
      });
    }
    // A hidden run that blocks on the user comes into the list (spec/04 §
    // Hidden) — the case `startHidden` jobs need, since nobody looks in Hidden
    // for a question.
    if (unhide && state.hidden) {
      void this.setHidden(chatId, false).catch((err: unknown) => {
        this.opts.logger.error(
          { chatId, err },
          'failed to unhide a chat that is awaiting permission',
        );
      });
      if (expires) this.rehideOnExpiry.add(chatId);
    }
  }

  /** Chats whose running turn was fired by a job/hook/goal and has had no person's message since. */
  private readonly unattendedTurns = new Set<string>();

  /** Chats whose running turn is the host's goal follow-up (machine origin, but a person's chat). */
  private readonly goalTurns = new Set<string>();

  /**
   * Bridges the SDK backend's `onPermissionRequest` (sdkBackend.ts
   * `SdkRunOptions`) — which the real SDK's `canUseTool` and the mock's
   * `[[bash-permission]]` trigger both await directly, blocking the tool call
   * — to the existing `chat.permission_request`/`chat.permission_response`
   * wire round-trip. Reuses `handlePermissionEnvelope` to emit the request and
   * populate `pendingPermissionEvents` exactly as the envelope-stream path
   * does, so replay-on-reconnect (G2-d1) covers this path too. The returned
   * promise resolves in `submitPermissionResponse` once the surface answers.
   */
  private requestPermission(
    chatId: string,
    tool: string,
    args: Record<string, unknown>,
    description: string | undefined,
    /** Which branch this turn is running on (spec/04 § Branching). Defaults to the active branch. */
    branchId?: string,
    /** The classifier's stated reason, when the SDK gave one (shown in the denial). */
    decisionReason?: string,
  ): Promise<{
    approve: boolean;
    updatedInput?: Record<string, unknown>;
    denyMessage?: string;
    sessionAllow?: boolean;
  }> {
    // A `patch_agent` child is managed by its parent, never by the user: a card
    // for it would sit unseen on a chat nobody can open. Deny at once and tell
    // the child to hand the need up in its reply, where the parent reads it.
    if (this.chatState.get(chatId)?.subagent) {
      this.opts.logger.warn({ chatId, tool }, 'subagent permission request denied, not raised');
      return Promise.resolve({ approve: false, denyMessage: SUBAGENT_PERMISSION_DENIED_MESSAGE });
    }
    // spec/02 § Permission mode: under `auto` a call the classifier will not
    // approve is DENIED, never put to a human. The SDK sometimes hands a Bash
    // call to `canUseTool` anyway when its classifier gives up, and that card
    // stalled unattended job chats ("Permission needed: Bash", waiting on you)
    // for the full approval window. Other tools (sensitive-file safety checks,
    // questions, plan exit) are deliberate human decisions and still ask.
    // A turn the user started themselves (`turnOrigin` 'user') has someone at
    // the other end who can answer, so the call goes to them as a card: refusing
    // it is what made advance approvals ("yes, delete those") get ignored. Only
    // machine-origin turns (jobs, triggers, self-wakes) are denied outright.
    const modeAtRequest = this.chatPermissionMode(chatId);
    const cs = this.chatState.get(chatId);
    const goalWatched = this.goalTurns.has(chatId) && cs?.hidden !== true;
    const attended =
      (cs?.turnOrigin !== 'machine' || goalWatched) && !this.unattendedTurns.has(chatId);
    if (tool === 'Bash' && modeAtRequest === 'auto' && !attended) {
      this.opts.logger.warn({ chatId, tool }, 'auto mode escalated Bash; denied without asking');
      return Promise.resolve({
        approve: false,
        denyMessage: autoBashDeniedMessage(decisionReason),
      });
    }
    // Diagnostic only (no behaviour change): the guard above is meant to catch
    // EVERY Bash escalation under `auto` before a human is ever asked — if
    // this fires for `tool === 'Bash'`, the guard missed one, and `mode` here
    // says why (a silent mode substitution the chat hasn't been told about,
    // e.g. `permissionModeMismatch` below not catching a resumed session).
    if (tool === 'Bash') {
      this.opts.logger.warn(
        {
          chatId,
          tool,
          mode: modeAtRequest,
          decisionReason,
          description,
          command: args['command'],
        },
        'Bash escalated to a human permission ask',
      );
    }
    // spec/02 § Questions are not approvals — a person's message already queued
    // behind this turn IS the answer. Raising the card would park the turn here,
    // before any tool call, so the message (queued "for the next tool call")
    // would wait behind the very question it answers until Cancel or expiry.
    // Refuse the question outright, as `sendInput` does for one already on screen.
    if (
      tool === ASK_USER_QUESTION &&
      (this.turnQueues.get(chatId) ?? []).some(
        (q) => q.origin !== 'machine' && !q.jobTrigger && !q.hookTrigger && !q.goalTrigger,
      )
    ) {
      this.opts.logger.info(
        { chatId },
        'AskUserQuestion not raised: the user already sent a message',
      );
      return Promise.resolve({ approve: false, denyMessage: QUESTION_SUPERSEDED_MESSAGE });
    }
    // The SDK's own reason for escalating (a safety check, not the mode) is the
    // only explanation for a card nobody expected, e.g. under `bypassPermissions`;
    // show it rather than a bare "Permission needed: Bash".
    if (description === undefined && decisionReason) description = decisionReason;
    const requestId = randomUUID();
    // Register the gate BEFORE announcing the request, not after.
    //
    // `submitPermissionResponse` unblocks the SDK by looking this entry up, so
    // emitting first leaves a window in which the request is public but
    // unanswerable: a responder that replies synchronously finds no gate,
    // resolves nothing, and `canUseTool` waits forever. A remote surface never
    // loses that race — the round trip through the server guarantees it — which
    // is why this held up in production while hanging instantly for anything
    // in-process. The promise executor runs synchronously, so building it first
    // closes the window entirely.
    const gated = new Promise<{
      sessionAllow?: boolean;
      approve: boolean;
      updatedInput?: Record<string, unknown>;
      denyMessage?: string;
    }>((resolve) => {
      this.permissionGates.set(`${chatId}:${requestId}`, { resolve });
    });
    // Durable half of the fix (pendingDecisions.ts): the gate above cannot
    // survive a restart, but the FACT that this chat asked something can. If
    // the host dies while this is outstanding, resumeInterruptedTurns reads
    // this back and tells the resumed agent what it had asked instead of
    // nothing.
    persistPendingDecision(dirname(this.opts.metaStore.pathFor(chatId)), {
      requestId,
      tool,
      args,
      ...(description !== undefined ? { description } : {}),
      createdAt: this.opts.now(),
    });
    // Worked out BEFORE the request is announced, because the surfaces are
    // told the deadline in the same frame that asks the question — arming
    // first and emitting after would be two sources for one instant.
    const plan = this.answerExpiryPlan(tool);
    this.handlePermissionEnvelope(
      chatId,
      {
        permission: {
          requestId,
          tool,
          args,
          ...(description !== undefined ? { description } : {}),
        },
      } as SdkEnvelope,
      plan ? { at: this.opts.now() + plan.timeoutMs, windowMs: plan.timeoutMs } : undefined,
      branchId,
    );
    if (plan) this.armAnswerExpiry(chatId, requestId, tool, plan);
    // Asked while the user is already in the chat: hold the clock at full.
    if (plan && tool === ASK_USER_QUESTION && this.isChatFocused(chatId))
      this.resetQuestionExpiry(chatId);
    return gated;
  }

  /**
   * Expire an unanswered permission request instead of holding the turn open
   * forever (User: "ask user question should have a timeout instead of just
   * waiting forever").
   *
   * Every request is armed, questions and tool approvals alike, because BOTH
   * park the chat in `awaiting-permission` and neither state ever reaches
   * `idle` on its own. A question is the one permission the user cannot simply
   * leave — the turn cannot proceed without it — and an approval raised in a
   * chat nobody is watching is no different in effect: see
   * `APPROVAL_ANSWER_TIMEOUT_MS` for the job fire that proved it. They differ
   * only in how many minutes of benefit of the doubt they get.
   *
   * It expires as a DENY on the wire, because deny is what the existing
   * `chat.permission_response` frame can say and inventing an enum value would
   * be dropped by every surface that has not caught up (spec/03 § Answering
   * with content). The AGENT is told the truth via `denyMessage`, so it re-asks
   * or reports the skip rather than acting on a decision the user never made.
   */
  private armAnswerExpiry(
    chatId: string,
    requestId: string,
    tool: string,
    plan: { timeoutMs: number; denyMessage: string },
  ): void {
    const gate = this.permissionGates.get(`${chatId}:${requestId}`);
    if (!gate) return;
    const { timeoutMs, denyMessage } = plan;
    gate.expiry = setTimeout(() => {
      // Still pending? `submitPermissionResponse` clears the timer when the
      // surface answers, so reaching here means nobody did.
      if (!this.permissionGates.has(`${chatId}:${requestId}`)) return;
      this.opts.logger.warn({ chatId, requestId, tool }, 'permission request expired unanswered');
      this.submitPermissionResponse({ requestId, decision: 'deny', denyMessage, by: 'expiry' });
      this.rehideIfExpiredUnseen(chatId);
    }, timeoutMs);
    // A pending request must never hold the process open on its own.
    gate.expiry.unref?.();
  }

  /**
   * A permission prompt un-hid `chatId` and then ran out unanswered: nobody
   * looked, so the chat returns to Hidden rather than sitting in the list
   * with nothing to answer (spec/04 § Hidden). Not while another request on
   * the chat is still waiting.
   */
  private rehideIfExpiredUnseen(chatId: string): void {
    if (!this.rehideOnExpiry.has(chatId)) return;
    for (const k of this.pendingPermissionEvents.keys()) {
      if (k.startsWith(`${chatId}:`)) return;
    }
    const state = this.chatState.get(chatId);
    if (!state || state.hidden || state.status !== 'active') {
      this.rehideOnExpiry.delete(chatId);
      return;
    }
    void this.setHidden(chatId, true).catch((err: unknown) => {
      this.opts.logger.error({ chatId, err }, 'failed to re-hide a chat whose prompt expired');
    });
  }

  /**
   * How long this request gets, and what the agent is told when it runs out —
   * or `null` for a request that does not expire at all.
   *
   * The ONE place the two windows are chosen, so the deadline put on the wire
   * and the timer actually armed can never disagree. `null` happens only for a
   * question on a host with expiry turned off; an approval's window is fixed
   * and not part of the setting, because turning off the thing that unwedges
   * unattended jobs is not something the question control should quietly do.
   */
  private answerExpiryPlan(tool: string): { timeoutMs: number; denyMessage: string } | null {
    if (tool !== ASK_USER_QUESTION) {
      return { timeoutMs: APPROVAL_ANSWER_TIMEOUT_MS, denyMessage: APPROVAL_EXPIRED_MESSAGE };
    }
    if (!this.questionExpiry.enabled) return null;
    const seconds = this.questionExpiry.seconds;
    return {
      timeoutMs: seconds * 1000,
      denyMessage: questionExpiredMessage(seconds, this.questionExpiry.expiredPrompt),
    };
  }

  /**
   * Give a still-outstanding QUESTION on `chatId` a fresh full window,
   * because a `chat.focus_change` just touched it (`noteChatFocus`, spec/02
   * § Questions are not approvals). The window re-armed is the one the
   * question was originally ASKED with, not whatever `questionExpiry`
   * currently reads — a setting change mid-flight must not retroactively
   * shrink or stretch a question already in play. A no-op for an ordinary
   * tool approval (only a question resets this way), for a request that
   * carries no deadline at all (expiry off when it was asked), or when
   * nothing is pending on this chat.
   */
  private resetQuestionExpiry(chatId: string): void {
    let found: [string, ChatPermissionRequestEvent] | undefined;
    for (const entry of this.pendingPermissionEvents) {
      if (entry[1].chatId === chatId && entry[1].request.tool === ASK_USER_QUESTION) {
        found = entry;
        break;
      }
    }
    if (!found) return;
    const [key, ev] = found;
    if (ev.expiry === undefined) return;
    const gate = this.permissionGates.get(key);
    if (!gate) return;
    if (gate.expiry) clearTimeout(gate.expiry);
    const windowMs = ev.expiry.windowMs;
    // While any surface has this chat open the clock is held at a full window
    // (no timer armed); it starts running again once the last one leaves.
    const paused = this.isChatFocused(chatId);
    const expiry = paused
      ? { at: this.opts.now() + windowMs, windowMs, paused: true }
      : { at: this.opts.now() + windowMs, windowMs };
    const denyMessage = questionExpiredMessage(windowMs / 1000, this.questionExpiry.expiredPrompt);
    // Kept as the pending request, so it must carry the SAME deadline the live
    // update below announces, not the stale one from when the question was asked.
    this.pendingPermissionEvents.set(key, { ...ev, expiry });
    gate.expiry = undefined;
    if (!paused)
      gate.expiry = setTimeout(() => {
        // Still pending? `submitPermissionResponse` clears the timer when the
        // surface answers, so reaching here means nobody did.
        if (!this.permissionGates.has(key)) return;
        this.opts.logger.warn(
          { chatId, requestId: ev.requestId, tool: ASK_USER_QUESTION },
          'permission request expired unanswered',
        );
        this.submitPermissionResponse({
          requestId: ev.requestId,
          decision: 'deny',
          denyMessage,
          by: 'expiry',
        });
        this.rehideIfExpiredUnseen(chatId);
      }, windowMs);
    // A pending request must never hold the process open on its own.
    gate.expiry?.unref?.();
    this.emit({
      type: 'chat.permission_expiry_update',
      chatId,
      requestId: ev.requestId,
      expiry,
      seq: this.bumpSeq(chatId),
    });
  }

  /**
   * The user is typing into / picking from the open question card on `chatId`
   * (`chat.question_activity`). Gives the pending question a fresh window so a
   * long free-text answer cannot outlast the countdown mid-typing.
   */
  private isChatFocused(chatId: string): boolean {
    for (const focused of this.surfaceFocusChat.values()) if (focused === chatId) return true;
    return false;
  }

  noteQuestionActivity(chatId: string): void {
    this.resetQuestionExpiry(chatId);
  }

  /**
   * A surface named which chat it has open (`chat.focus_change`, forwarded by
   * the server with `forSurfaceId` stamped on — spec/03). Resets a pending
   * question's countdown on every edge that touches THIS chat, gained or
   * lost, so the clock is never quietly running through the moment the user
   * starts looking at the question or the moment right after he stops
   * (`resetQuestionExpiry`, spec/02 § Questions are not approvals). A repeat
   * of the same value — a heartbeat, a replayed frame — is not an edge and
   * does nothing.
   */
  noteChatFocus(surfaceId: string, chatId: string | null): void {
    const previous = this.surfaceFocusChat.get(surfaceId) ?? null;
    this.surfaceFocusChat.set(surfaceId, chatId);
    if (previous === chatId) return;
    if (previous !== null) this.resetQuestionExpiry(previous);
    if (chatId !== null) this.resetQuestionExpiry(chatId);
  }

  /**
   * Resolve permission requests still outstanding on `chatId` as an explicit
   * deny, because something OTHER than the user's answer has decided them.
   *
   * Both callers exist because a pending request is not merely unanswered — it
   * BLOCKS the turn inside `canUseTool` (`requestPermission`), and only
   * `submitPermissionResponse` (or the expiry timer) ever resolves that gate.
   * Anything that means to end or supersede the turn therefore has to resolve
   * the gate itself, or it changes nothing: the turn stays parked, the chat
   * stays `awaiting-permission`, and every turn queued behind it waits out the
   * expiry window before it can run.
   *
   * Routed through `submitPermissionResponse` rather than resolving the gate
   * directly, so the cancellation is a first-class outcome and not a silent
   * one: it emits `chat.permission_response`, which is what flips the card on
   * every surface to `Cancelled`, clears the replay record so a reconnect does
   * not re-raise it, and settles the chat's activity. `denyMessage` tells the
   * AGENT which of the two happened, since `deny` on the wire cannot.
   */
  private cancelPendingPermissions(
    chatId: string,
    opts: {
      /**
       * Questions only, or every outstanding request on the chat.
       *
       * A new user message cancels only the agent's QUESTION: a question cannot
       * be left (the turn cannot proceed without it) and the message the user
       * just typed is a better answer than any option. An ordinary Bash/Edit
       * approval is the opposite — a turn paused on purpose, which typing must
       * never decide. A stop is not selective: it ends the turn, so whatever
       * the turn was paused on goes with it.
       */
      questionsOnly: boolean;
      denyMessage: string;
      reason: string;
      /**
       * Only cancel requests belonging to THIS branch (spec/04 § Branching) —
       * a message sent to one branch must not cancel a question another
       * branch is sitting on. Defaults to the chat's active branch, matching
       * every call site before parallel branches existed.
       */
      branchId?: string;
    },
  ): number {
    const targetBranchId = opts.branchId ?? this.branchIdFor(chatId);
    const activeBranchId = this.opts.metaStore.read(chatId)?.activeBranchId ?? targetBranchId;
    // Snapshot first: `submitPermissionResponse` deletes from the map being
    // iterated. Non-edit requests (questions included) live ONLY in
    // `pendingPermissionEvents`; edit approvals are in there too, so this one
    // map covers both kinds.
    const requestIds = [...this.pendingPermissionEvents.values()]
      .filter(
        (ev) =>
          ev.chatId === chatId &&
          (ev.branchId ?? activeBranchId) === targetBranchId &&
          (!opts.questionsOnly || ev.request.tool === ASK_USER_QUESTION),
      )
      .map((ev) => ev.requestId);
    for (const requestId of requestIds) {
      this.opts.logger.info({ chatId, requestId }, opts.reason);
      this.submitPermissionResponse({
        requestId,
        decision: 'deny',
        denyMessage: opts.denyMessage,
        by: 'cancelled',
      });
    }
    return requestIds.length;
  }

  /**
   * Group 20 fix #3: surfaces (web/desktop/mobile) emit
   * `chat.permission_response` to either approve, deny, or approve with
   * edits. Beyond echoing the resolution and settling chat activity, this
   * resolves the matching `permissionGates` entry (if one exists — only
   * blocking modes create one, see `requestPermission`), which is what
   * actually unblocks the SDK's `canUseTool` callback (sdkBackend.ts) and
   * lets the tool call proceed or fail with a deny message.
   */
  submitPermissionResponse(ev: {
    requestId: string;
    /**
     * The chat the surface says the request belongs to. Only used to address
     * the echo for a request this host no longer holds.
     */
    chatId?: string;
    decision: 'approve' | 'deny' | 'approve_with_edits' | 'approve_with_session_allow';
    editedNewString?: string;
    /**
     * Daemon-internal only — never off the wire. Set by `armQuestionExpiry` so
     * the agent is told the question expired rather than that it was refused.
     */
    denyMessage?: string;
    /** Off the wire (`reason`): the user's own words on a `deny`, told to the agent. */
    userReason?: string;
    /** Daemon-internal only: who decided, for the history log. Absent → the user. */
    by?: PermissionDecisionBy;
  }): void {
    // One line per answer, in arrival order, so a card that shows an approval
    // the tool never saw can be traced: approve (by user) → sweep (by
    // cancelled/expiry) → redelivered approve, each with whether the request
    // was still held when it landed.
    this.opts.logger.info(
      {
        requestId: ev.requestId,
        chatId: ev.chatId,
        decision: ev.decision,
        by: ev.by ?? 'user',
        held: [...this.pendingPermissionEvents.keys()].some((k) => k.endsWith(`:${ev.requestId}`)),
        settledAs: this.settledPermissionEchoes.get(ev.requestId)
          ? (this.settledPermissionEchoes.get(ev.requestId) as { decision?: string }).decision
          : undefined,
      },
      'permission answer received',
    );
    // A person answering completes the action that took the chat out of
    // Hidden: once the request is settled (and no other is waiting) it goes
    // back to Hidden (spec/04 § Hidden).
    if (ev.by === undefined) {
      for (const k of this.pendingPermissionEvents.keys()) {
        if (k.endsWith(`:${ev.requestId}`)) {
          const answeredChat = k.slice(0, -(ev.requestId.length + 1));
          if (this.rehideOnExpiry.has(answeredChat)) {
            setImmediate(() => this.rehideIfExpiredUnseen(answeredChat));
          }
        }
      }
    }
    // Find the pending request — keyed by requestId across all chats.
    let key: string | undefined;
    for (const k of this.pendingPermissions.keys()) {
      if (k.endsWith(`:${ev.requestId}`)) {
        key = k;
        break;
      }
    }
    if (!key) {
      // G2-d1: a non-edit permission is NOT tracked in `pendingPermissions`
      // (that map is edit-specific for the dirty-file marker), but it IS in
      // `pendingPermissionEvents`. Resolve from there so the chat settles and a
      // later reconnect doesn't re-surface the card.
      let evtKey: string | undefined;
      for (const k of this.pendingPermissionEvents.keys()) {
        if (k.endsWith(`:${ev.requestId}`)) {
          evtKey = k;
          break;
        }
      }
      if (evtKey) {
        const pendingEv = this.pendingPermissionEvents.get(evtKey)!;
        const pendingChatId = pendingEv.chatId;
        this.pendingPermissionEvents.delete(evtKey);
        clearPendingDecision(dirname(this.opts.metaStore.pathFor(pendingChatId)), ev.requestId);
        // A NON-edit tool's `approve_with_edits` payload has to reach
        // `updatedInput` from HERE — this branch is the only one it takes, and
        // resolving the gate with a bare `{approve}` is what silently dropped
        // `AskUserQuestion`'s answers (spec/02 § Questions are not approvals).
        // A payload the tool can't take denies the call and reports why; it is
        // never downgraded to a plain approval.
        let updatedInput: Record<string, unknown> | undefined;
        let editError: PermissionEditInvalidError | undefined;
        if (ev.decision === 'approve_with_edits' && typeof ev.editedNewString === 'string') {
          const originalArgs =
            pendingEv.request.args && typeof pendingEv.request.args === 'object'
              ? (pendingEv.request.args as Record<string, unknown>)
              : {};
          try {
            updatedInput = updatedInputForPermissionEdit(
              pendingEv.request.tool,
              originalArgs,
              ev.editedNewString,
            );
          } catch (err) {
            /* v8 ignore next -- defensive only: `updatedInputForPermissionEdit` throws nothing but PermissionEditInvalidError, so the rethrow arm is unreachable through the public API. */
            if (!(err instanceof PermissionEditInvalidError)) throw err;
            editError = err;
          }
        }
        const approve =
          editError === undefined &&
          (ev.decision === 'approve' ||
            ev.decision === 'approve_with_edits' ||
            ev.decision === 'approve_with_session_allow');
        // A bare Cancel click on a question card carries no `denyMessage` of
        // its own (it isn't the superseded, expiry or stop path, each of which
        // sets one) — default it here rather than let it fall through to
        // sdkBackend.ts's generic 'Permission denied by user', which reads to
        // the agent as a refusal of its whole plan rather than a decline to
        // answer this one question. Gated on `decision === 'deny'` specifically
        // (not just `!approve`), so an unusable `approve_with_edits` answer
        // (editError above) keeps its own `invalid_frame` account instead of
        // being relabelled a plain cancel.
        const denyMessage =
          ev.denyMessage ??
          (ev.decision === 'deny' && ev.userReason !== undefined
            ? `The user denied this and said: ${ev.userReason}`
            : undefined) ??
          (ev.decision === 'deny' && pendingEv.request.tool === ASK_USER_QUESTION
            ? QUESTION_CANCELLED_MESSAGE
            : undefined);
        this.logPermissionDecision(
          pendingChatId,
          ev.requestId,
          editError ? 'deny' : ev.decision,
          ev.by,
          updatedInput,
        );
        // Unblock the SDK's canUseTool callback, if this request came through
        // the blocking gate (requestPermission) rather than the dev mock's
        // non-blocking `[[permission]]` trigger, which never creates one.
        const gate = this.permissionGates.get(`${pendingChatId}:${ev.requestId}`);
        if (gate) {
          this.permissionGates.delete(`${pendingChatId}:${ev.requestId}`);
          if (gate.expiry) clearTimeout(gate.expiry);
          gate.resolve({
            // spec/15 § Chat detail, option 2 — "allow all <tool> during this
            // session": tells buildCanUseTool (sdkBackend.ts) to hand the SDK
            // an `updatedPermissions` rule so IT stops escalating this tool
            // for the rest of the session, instead of a one-shot approval.
            ...(ev.decision === 'approve_with_session_allow' ? { sessionAllow: true } : {}),
            approve,
            ...(updatedInput !== undefined ? { updatedInput } : {}),
            ...(denyMessage !== undefined ? { denyMessage } : {}),
          });
        }
        if (editError) {
          this.opts.logger.error(
            { chatId: pendingChatId, requestId: ev.requestId, tool: pendingEv.request.tool },
            `permission_response rejected: ${editError.message}`,
          );
          this.emit({
            type: 'chat.error',
            chatId: pendingChatId,
            error: { code: 'invalid_frame', message: editError.message },
            seq: this.bumpSeq(pendingChatId),
          });
        }
        // spec/07 ## Permission prompts during voice: echo the resolution to
        // surfaces. The spoken yes/no path resolves the request host-side
        // (the surface never sent the response), so without this echo the
        // surface's inline permission card never learns the outcome and stays
        // pending. Carries the chatId so the surface can flip the matching card.
        //
        // `updatedInput.answers` only exists for an `AskUserQuestion` resolved
        // with `approve_with_edits` (`updatedInputForPermissionEdit`) — carry
        // it on the echo too, or a surface that didn't originate this
        // resolution (a second tab, a reconnect, the voice path itself) has no
        // way to show what was actually picked (spec/14 § Main chat panel —
        // Question prompts).
        this.emit({
          type: 'chat.permission_response',
          chatId: pendingChatId,
          requestId: ev.requestId,
          approve,
          decision: editError ? 'deny' : ev.decision,
          ...(updatedInput?.['answers'] !== undefined
            ? { answers: updatedInput['answers'] as Record<string, string> }
            : {}),

          ...(ev.by === 'expiry' ? { by: 'expiry' as const } : {}),
        });
        const running = this.aborters.has(pendingChatId);
        this.chatState.setActivity(pendingChatId, running ? 'running' : 'idle');
        this.emitState(pendingChatId);
        this.mirrorPermissionResponseToParent(
          pendingChatId,
          ev.requestId,
          approve,
          editError ? 'deny' : ev.decision,
        );
        return;
      }
      this.opts.logger.warn(
        {
          requestId: ev.requestId,
          decision: ev.decision,
          settledAs: (
            this.settledPermissionEchoes.get(ev.requestId) as { decision?: string } | undefined
          )?.decision,
        },
        'submitPermissionResponse: no pending request (answer arrived after the request was already settled)',
      );
      // The surface resolved its card the moment it was tapped and now waits
      // for an echo, redelivering until one arrives. Say something rather than
      // leave it greyed and retrying forever: repeat what was decided if this
      // was a redelivery, otherwise report that nothing took the answer.
      const settled = this.settledPermissionEchoes.get(ev.requestId);
      if (settled) {
        this.emit(settled);
      } else if (ev.chatId) {
        this.emit({
          type: 'chat.permission_response',
          chatId: ev.chatId,
          requestId: ev.requestId,
          approve: false,
          decision: 'deny',
        });
      }
      return;
    }
    const pending = this.pendingPermissions.get(key)!;
    pending.response = {
      decision: ev.decision,
      ...(ev.editedNewString !== undefined ? { editedNewString: ev.editedNewString } : {}),
    };

    let updatedInput: Record<string, unknown> | undefined;
    if (ev.decision === 'approve_with_edits' && typeof ev.editedNewString === 'string') {
      updatedInput = updatedInputForPermissionEdit(
        pending.tool,
        pending.originalArgs,
        ev.editedNewString,
      );
    }
    this.logPermissionDecision(pending.chatId, ev.requestId, ev.decision, ev.by, updatedInput);
    // Unblock the SDK's canUseTool callback, if this request came through the
    // blocking gate (requestPermission) rather than the dev mock's
    // non-blocking `[[permission]]` trigger, which never creates one.
    const gate = this.permissionGates.get(`${pending.chatId}:${ev.requestId}`);
    if (gate) {
      this.permissionGates.delete(`${pending.chatId}:${ev.requestId}`);
      if (gate.expiry) clearTimeout(gate.expiry);
      gate.resolve({
        approve:
          ev.decision === 'approve' ||
          ev.decision === 'approve_with_edits' ||
          ev.decision === 'approve_with_session_allow',
        ...(ev.decision === 'approve_with_session_allow' ? { sessionAllow: true } : {}),
        ...(updatedInput !== undefined ? { updatedInput } : {}),
        ...(ev.denyMessage !== undefined ? { denyMessage: ev.denyMessage } : {}),
      });
    } else if (updatedInput !== undefined) {
      // No gate to unblock — this permission was recorded via the
      // non-blocking envelope path (e.g. the mock's `[[permission]]` demo
      // trigger, which emits the request with no real tool execution behind
      // it), so nothing else will ever produce a transcript entry for the
      // user's edit. Emit one as a paper-trail record of what was approved.
      const seq = this.bumpSeq(pending.chatId);
      const callEv: ChatToolCallEvent = {
        type: 'chat.tool_call',
        chatId: pending.chatId,
        tool: pending.tool,
        args: updatedInput,
        callId: `edited-${pending.requestId}`,
        seq,
      };
      this.emit(callEv);
    }
    // Clear after handling — finished.
    this.pendingPermissions.delete(key);
    // G2-d1: drop the replay-affordance record too, so a later reconnect does
    // not re-surface an already-resolved permission card.
    this.pendingPermissionEvents.delete(`${pending.chatId}:${ev.requestId}`);
    clearPendingDecision(dirname(this.opts.metaStore.pathFor(pending.chatId)), ev.requestId);
    // Settle activity. With the real SDK the query iterator is still in flight
    // (the `canUseTool` callback was blocking it) so the turn continues —
    // `running`. With the dev mock the turn already completed (the run loop
    // returned and parked the chat in `awaiting-permission`), so there is no
    // in-flight run to resume: settle to `idle`. Distinguish by whether a run
    // is still tracked for the chat.
    const stillRunning = this.aborters.has(pending.chatId);
    // spec/07: echo the resolution to surfaces (see the pendingPermissionEvents
    // branch above) so a spoken yes/no — or any non-initiating surface — sees
    // the inline card settle to approved/denied, not just the activity change.
    this.emit({
      type: 'chat.permission_response',
      chatId: pending.chatId,
      requestId: ev.requestId,
      approve:
        ev.decision === 'approve' ||
        ev.decision === 'approve_with_edits' ||
        ev.decision === 'approve_with_session_allow',
      decision: ev.decision,
      ...(ev.by === 'expiry' ? { by: 'expiry' as const } : {}),
    });
    this.chatState.setActivity(pending.chatId, stillRunning ? 'running' : 'idle');
    this.emitState(pending.chatId);
    this.mirrorPermissionResponseToParent(
      pending.chatId,
      ev.requestId,
      ev.decision === 'approve' ||
        ev.decision === 'approve_with_edits' ||
        ev.decision === 'approve_with_session_allow',
      ev.decision,
    );
  }

  /** Record how a permission request was answered, before the answer takes effect. */
  private logPermissionDecision(
    chatId: string,
    requestId: string,
    decision: 'approve' | 'deny' | 'approve_with_edits' | 'approve_with_session_allow',
    by: PermissionDecisionBy | undefined,
    editedInput: Record<string, unknown> | undefined,
  ): void {
    this.logRecord(
      chatId,
      {
        k: 'permission.decision',
        requestId,
        decision,
        by: by ?? 'user',
        ...(editedInput !== undefined ? { editedInput } : {}),
      },
      { sync: true },
    );
  }

  /**
   * The requestId of the most-recent permission still outstanding for `chatId`,
   * or undefined if none. Used by the voice session's spoken yes/no path
   * (spec/07 ## Permission prompts during voice): when an utterance arrives
   * while the focused chat is `awaiting-permission`, the host resolves THIS
   * request from the parsed word rather than treating it as a new user-turn.
   */
  getPendingPermissionForChat(chatId: string): string | undefined {
    // pendingPermissionEvents holds every outstanding request (edit + non-edit).
    for (const v of this.pendingPermissionEvents.values()) {
      if (v.chatId === chatId) return v.requestId;
    }
    return undefined;
  }

  /**
   * DEV/TEST seam (G5-9): synthesise a `chat.permission_request` for `chatId`
   * and flip it to `awaiting-permission`, exactly as a real SDK `permission`
   * envelope would (`handlePermissionEnvelope`). The dev SDK runs with tools
   * auto-approved, so a real prompt never surfaces in the mock stack — this
   * lets the mid-voice permission banner (tap Approve/Deny AND spoken yes/no)
   * be exercised. Resolution flows through the normal `submitPermissionResponse`
   * path, so the request genuinely clears (not a no-op). Returns the requestId.
   */
  injectPermissionRequest(chatId: string, tool: string, description: string): string | undefined {
    if (!this.chatState.has(chatId)) {
      this.opts.logger.warn({ chatId }, 'injectPermissionRequest: unknown chatId');
      return undefined;
    }
    const requestId = `diag-perm-${this.opts.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const seq = this.bumpSeq(chatId);
    const ev: ChatPermissionRequestEvent = {
      type: 'chat.permission_request',
      chatId,
      requestId,
      request: { tool, args: {}, description },
      seq,
    };
    this.pendingPermissionEvents.set(`${chatId}:${requestId}`, ev);
    this.emit(ev);
    this.chatState.setActivity(chatId, 'awaiting-permission');
    this.emitState(chatId);
    return requestId;
  }

  /**
   * True when a permission request is outstanding for `chatId` — used by the
   * run loop to keep a mock turn parked in `awaiting-permission` rather than
   * settling it straight to `idle`.
   */
  private hasPendingPermission(chatId: string): boolean {
    for (const v of this.pendingPermissions.values()) {
      if (v.chatId === chatId) return true;
    }
    // G2-d1: non-edit permissions live only in pendingPermissionEvents.
    for (const v of this.pendingPermissionEvents.values()) {
      if (v.chatId === chatId) return true;
    }
    return false;
  }

  /**
   * Group 20 fix #5: file paths the agent has proposed to edit but the
   * user hasn't approved yet. `handleFilesRequest` reads this to mark
   * tree rows ● dirty.
   */
  dirtyFilePaths(chatId: string): Set<string> {
    const out = new Set<string>();
    for (const v of this.pendingPermissions.values()) {
      if (v.chatId === chatId && v.absPath.length > 0) out.add(v.absPath);
    }
    return out;
  }

  /**
   * Perf (git-dirty.ts / files-recursive.ts): both the file browser's dirty-●
   * lookup and the ⌘P recursive index cache their answer for a root briefly
   * so rapid repeated listings don't each re-shell-out to git. Call this
   * right after any write this host knows about landed on disk, so the
   * cache never serves a stale answer past the write that invalidated it —
   * see the three call sites: `writeFile` (editor save), `fileOp`
   * (create/rename/delete), and the `tool_result` handling for an
   * `Edit`/`Write`/`NotebookEdit` tool call.
   */
  private invalidateFileListCaches(root: string): void {
    invalidateGitDirtyCache(root);
    invalidateFilesRecursiveCache(root);
  }

  /**
   * Apply a surface `file.write` (editor save) to disk.
   *
   * spec/14-design-web.md § Diff editor / File browser: both web editor
   * surfaces save via the same `file.write` wire event, and the save is
   * accepted whatever the chat's activity is — the editor is writable while
   * the agent is mid-turn. What keeps the two writers apart is that the write
   * is atomic (temp file + fsync + rename): a concurrent reader sees either
   * the whole old file or the whole new one, never a torn one.
   *
   * Path traversal outside the chat folder is still refused, loudly (a
   * `chat.error`, NO FALLBACK), as is an unknown chat.
   */
  /**
   * spec/14 & spec/15 § Composer — persist a composer attachment under the
   * chat's dir so a later `chat.input` carrying its ref can be fed into the
   * turn by path. The server round-trips the uploaded bytes here
   * (`patch.attachment.store_request`) BEFORE the surface sends the turn.
   *
   * Files land in `~/.patch/attachments/<folder>/<id>-<name>` (the host's own
   * state dir — never the user's project folder — read by Claude by absolute path). Returns the absolute path written. Throws on an
   * unknown chat (NO FALLBACK — the server maps it to a typed error).
   */
  storeAttachment(opts: {
    chatId: string;
    id: string;
    name: string;
    mimeType: string;
    kind: AttachmentKind;
    bytes: Buffer;
  }): StoredAttachment {
    const state = this.chatState.get(opts.chatId);
    if (!state) {
      throw new AttachmentChatNotFoundError(`chat not found: ${opts.chatId}`);
    }
    const dir = this.attachmentsDirFor(state.folder);
    const target = join(dir, attachmentFileName(opts.id, opts.name));
    mkdirSync(dir, { recursive: true });
    writeFileSync(target, opts.bytes);
    // Persist the ref in the chat's manifest so a later history/replay can
    // reconstruct the structured `AttachmentRef` for this id (spec/14 & spec/15
    // § Composer — attachments survive replay). Written BEFORE the turn is sent,
    // so it always predates the turn's JSONL.
    writeManifestEntry(dir, {
      id: opts.id,
      name: opts.name,
      mimeType: opts.mimeType,
      kind: opts.kind,
    });
    this.opts.logger.info(
      { chatId: opts.chatId, id: opts.id, bytes: opts.bytes.byteLength, path: target },
      'attachment stored',
    );
    return { path: target };
  }

  /**
   * spec/14 & spec/15 § Composer → Attachments (step 3 of 3) — free a
   * composer-draft attachment removed BEFORE it was ever sent: its bytes
   * were written at ATTACH time (`storeAttachment` above), not send time, so
   * a chip pulled before Send leaves a stray file + manifest entry here that
   * no turn will ever reference. Best-effort from the server's point of
   * view (see `attachments.ts`'s `requestHostDelete`) — a missing file is
   * already the desired end state, not an error. Throws on an unknown chat
   * (NO FALLBACK — the server maps it to a typed error), same as
   * `storeAttachment`.
   */
  deleteAttachment(opts: { chatId: string; id: string; name: string }): void {
    const state = this.chatState.get(opts.chatId);
    if (!state) {
      throw new AttachmentChatNotFoundError(`chat not found: ${opts.chatId}`);
    }
    const dir = this.attachmentsDirFor(state.folder);
    const target = join(dir, attachmentFileName(opts.id, opts.name));
    try {
      rmSync(target, { force: true });
    } catch (err) {
      // Best-effort cleanup only — logged, never thrown (the server doesn't
      // fail the surface's already-completed removal over this).
      this.opts.logger.warn(
        { chatId: opts.chatId, id: opts.id, err: (err as Error).message },
        'attachment delete: file removal failed',
      );
    }
    removeManifestEntry(dir, opts.id);
    this.opts.logger.info({ chatId: opts.chatId, id: opts.id, path: target }, 'attachment deleted');
  }

  /**
   * Reconstruct structured attachment refs on replay (spec/14 & spec/15 §
   * Composer — "attachments must persist on replay"). Claude Code's JSONL only
   * carries the user turn's TEXT, which includes the host's appended
   * `[Attachments]` block. For each replayed user `chat.message` that carries
   * such a block we lift the refs back out (id + kind from the block, full ref
   * incl. mimeType from the chat manifest), attach them structurally, and STRIP
   * the block from the content so it never renders as literal transcript text.
   */
  private hydrateReplayAttachments(chatId: string, events: WireEvent[]): WireEvent[] {
    const state = this.chatState.get(chatId);
    /* v8 ignore next -- defensive only: its caller (readHistory) already resolved and confirmed this exact chatId's state synchronously (throwing ChatNotFoundError otherwise) immediately before calling this method, with no `await` in between — state cannot go missing here via the public API. */
    if (!state) return events;
    let manifest: AttachmentManifest | null = null;
    return events.map((ev) => {
      if (ev.type !== 'chat.message' || ev.role !== 'user') return ev;
      const block = parseAttachmentBlock(ev.content);
      if (!block) return ev;
      if (manifest === null) manifest = readManifest(this.attachmentsDirFor(state.folder));
      const attachments: AttachmentRef[] = block.parsed.map((p) => {
        const fromManifest = manifest?.[p.id];
        if (fromManifest) return fromManifest;
        // NO manifest entry (legacy/pre-manifest chat): reconstruct from the
        // parsed line so the attachment still renders. The served copy carries
        // the authoritative mime type; the ref's mimeType is display-only.
        return {
          id: p.id,
          name: p.name,
          kind: p.kind,
          mimeType: p.kind === 'image' ? 'image/*' : 'application/octet-stream',
        };
      });
      return { ...ev, content: block.text, attachments } satisfies ChatMessageEvent;
    });
  }

  /**
   * Resolve an attachment ref to the absolute on-disk path `storeAttachment`
   * wrote. Deterministic (id + name → path under the chat folder) so it survives
   * a host restart between upload and send. NO FALLBACK: a missing file throws
   * — the turn fails loudly rather than referencing a phantom path.
   */
  private resolveAttachmentPath(chatId: string, att: AttachmentRef): string {
    const state = this.chatState.get(chatId);
    /* v8 ignore next -- defensive only: the sole caller (sendInput) already confirmed this exact chatId's state synchronously at the top of the same call, with no `await` in between — state cannot go missing here via the public API. */
    if (!state) throw new Error(`resolveAttachmentPath: unknown chat ${chatId}`);
    const path = join(this.attachmentsDirFor(state.folder), attachmentFileName(att.id, att.name));
    if (!existsSync(path)) {
      throw new Error(`attachment not found on disk (id=${att.id}, name=${att.name}): ${path}`);
    }
    return path;
  }

  /**
   * spec/14 § File browser — live updates: resolve an ABSOLUTE path (what a
   * tool call's `file_path`/`notebook_path` arg always is) to a path relative
   * to `chatId`'s own folder — the same contract `writeFile`'s `relPath` and
   * the file-browser API already use, so a `patch.file_changed` broadcast is
   * directly comparable to `openFile.path` on the receiving surface. Returns
   * null for an unknown chat, an unresolvable path, or one that (like
   * `writeFile`'s own escape guard) doesn't actually live inside the folder —
   * there is nothing a surface's OWN file browser could match it against.
   */
  private relativeToChatFolder(chatId: string, absPath: string): string | null {
    const state = this.chatState.get(chatId);
    if (!state) return null;
    try {
      const root = realpathSync(pathResolve(state.folder));
      const rel = relative(root, pathResolve(absPath));
      if (rel === '' || escapesFolder(rel) || pathResolve(root, rel) !== pathResolve(absPath)) {
        return null;
      }
      return rel;
    } catch {
      // Folder gone, or the path doesn't resolve — nothing to compare against.
      return null;
    }
  }

  /**
   * A host-level save (spec/03 § Host files) landed `absPath` on disk. It went
   * through no chat, so any chat whose folder holds that file hears about it
   * the way it would about its own editor's save: caches dropped, and a
   * `patch.file_changed` so a surface with the file open re-reads it.
   */
  noteHostFileWritten(absPath: string): void {
    for (const state of this.chatState.list()) {
      const rel = this.relativeToChatFolder(state.chatId, absPath);
      if (rel === null) continue;
      this.invalidateFileListCaches(realpathSync(pathResolve(state.folder)));
      this.emit({ type: 'patch.file_changed', chatId: state.chatId, path: rel });
    }
  }

  writeFile(chatId: string, relPath: string, content: string): void {
    const state = this.chatState.get(chatId);
    if (!state) {
      // No bumpSeq path for an unknown chat — emit an out-of-band chat.error.
      this.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'chat_not_found', message: `chat not found: ${chatId}` },
        seq: OUT_OF_BAND_SEQ,
      });
      this.opts.logger.warn({ chatId }, 'file.write: unknown chat (NO FALLBACK)');
      return;
    }

    const root = realpathSync(pathResolve(state.folder));
    // `path` is RELATIVE to the chat folder (the same contract the file-browser
    // API uses). An absolute path is a bug in the caller — reject it loudly
    // rather than silently rebasing it onto the chat folder (which would write
    // to the wrong nested location). NO FALLBACK.
    if (relPath.startsWith('/')) {
      const seq = this.bumpSeq(chatId);
      this.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'file_write_rejected', message: 'path must be relative to the chat folder' },
        seq,
      });
      this.opts.logger.warn({ chatId, path: relPath }, 'file.write: absolute path rejected');
      return;
    }
    const rel = relPath;
    const target = pathResolve(join(root, rel));
    if ((target !== root && !target.startsWith(root + sep)) || escapesViaSymlink(root, target)) {
      const seq = this.bumpSeq(chatId);
      this.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'file_write_rejected', message: 'path escapes chat folder' },
        seq,
      });
      this.opts.logger.warn({ chatId, path: rel }, 'file.write: path escape rejected');
      return;
    }

    // Document editor (spec/14 § Document editor, step 1 of 3): capture what
    // was on disk BEFORE this write, for the eventual agent-facing diff — but
    // only the FIRST time since the last consume, so a run of saves between
    // one agent turn and the next diffs start-to-latest rather than losing
    // everything but the final keystroke. Read before the write below changes
    // it; a brand-new file has no prior content (`''`). NO FALLBACK: only
    // tracked for `.md` files, document-editor's own domain.
    if (rel.toLowerCase().endsWith('.md')) {
      let chatDiffs = this.pendingDocumentDiffs.get(chatId);
      if (!chatDiffs) {
        chatDiffs = new Map();
        this.pendingDocumentDiffs.set(chatId, chatDiffs);
      }
      if (!chatDiffs.has(rel)) {
        let before = '';
        try {
          before = readFileSync(target, 'utf8');
        } catch {
          // New file — no prior content to diff against.
        }
        chatDiffs.set(rel, { before });
      }
    }

    // spec/14 § Document editor — history, step 2 of 3: the version this
    // write is about to retire, read before the write below replaces it. A
    // brand-new file has none (`''`), same convention as the diff baseline
    // above. NO FALLBACK: only `.md` files carry version history.
    let beforeForVersion = '';
    if (rel.toLowerCase().endsWith('.md')) {
      try {
        beforeForVersion = readFileSync(target, 'utf8');
      } catch {
        // New file.
      }
    }

    try {
      mkdirSync(dirname(target), { recursive: true });
      const tmp = `${target}.patch-tmp-${process.pid}`;
      writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o644 });
      const fd = openSync(tmp, 'r');
      fsyncSync(fd);
      closeSync(fd);
      renameSync(tmp, target);
      this.invalidateFileListCaches(root);
      this.opts.logger.info({ chatId, path: rel, bytes: content.length }, 'file.write: committed');
      // spec/14 § File browser — live updates: every surface watching this
      // chat (not just the one that made the edit) needs to know its cached
      // copy of `rel` just went stale.
      this.emit({ type: 'patch.file_changed', chatId, path: rel });
      // spec/14 § Document editor — history: every REAL content change is a
      // version, whoever made it. A save back to exactly what it was is not
      // one — same "nothing actually changed" rule `consumeDocumentDiffs`
      // applies to the agent-facing diff.
      if (rel.toLowerCase().endsWith('.md') && content !== beforeForVersion) {
        this.recordDocVersion(target, content, 'user');
      }
    } catch (err) {
      const seq = this.bumpSeq(chatId);
      /* v8 ignore next -- defensive only: every throw in the try block above comes from node:fs, which always throws a proper Error (NodeJS.ErrnoException); the non-Error branch is unreachable in practice. */
      const message = err instanceof Error ? err.message : String(err);
      this.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'file_write_rejected', message },
        seq,
      });
      this.opts.logger.error({ chatId, path: rel, err: message }, 'file.write: disk write failed');
    }
  }

  /**
   * The file browser's create / rename / delete (spec/14 § File browser,
   * spec/03 § Files). One entry point for all four operations because they
   * share the whole of their safety story: the same root, the same escape
   * guard, and the same rule that nothing is ever overwritten or recursed
   * into.
   *
   * Returns the outcome rather than emitting it — the caller answers the
   * server's `patch.file_op.request` with it, so the user is told what
   * happened. NO FALLBACK: every refusal is a typed code, never a no-op.
   */
  fileOp(args: {
    chatId: string;
    op: 'create' | 'create_dir' | 'delete' | 'rename';
    path: string;
    to?: string | undefined;
  }): FileOpOutcome {
    const state = this.chatState.get(args.chatId);
    if (!state) {
      this.opts.logger.warn({ chatId: args.chatId }, 'file_op: unknown chat (NO FALLBACK)');
      return {
        ok: false,
        code: 'chat_not_found',
        message: `chat not found: ${args.chatId}`,
      };
    }
    const root = realpathSync(pathResolve(state.folder));
    try {
      const target = resolveInChatFolder(root, args.path);
      const landed = runFileOp({ op: args.op, root, target, rel: args.path, to: args.to });
      this.invalidateFileListCaches(root);
      this.opts.logger.info(
        { chatId: args.chatId, op: args.op, path: args.path, to: args.to },
        'file_op: committed',
      );
      // spec/14 § File browser — live updates: a create/rename/delete changes
      // the TREE, not just one file's content — every watching surface's own
      // recursive listing is stale now too, whether or not it has `landed`
      // open (the web client invalidates the chat's whole tree query on any
      // `patch.file_changed`, and additionally the file-content query when the
      // path matches — see `ws.ts`'s dispatch + `EditorRail.tsx`'s
      // `BrowsePanel` invalidation effect).
      this.emit({ type: 'patch.file_changed', chatId: args.chatId, path: landed });
      return { ok: true, path: landed };
    } catch (err) {
      const rejection = asFileOpRejection(err);
      this.opts.logger.warn(
        {
          chatId: args.chatId,
          op: args.op,
          path: args.path,
          to: args.to,
          code: rejection.code,
          err: rejection.message,
        },
        'file_op: refused',
      );
      return { ok: false, code: rejection.code, message: rejection.message };
    }
  }

  /**
   * spec/14 § Document editor, step 2 of 3: resolve `chatId` + a chat-relative
   * `.md` path to its absolute on-disk location, for every doc view/action
   * method below. Same escape guard `fileOp` uses (`resolveInChatFolder`),
   * plus requiring the target to already exist as a real file — every doc
   * operation needs real content to read, unlike `fileOp`'s own `create`.
   */
  private resolveDocPath(chatId: string, relPath: string): string {
    const state = this.chatState.get(chatId);
    if (!state) throw new DocActionRejection('chat_not_found', `chat not found: ${chatId}`);
    const root = realpathSync(pathResolve(state.folder));
    const target = resolveInChatFolder(root, relPath);
    if (!existsSync(target) || !statSync(target).isFile()) {
      throw new DocActionRejection('not_found', `no such file: ${relPath}`);
    }
    return target;
  }

  /** Shared by every surface-facing doc method below — resolve, then translate any throw to its outcome shape. */
  private docCall<T>(
    chatId: string,
    relPath: string,
    fn: (target: string) => T,
  ): { ok: true; value: T } | { ok: false; code: DocErrorCode; message: string } {
    try {
      const target = this.resolveDocPath(chatId, relPath);
      return { ok: true, value: fn(target) };
    } catch (err) {
      return { ok: false, ...asDocActionRejection(err) };
    }
  }

  /** `.md` only, and only when the content actually changed — see the two call sites (`writeFile`, the agent-edit tool_result hook). */
  private recordDocVersion(absPath: string, content: string, savedBy: 'user' | 'agent'): void {
    let sidecar: DocSidecarData;
    try {
      sidecar = readSidecar(absPath);
    } catch (err) {
      this.opts.logger.warn(
        { absPath, err: (err as Error).message },
        'docSidecar: version not recorded — sidecar unreadable',
      );
      return;
    }
    recordVersion(sidecar, content, savedBy, this.opts.now());
    writeSidecar(absPath, sidecar);
  }

  /** The doc view — mode, suggestions, threads, versions (spec/14 § Document editor). */
  getDocView(
    chatId: string,
    relPath: string,
  ): { ok: true; value: DocSidecarData } | { ok: false; code: DocErrorCode; message: string } {
    return this.docCall(chatId, relPath, (target) => readSidecar(target));
  }

  setDocMode(chatId: string, relPath: string, mode: DocMode) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      sidecar.mode = mode;
      writeSidecar(target, sidecar);
      return sidecar;
    });
  }

  acceptDocSuggestion(chatId: string, relPath: string, id: string) {
    return this.docCall(chatId, relPath, (target) => {
      let sidecar = readSidecar(target);
      const suggestion = sidecar.suggestions.find((s) => s.id === id);
      if (!suggestion) throw new DocActionRejection('not_found', `no such suggestion: ${id}`);
      if (suggestion.status !== 'pending') {
        throw new DocActionRejection(
          'conflict',
          `suggestion ${id} is already ${suggestion.status}`,
        );
      }
      const current = readFileSync(target, 'utf8');
      const next = applyFindReplace(current, suggestion.find, suggestion.replace);
      this.writeFile(chatId, relPath, next);
      sidecar = readSidecar(target);
      const landed = sidecar.suggestions.find((s) => s.id === id);
      /* v8 ignore next -- defensive only: the suggestion this function just read above cannot vanish between the two reads — nothing else in this synchronous call rewrites the sidecar's suggestion list. */
      if (landed) landed.status = 'accepted';
      writeSidecar(target, sidecar);
      return sidecar;
    });
  }

  rejectDocSuggestion(chatId: string, relPath: string, id: string) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      const suggestion = sidecar.suggestions.find((s) => s.id === id);
      if (!suggestion) throw new DocActionRejection('not_found', `no such suggestion: ${id}`);
      if (suggestion.status !== 'pending') {
        throw new DocActionRejection(
          'conflict',
          `suggestion ${id} is already ${suggestion.status}`,
        );
      }
      suggestion.status = 'rejected';
      writeSidecar(target, sidecar);
      return sidecar;
    });
  }

  /**
   * Applies every pending suggestion it can, in creation order, against the
   * document as each prior one left it — one `writeFile` (one version), not
   * one per suggestion. A suggestion whose `find` no longer uniquely matches
   * (edited since, or made stale by an earlier one in this same batch) is
   * left pending rather than failing the whole batch — the caller can see
   * which, and how many, by comparing the returned view's still-`pending`
   * suggestions against the ones it asked to accept.
   */
  acceptAllDocSuggestions(chatId: string, relPath: string) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      let content = readFileSync(target, 'utf8');
      let applied = 0;
      for (const s of sidecar.suggestions) {
        if (s.status !== 'pending') continue;
        try {
          content = applyFindReplace(content, s.find, s.replace);
          s.status = 'accepted';
          applied += 1;
        } catch (err) {
          /* v8 ignore next -- defensive only: applyFindReplace only ever throws DocConflictError. */
          if (!(err instanceof DocConflictError)) throw err;
          // Left pending — see the doc comment above.
        }
      }
      if (applied > 0) this.writeFile(chatId, relPath, content);
      writeSidecar(target, sidecar);
      return readSidecar(target);
    });
  }

  rejectAllDocSuggestions(chatId: string, relPath: string) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      for (const s of sidecar.suggestions) {
        if (s.status === 'pending') s.status = 'rejected';
      }
      writeSidecar(target, sidecar);
      return sidecar;
    });
  }

  /**
   * spec/14 § Document editor — comments both ways: the USER opening a new
   * thread. Queues the comment for the agent's next turn (`pendingDocComments`
   * / `consumeDocComments`) — the agent's own `patch_doc_comment` (mcp.ts) is
   * a SEPARATE method (`agentDocComment`, below) that does not queue anything,
   * since the agent already knows what it just said.
   */
  addDocComment(chatId: string, relPath: string, anchor: string, text: string) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      const thread: DocThread = {
        id: ulid(),
        anchor,
        resolved: false,
        comments: [{ id: ulid(), author: 'user', text, createdAt: this.opts.now() }],
      };
      sidecar.threads.push(thread);
      writeSidecar(target, sidecar);
      this.queueDocComment(chatId, relPath, thread.id, anchor, text);
      return sidecar;
    });
  }

  replyDocComment(chatId: string, relPath: string, threadId: string, text: string) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      const thread = sidecar.threads.find((t) => t.id === threadId);
      if (!thread) throw new DocActionRejection('not_found', `no such thread: ${threadId}`);
      thread.comments.push({ id: ulid(), author: 'user', text, createdAt: this.opts.now() });
      writeSidecar(target, sidecar);
      this.queueDocComment(chatId, relPath, thread.id, thread.anchor, text);
      return sidecar;
    });
  }

  resolveDocThread(chatId: string, relPath: string, threadId: string, resolved: boolean) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      const thread = sidecar.threads.find((t) => t.id === threadId);
      if (!thread) throw new DocActionRejection('not_found', `no such thread: ${threadId}`);
      thread.resolved = resolved;
      writeSidecar(target, sidecar);
      return sidecar;
    });
  }

  restoreDocVersion(chatId: string, relPath: string, versionId: string) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      const version = sidecar.versions.find((v) => v.id === versionId);
      if (!version) throw new DocActionRejection('not_found', `no such version: ${versionId}`);
      this.writeFile(chatId, relPath, version.content);
      const after = readSidecar(target);
      // `writeFile`'s own hook already pushed the restored content as a new
      // version with no `restoredFrom` (it doesn't know this write IS a
      // restore) — stamp it on the version that hook just appended, iff one
      // actually landed (restoring to what's already live is a no-op write).
      const pushed = after.versions.at(-1);
      if (pushed && pushed.content === version.content && pushed.restoredFrom === undefined) {
        pushed.restoredFrom = versionId;
        writeSidecar(target, after);
        return after;
      }
      return after;
    });
  }

  /**
   * Atomic binary write — same tmp-write + fsync + rename pattern
   * `writeFile`/`writeSidecar` use, just not text-only. Used by `exportDoc`
   * for the .docx/.pdf bytes it produces, which `writeFile` can't carry
   * (it's `content: string`, UTF-8 only).
   */
  private writeBinaryFileSync(absPath: string, data: Buffer): void {
    mkdirSync(dirname(absPath), { recursive: true });
    const tmp = `${absPath}.patch-tmp-${process.pid}`;
    writeFileSync(tmp, data, { mode: 0o644 });
    const fd = openSync(tmp, 'r');
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, absPath);
  }

  /**
   * spec/14 § Document editor, step 3 of 3 — opening a `.docx`: convert it
   * to the Markdown document the editor actually opens, leaving the
   * original untouched. Re-opening the SAME, unchanged `.docx` is a no-op
   * (`reused: true`) rather than reconverting — the `.md` may carry edits
   * (agent or user) made since the first open, and a `.docx` that hasn't
   * moved gives no reason to discard them. A `.docx` that HAS changed
   * (re-saved from Word) reconverts and overwrites the `.md`, but through
   * `writeFile`, so the previous content is kept as a version
   * (spec/14 § Document editor — History) rather than silently lost.
   */
  async convertDocx(
    chatId: string,
    relDocxPath: string,
  ): Promise<
    | { ok: true; value: { mdPath: string; warnings: string[]; reused: boolean } }
    | { ok: false; code: DocErrorCode; message: string }
  > {
    if (extname(relDocxPath).toLowerCase() !== '.docx') {
      return { ok: false, code: 'invalid', message: `not a .docx file: ${relDocxPath}` };
    }
    let docxAbsPath: string;
    try {
      docxAbsPath = this.resolveDocPath(chatId, relDocxPath);
    } catch (err) {
      return { ok: false, ...asDocActionRejection(err) };
    }
    const relMdPath = relDocxPath.slice(0, -'.docx'.length) + '.md';
    const mdAbsPath = join(dirname(docxAbsPath), relMdPath.slice(relMdPath.lastIndexOf('/') + 1));
    const mtimeMs = statSync(docxAbsPath).mtimeMs;

    if (existsSync(mdAbsPath)) {
      const existing = readSidecar(mdAbsPath);
      if (existing.sourceDocx?.path === relDocxPath && existing.sourceDocx.mtimeMs === mtimeMs) {
        return {
          ok: true,
          value: { mdPath: relMdPath, warnings: existing.importWarnings ?? [], reused: true },
        };
      }
    }

    const imagesDir = join(dirname(mdAbsPath), `${basename(relMdPath, '.md')}.files`);
    let markdown: string;
    let warnings: string[];
    try {
      ({ markdown, warnings } = await importDocx(docxAbsPath, imagesDir, dirname(mdAbsPath)));
    } catch (err) {
      return {
        ok: false,
        code: 'internal',
        message: `docx conversion failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    this.writeFile(chatId, relMdPath, markdown);
    const sidecar = readSidecar(mdAbsPath);
    sidecar.sourceDocx = { path: relDocxPath, mtimeMs };
    sidecar.importWarnings = warnings;
    writeSidecar(mdAbsPath, sidecar);
    return { ok: true, value: { mdPath: relMdPath, warnings, reused: false } };
  }

  /**
   * spec/14 § Document editor, step 3 of 3 — Download/Save as from the
   * editor's menu, and the agent's `patch_doc_export` tool. Writes the
   * exported file BESIDE the `.md` (same basename, new extension) through
   * the same `patch.file_changed` path every other write takes — so it is
   * immediately visible in the file browser and reachable by the agent too,
   * not just whichever surface asked for the download — and returns its
   * bytes so that surface can also hand the user a download directly.
   * `format: 'md'` is the trivial case (the document's own current bytes,
   * nothing written — there is nothing beside itself to write).
   */
  async exportDoc(
    chatId: string,
    relMdPath: string,
    format: DocExportFormat,
  ): Promise<
    | { ok: true; value: { path: string; mimeType: string; buffer: Buffer; warnings: string[] } }
    | { ok: false; code: DocErrorCode; message: string }
  > {
    if (extname(relMdPath).toLowerCase() !== '.md') {
      return { ok: false, code: 'invalid', message: `not a .md file: ${relMdPath}` };
    }
    let mdAbsPath: string;
    try {
      mdAbsPath = this.resolveDocPath(chatId, relMdPath);
    } catch (err) {
      return { ok: false, ...asDocActionRejection(err) };
    }
    const content = readFileSync(mdAbsPath, 'utf8');
    const baseDir = dirname(mdAbsPath);
    const stem = relMdPath.slice(0, -'.md'.length);
    // `resolveDocPath` above already proved this chat exists.
    const root = realpathSync(pathResolve(this.chatState.get(chatId)!.folder));

    if (format === 'md') {
      return {
        ok: true,
        value: {
          path: relMdPath,
          mimeType: 'text/markdown',
          buffer: Buffer.from(content, 'utf8'),
          warnings: [],
        },
      };
    }
    if (format === 'docx') {
      let result: { buffer: Buffer; warnings: string[] };
      try {
        result = await exportMarkdownToDocx(content, baseDir);
      } catch (err) {
        return {
          ok: false,
          code: 'internal',
          message: `docx export failed: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      const relOut = `${stem}.docx`;
      this.writeBinaryFileSync(join(baseDir, basename(relOut)), result.buffer);
      this.invalidateFileListCaches(root);
      this.emit({ type: 'patch.file_changed', chatId, path: relOut });
      return {
        ok: true,
        value: {
          path: relOut,
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          buffer: result.buffer,
          warnings: result.warnings,
        },
      };
    }
    // format === 'pdf'
    let buffer: Buffer;
    try {
      buffer = await exportMarkdownToPdf(content, baseDir);
    } catch (err) {
      if (err instanceof BrowserNotInstalledError) {
        return { ok: false, code: 'browser_missing', message: err.message };
      }
      return {
        ok: false,
        code: 'internal',
        message: `pdf export failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    const relOut = `${stem}.pdf`;
    this.writeBinaryFileSync(join(baseDir, basename(relOut)), buffer);
    this.invalidateFileListCaches(root);
    this.emit({ type: 'patch.file_changed', chatId, path: relOut });
    return {
      ok: true,
      value: { path: relOut, mimeType: 'application/pdf', buffer, warnings: [] },
    };
  }

  /** Owed to the agent's next turn — see `pendingDocComments` / `consumeDocComments`. */
  private queueDocComment(
    chatId: string,
    relPath: string,
    threadId: string,
    anchor: string,
    text: string,
  ): void {
    const owed = this.pendingDocComments.get(chatId) ?? [];
    owed.push({ path: relPath, threadId, anchor, text });
    this.pendingDocComments.set(chatId, owed);
  }

  /**
   * `patch_doc_suggest` (mcp.ts): the agent's own tracked edit in Propose
   * mode. Refused outright — naming the mode — everywhere else: `change`
   * should use `Edit`/`Write` directly, and `comment` touches no text at
   * all. `find` must be a CURRENTLY UNIQUE match, same contract `Edit`'s
   * `old_string` holds, checked at creation time so the agent learns about a
   * bad `find` immediately rather than when a human eventually clicks Accept.
   */
  suggestDoc(chatId: string, relPath: string, find: string, replace: string) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      if (sidecar.mode !== 'propose') {
        throw new DocActionRejection(
          'conflict',
          `this document is in ${sidecar.mode} mode, not propose — patch_doc_suggest is refused`,
        );
      }
      const current = readFileSync(target, 'utf8');
      const count = countOccurrences(current, find);
      if (count !== 1) {
        throw new DocActionRejection(
          'conflict',
          count === 0
            ? `"${find}" is not in the document`
            : `"${find}" matches ${count} places in the document — not unique`,
        );
      }
      const suggestion: DocSuggestion = {
        id: ulid(),
        find,
        replace,
        status: 'pending',
        createdAt: this.opts.now(),
      };
      sidecar.suggestions.push(suggestion);
      writeSidecar(target, sidecar);
      return suggestion;
    });
  }

  /** `patch_doc_comment` (mcp.ts): the agent opening a new thread — allowed in every mode. */
  agentDocComment(chatId: string, relPath: string, anchor: string, text: string) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      const thread: DocThread = {
        id: ulid(),
        anchor,
        resolved: false,
        comments: [{ id: ulid(), author: 'agent', text, createdAt: this.opts.now() }],
      };
      sidecar.threads.push(thread);
      writeSidecar(target, sidecar);
      return thread;
    });
  }

  /** `patch_doc_reply` (mcp.ts): the agent replying in an existing thread — allowed in every mode. */
  agentDocReply(chatId: string, relPath: string, threadId: string, text: string) {
    return this.docCall(chatId, relPath, (target) => {
      const sidecar = readSidecar(target);
      const thread = sidecar.threads.find((t) => t.id === threadId);
      if (!thread) throw new DocActionRejection('not_found', `no such thread: ${threadId}`);
      thread.comments.push({ id: ulid(), author: 'agent', text, createdAt: this.opts.now() });
      writeSidecar(target, sidecar);
      return thread;
    });
  }

  /**
   * Mark a chat `errored` before any SDK query is issued and surface a
   * `chat.error` through the normal per-chat bumpSeq path (monotonic +
   * persisted). Used by runQuery's pre-flight checks (F1 `claude_session_missing`,
   * F5 `folder_missing`) — no SDK query is started, no bad cwd / resume is
   * handed to the backend. NO FALLBACK: the failure surfaces immediately and
   * the next user action can explicitly start fresh.
   */
  private failPreflight(chatId: string, code: ChatErrorCode, message: string): void {
    this.recordRefusedTurn(chatId, { code, message });
    const seq = this.bumpSeq(chatId);
    const errorEvent: ChatErrorEvent = {
      type: 'chat.error',
      chatId,
      error: { code, message },
      seq,
    };
    this.emit(errorEvent);
    this.chatState.setLastError(chatId, { code, message, at: this.opts.now() });
    this.chatState.setActivity(chatId, 'errored');
    const cur = this.chatState.get(chatId);
    if (cur) cur.status = 'errored';
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      status: 'errored',
      lastError: { code, message, at: this.opts.now() },
      updatedAt: this.opts.now(),
    }));
    this.emitState(chatId);
    this.opts.logger.error({ chatId, code, message }, 'runQuery pre-flight failed (NO FALLBACK)');
  }

  /**
   * Stamp a published artifact into the chat's stream (spec/14 § Artifacts).
   * Goes through the normal bumpSeq path so the card is persisted + replayed
   * like any other timeline item. Slim by design — the page body stays on the
   * server; this carries only the URL to fetch it from.
   */
  emitArtifact(
    chatId: string,
    a: { artifactId: string; title: string; url: string; path: string },
  ): number {
    const seq = this.bumpSeq(chatId);
    this.emit({
      type: 'chat.artifact',
      chatId,
      artifactId: a.artifactId,
      title: a.title,
      url: a.url,
      path: a.path,
      updatedAt: this.opts.now(),
      seq,
    });
    return seq;
  }

  /**
   * Allocate a monotonic, persisted seq for a control-path `chat.error` that
   * the host emits OUTSIDE a running SDK query (F4 — the catch-all in
   * index.ts). When the chat is known, route through the normal bumpSeq path
   * so the seq is monotonic and persisted (never collides with a real stream
   * event at seq 0). When no chat context exists, returns OUT_OF_BAND_SEQ
   * (-1) — a clearly non-stream marker a surface must not treat as a replayable
   * event.
   */
  allocErrorSeq(chatId: string): number {
    if (this.chatState.has(chatId)) {
      const seq = this.bumpSeq(chatId);
      // The caller sends this error itself rather than through `emit`, so
      // nothing else will ever put its seq in the history log.
      this.chatLog.reserve(chatId, seq, this.branchIdFor(chatId));
      return seq;
    }
    return OUT_OF_BAND_SEQ;
  }

  /** Bump nextSeq for a chat, persist meta atomically, return the previous seq. */
  /**
   * Say, in the chat, that the permission mode was degraded to fit the model.
   *
   * Announced exactly ONCE per chat. A degrade patch performs silently is the
   * same bug as the one Claude Code was doing — but repeating it on every turn
   * of a long chat would bury the transcript, and the fact does not change
   * while the model and the configured mode do not.
   */
  private announcePermissionModeDegrade(
    chatId: string,
    from: SdkPermissionMode,
    to: SdkPermissionMode,
    model: string | undefined,
    reason: 'model' | 'apiKey' = 'model',
  ): void {
    const key = `${chatId}:${model ?? ''}:${from}:${to}:${reason}`;
    if (this.announcedModeDegrades.has(key)) return;
    this.announcedModeDegrades.add(key);
    this.opts.logger.warn(
      { chatId, model: model ?? null, configured: from, running: to },
      'permission mode degraded to one this model supports',
    );
    const ev: ChatMessageEvent = {
      type: 'chat.message',
      chatId,
      role: 'system',
      content:
        reason === 'apiKey'
          ? `Permission mode '${from}' is not run on an API-key account, because its ` +
            `classifier is billed per call. This chat is running on '${to}'. Use a ` +
            `subscription account to run '${from}'.`
          : `Permission mode '${from}' is not available on ${model ?? 'this model'}, ` +
            `so this chat is running on '${to}'. Move it to a model that supports ` +
            `'${from}', or choose a mode deliberately.`,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
    };
    this.emit(ev);
  }

  /**
   * Say, in the chat, that its Claude process group could not be reaped, so
   * what the turn started may still be running. Arrives after the turn has
   * ended, from a timer — a chat deleted in the meantime only gets the log.
   */
  private announceReapRefused(chatId: string, message: string): void {
    this.opts.logger.error({ chatId }, message);
    if (!this.chatState.has(chatId)) return;
    const ev: ChatMessageEvent = {
      type: 'chat.message',
      chatId,
      role: 'system',
      content:
        `The host could not stop the processes this chat's last turn started ` +
        `(${message}). They may still be running on this host.`,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
    };
    this.emit(ev);
  }

  private bumpSeq(chatId: string): number {
    const state = this.chatState.get(chatId);
    if (!state) throw new Error(`bumpSeq: unknown chatId ${chatId}`);
    // The history log is the seq authority (spec/02 § Sequence durability):
    // every seq it hands out is recorded in the log, so a restart resumes
    // above it. meta.json mirrors `nextSeq` when a turn settles
    // (`mirrorSeqToMeta`), not on every emit.
    const seq = this.chatLog.allocate(chatId, state.nextSeq, this.branchIdFor(chatId));
    state.nextSeq = seq + 1;
    state.lastUpdated = this.opts.now();
    return seq;
  }

  /**
   * Mirror the chat's seq position and last-updated time into meta.json. Done
   * when a turn settles and on shutdown — the log already holds every seq, so
   * this only keeps the meta the sidebar and hydrate read current.
   *
   * `sessionId` is NOT mirrored here — it is written immediately, at the
   * point it actually changes (`handleEnvelopeInner`), which is the only
   * correct value to persist. Re-asserting it from in-memory state on a delay
   * would clobber a legitimate out-of-band clear (an orphaned-session reset, a
   * hand edit) with a stale value the moment the next turn settles or the
   * process exits.
   */
  private mirrorSeqToMeta(chatId: string): void {
    const state = this.chatState.get(chatId);
    if (!state || !this.opts.metaStore.read(chatId)) return;
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      nextSeq: state.nextSeq,
      updatedAt: state.lastUpdated,
    }));
    this.chatState.noteMirrored(chatId);
  }

  /**
   * Make the history log durable and release it (shutdown). Also mirrors every
   * chat's seq into its meta, since seqs handed out outside a turn are not
   * mirrored anywhere else.
   */
  flushHistory(): void {
    // Only chats that moved since meta.json last held them. Rewriting all of a
    // host's loaded chats (6,400 on one) is synchronous disk work that froze
    // the event loop for 10-49 s, so the shutdown deadline could not even fire.
    for (const state of this.chatState.list()) {
      if (!this.chatState.needsMirror(state.chatId)) continue;
      try {
        this.mirrorSeqToMeta(state.chatId);
      } catch (err) {
        this.opts.logger.error(
          { chatId: state.chatId, err },
          'shutdown: could not mirror seq to meta',
        );
      }
    }
    this.chatLog.closeAll();
  }

  /** The branch history records for this chat are stamped with — its active track. */
  private branchIdFor(chatId: string): string {
    // A running turn keeps the track it started on, even if a fork queued
    // behind it has already made another track active.
    const turnBranch = this.turnBranches.get(chatId);
    if (turnBranch !== undefined) return turnBranch;
    const cached = this.branchIds.get(chatId);
    if (cached !== undefined) return cached;
    const meta = this.opts.metaStore.read(chatId);
    const currentSessionId = this.chatState.get(chatId)?.sessionId;
    // A turn about to start resumes `sessionId` — the true resume
    // target, and (spec/04 § Branching) it changes only once a fork's OWN
    // turn actually completes. `activeBranchId` changes the moment `forkChat`
    // is CALLED, which can be well before a fork carried through the queue
    // (or a message queued ahead of it) actually runs — so it is the wrong
    // signal for "which track is this turn on": match the branch whose
    // session is the one actually being resumed instead. A branch with no
    // session yet (the fork itself, on its own first turn) has nothing to
    // match, so it falls through to `activeBranchId`, which by then IS its
    // branch (`forkChat`'s creation already made it active).
    const bySession = currentSessionId
      ? meta?.branches?.find((b) => b.sessionId === currentSessionId)?.branchId
      : undefined;
    const branchId = bySession ?? meta?.activeBranchId ?? `${chatId}-b0`;
    this.branchIds.set(chatId, branchId);
    return branchId;
  }

  private harnessOf(chatId: string): HarnessId {
    return harnessOfModel(this.chatState.get(chatId)?.model);
  }

  /** `~/.patch/chats/<chatId>` — the chat's own dir. */
  private chatDirFor(chatId: string): string {
    return dirname(this.opts.metaStore.pathFor(chatId));
  }

  /**
   * Make the chat's session ready for a turn on `harness` that resumes
   * `sessionId`, and the run options naming the private config dir the
   * provider runs under for this chat, if it keeps one (spec/02 § Provider
   * adapters).
   */
  private async readySession(
    chatId: string,
    harness: HarnessId,
    sessionId: string | undefined,
  ): Promise<{ configDir?: string }> {
    const traits = HARNESS_TRAITS[harness];
    const chatDir = this.chatDirFor(chatId);
    if (sessionId !== undefined) {
      await traits.prepareSession({
        chatId,
        folder: this.chatState.get(chatId)!.folder,
        chatDir,
        sessionId,
        sessionStoreRoot: this.sessionStoreRoot,
        logger: this.opts.logger,
      });
    }
    const configDir = traits.configDir(chatDir);
    return configDir !== undefined ? { configDir } : {};
  }

  /** The chat's private config dir, if its provider keeps one — a root
   * `view_file` may read from besides the chat folder. */
  chatConfigDir(chatId: string): string | undefined {
    return HARNESS_TRAITS[this.harnessOf(chatId)].configDir(this.chatDirFor(chatId));
  }

  /**
   * Append one history record for a chat, stamped with its branch and open
   * turn. Throws `HistoryWriteError`; a running turn records the failure so it
   * ends `history_write_failed` rather than carrying on.
   */
  /**
   * A turn refused before it could start (signed out, folder gone, session
   * gone) is still an outcome. It goes in the history log as a turn that
   * started and ended failed with the reason, so the server, which decides
   * the chat's status from turn facts alone, can say why (spec/12 § Chat
   * status). A turn already open records its own end instead.
   */
  private recordRefusedTurn(chatId: string, error: { code: ChatErrorCode; message: string }): void {
    const state = this.chatState.get(chatId);
    if (!state || this.chatLog.currentTurnId(chatId) !== undefined) return;
    const turnId = randomUUID();
    try {
      this.chatLog.beginTurn(chatId, turnId);
      this.logRecord(chatId, {
        k: 'turn.start',
        harness: this.harnessOf(chatId),
        model: state.model ?? null,
        origin: state.turnOrigin ?? 'user',
      });
      this.logRecord(chatId, { k: 'turn.end', outcome: 'failed', error }, { sync: true });
    } catch (err) {
      this.opts.logger.error(
        { chatId, err: (err as Error).message },
        'history log: could not record a refused turn',
      );
    } finally {
      this.chatLog.endTurn(chatId);
    }
  }

  private logRecord(
    chatId: string,
    body: Parameters<ChatLog['append']>[1],
    o: { seq?: number; sync?: boolean; nativeRef?: NativeRef; dedupeKey?: string } = {},
  ): boolean {
    try {
      return this.chatLog.append(chatId, body, { branchId: this.branchIdFor(chatId), ...o });
    } catch (err) {
      if (err instanceof HistoryWriteError) this.noteHistoryFailure(chatId, err);
      throw err;
    }
  }

  /**
   * End the running turn in the history log: its outcome, the error it ended
   * on, and the usage the harness reported. Never throws — the turn is already
   * over, and a log that cannot take this record has already failed it loudly.
   */
  private closeTurnInHistory(
    chatId: string,
    outcome: TurnOutcome,
    error: { code: ChatErrorCode; message: string } | undefined,
    limit?: TurnLimit,
  ): void {
    this.closeToolRun(chatId);
    this.historyFailures.delete(chatId);
    this.runningForks.delete(chatId);
    const usage = this.turnUsage.get(chatId);
    this.turnUsage.delete(chatId);
    // The server decides the chat's status from the turn's end (spec/12 § Chat
    // status). Say first what this host still holds queued for the chat, so a
    // drain reads as one piece of work rather than idle between its turns.
    this.emitState(chatId);
    try {
      this.chatLog.append(
        chatId,
        {
          k: 'turn.end',
          outcome,
          ...(error !== undefined ? { error } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(usage !== undefined ? { usage } : {}),
        },
        { branchId: this.branchIdFor(chatId), sync: true },
      );
    } catch (err) {
      this.opts.logger.error(
        { chatId, outcome, err: (err as Error).message },
        'history log: could not record the end of a turn',
      );
    }
    this.chatLog.endTurn(chatId);
    this.turnBranches.delete(chatId);
    // And the chat's state once more, after the end: the last frame of a turn
    // (its closing words, whether it was stopped) is read against the status
    // the end gave it, never against a turn the server still holds open.
    this.emitState(chatId);
    this.opts.onTurnEnd?.(
      chatId,
      this.runningOnAccount.get(chatId),
      this.personTurns.delete(chatId),
    );
    try {
      this.mirrorSeqToMeta(chatId);
    } catch (err) {
      this.opts.logger.error({ chatId, err }, 'could not mirror seq to meta after a turn');
    }
  }

  /** A turn whose history append failed before its query started: undo what runQuery set up. */
  private abandonTurnOnHistoryFailure(chatId: string, err: HistoryWriteError): void {
    this.aborters.delete(chatId);
    this.runningTurn.delete(chatId);
    this.persistPendingTurns(chatId);
    this.reportHistoryFailure(chatId, err, undefined);
    this.closeTurnInHistory(chatId, 'failed', {
      code: 'history_write_failed',
      message: err.message,
    });
  }

  /**
   * Fail the chat loudly because its history could not be written (spec/04 §
   * History). The turn does not carry on and is not retried: every retry
   * would show things the chat then fails to remember.
   */
  private reportHistoryFailure(
    chatId: string,
    err: HistoryWriteError,
    causeSeq: number | undefined,
  ): void {
    const message = `This chat's history could not be saved, so the turn was stopped. ${err.message}`;
    const at = this.opts.now();
    this.emit(
      {
        type: 'chat.error',
        chatId,
        error: { code: 'history_write_failed', message },
        seq: OUT_OF_BAND_SEQ,
        ...(causeSeq !== undefined ? { causeSeq } : {}),
      },
      { skipHistory: true },
    );
    this.chatState.setLastError(chatId, { code: 'history_write_failed', message, at });
    const state = this.chatState.get(chatId);
    if (state) state.status = 'errored';
    if (this.opts.metaStore.read(chatId)) {
      this.opts.metaStore.update(chatId, (m) => ({
        ...m,
        status: 'errored',
        lastError: { code: 'history_write_failed', message, at },
        updatedAt: at,
      }));
    }
    this.chatState.setActivity(chatId, 'errored');
    this.emitState(chatId);
    this.opts.logger.error({ chatId, err: err.message }, 'turn failed: history_write_failed');
  }

  private noteHistoryFailure(chatId: string, err: HistoryWriteError): void {
    this.opts.logger.error({ chatId, err: err.message }, 'history log append failed');
    const aborter = this.aborters.get(chatId);
    if (aborter && !this.historyFailures.has(chatId)) {
      this.historyFailures.set(chatId, err);
      aborter.abort();
    }
  }

  /**
   * Put a chat-scoped event with a seq into the history log BEFORE anyone sees
   * it (spec/04 § History). Durable events are stored whole; a permission
   * request as its own record; any other seq'd event (an error) only reserves
   * its seq. Returns false when the event is a harness re-send of one this turn
   * already logged, in which case it is not shown either.
   */
  private logEmitted(
    chatId: string,
    event: WireEvent,
    seq: number,
  ): false | { nativeRef?: NativeRef; branchId?: string } {
    if (isLoggedEvent(event)) {
      // A tool-run summary is Patch's own and lands whenever the model answers,
      // often in a later turn — it belongs to no harness message, so it takes
      // no native ref (and no dedupe key derived from one).
      const ref =
        event.type === 'chat.tool_run_summary' ? undefined : this.envelopeRefs.get(chatId);
      const logged = this.logRecord(
        chatId,
        { k: 'event', event: stripSurfaceId(event) },
        {
          seq,
          // A person's message is the one thing that cannot be regenerated.
          sync: event.type === 'chat.message' && event.role === 'user',
          ...(ref !== undefined ? { nativeRef: ref, dedupeKey: nativeDedupeKey(ref, event) } : {}),
        },
      );
      if (!logged) return false;
      // The track it was logged on, so the server's record can lay out each
      // branch's history itself (spec/04 § Branching).
      const branchId = this.branchIdFor(chatId);
      return ref !== undefined ? { nativeRef: ref, branchId } : { branchId };
    }
    if (event.type === 'chat.permission_request') {
      this.logRecord(
        chatId,
        {
          k: 'permission.request',
          requestId: event.requestId,
          tool: event.request.tool,
          args: event.request.args,
          ...(event.request.description !== undefined
            ? { description: event.request.description }
            : {}),
          ...(event.expiry !== undefined ? { expiresAt: event.expiry.at } : {}),
        },
        { seq },
      );
      return {};
    }
    this.logRecord(chatId, { k: 'seq.reserve' }, { seq });
    return {};
  }

  /**
   * Send a turn record the log just wrote to the server's record (spec/01 §
   * Chat record) through the outbox. A subagent's turns are not on the wire,
   * like the rest of it.
   */
  private sendTurnBoundary(chatId: string, record: LogRecord): void {
    const boundary = turnBoundaryOf(chatId, record);
    if (!boundary) return;
    if (this.chatState.get(chatId)?.subagent) return;
    this.opts.emit(boundary);
  }

  /**
   * Send an entry the log just wrote on a side branch to the server's record
   * (spec/04 § Parallel branches). A side branch is never broadcast live, so
   * this is the only way its content reaches the server, which answers every
   * history request for it. Sent whole, with its branch and provider id.
   */
  private sendSideBranchEntry(chatId: string, record: LogRecord): void {
    if (record.rec.k !== 'event' || !this.opts.recordOnly) return;
    if (this.chatState.get(chatId)?.subagent) return;
    const branch = this.opts.metaStore
      .read(chatId)
      ?.branches?.find((b) => b.branchId === record.branchId);
    if (branch?.sideThread !== true) return;
    const [entry] = recordEntries(chatId, [record], {
      rehydrate: (result) => this.chatLog.rehydrate(result),
      onUnreadable: (seq, err) =>
        this.opts.logger.warn(
          { chatId, seq, err: err.message },
          'side branch: a tool result whose stored body is missing is sent as a reference',
        ),
    });
    if (entry) this.opts.recordOnly(entry);
  }

  /**
   * The chat's whole record as the server takes it, for the one-time record
   * import (spec/01 § Chat record): every entry of its log, whole and with its
   * provider id and branch, every turn boundary and every settled question.
   */
  recordForImport(chatId: string): WireEvent[] {
    if (!this.chatState.get(chatId)) throw new ChatNotFoundError(chatId);
    let unreadable = 0;
    const restartState = { afterMarker: false };
    const entries = recordEntries(chatId, this.chatLog.read(chatId), {
      rehydrate: (result) => this.chatLog.rehydrate(result),
      onUnreadable: () => {
        unreadable += 1;
      },
    });
    if (unreadable > 0) {
      this.opts.logger.warn(
        { chatId, unreadable },
        'record import: tool results whose stored body is missing are sent as references',
      );
    }
    // An old chat's restart re-sends read as their own messages in the record,
    // as they do in a chat written since (`restartResendAsOwnMessage`).
    return entries.map((e) => restartResendAsOwnMessage(e, restartState));
  }

  /**
   * A `patch_agent` subagent's whole record for the one-time subagent import
   * (`01-server.md` § Record import), read straight from its log on disk. A
   * subagent the host is not holding is NOT loaded to do it (spec/02 § Chat
   * loading: the host holds only chats with live or owed work), and its log is
   * released again afterwards. Throws `ChatNotFoundError` for a chat that is
   * not a subagent on this host.
   */
  delegateRecordForImport(chatId: string): WireEvent[] {
    if (this.chatState.loaded(chatId)) return this.recordForImport(chatId);
    if (!this.opts.metaStore.read(chatId)?.subagent) throw new ChatNotFoundError(chatId);
    const logWasOpen = this.chatLog.isOpen(chatId);
    try {
      let unreadable = 0;
      const restartState = { afterMarker: false };
      const entries = recordEntries(chatId, this.chatLog.read(chatId), {
        rehydrate: (result) => this.chatLog.rehydrate(result),
        onUnreadable: () => {
          unreadable += 1;
        },
      });
      if (unreadable > 0) {
        this.opts.logger.warn(
          { chatId, unreadable },
          'record import: tool results whose stored body is missing are sent as references',
        );
      }
      return entries.map((e) => restartResendAsOwnMessage(e, restartState));
    } finally {
      if (!logWasOpen) this.chatLog.close(chatId);
    }
  }

  /**
   * Central emit wrapper. Records chat-scoped stream events into the per-chat
   * recent-events ring (backing patch_peek) before fanning out via the
   * injected emit. Every event the
   * host emits goes through here.
   */
  private emit(event: WireEvent, o: { skipHistory?: boolean } = {}): void {
    if (event.type === 'chat.permission_response' && event.chatId) {
      this.settledPermissionEchoes.delete(event.requestId);
      this.settledPermissionEchoes.set(event.requestId, event);
      if (this.settledPermissionEchoes.size > SETTLED_ECHO_CAP) {
        this.settledPermissionEchoes.delete(this.settledPermissionEchoes.keys().next().value!);
      }
    }
    const chatId = (event as { chatId?: unknown }).chatId;
    const seq = (event as { seq?: unknown }).seq;
    // The provider's own id for what was logged, and its track, for the server's record.
    let nativeRef: NativeRef | undefined;
    let branchId: string | undefined;
    if (
      !o.skipHistory &&
      typeof chatId === 'string' &&
      chatId.length > 0 &&
      typeof seq === 'number' &&
      seq >= 0 &&
      this.chatState.has(chatId)
    ) {
      const logged = this.logEmitted(chatId, event, seq);
      if (!logged) {
        this.opts.logger.info(
          { chatId, seq, type: event.type },
          'history: dropped a harness re-send of an event this turn already logged',
        );
        return;
      }
      nativeRef = logged.nativeRef;
      branchId = logged.branchId;
    }
    // spec/02 § Native subagent dispatch — a `patch_delegate` subagent is
    // invisible to the user: the local bookkeeping above (seq index, history
    // below) still runs, for `maybeSettleDelegate` to read back. Its entries
    // reach the server's record only wrapped with their parent
    // (`host.delegate_entry`), which keeps them against the subagent for the
    // parent's read-only transcript and never broadcasts them. Nothing else
    // about it is sent: the server only ever creates a sidebar row from
    // `chat.spawned` (chat-registry.ts), so a subagent that never sends one is
    // unreachable from every surface built on top of it — sidebar, search,
    // notifications, badges — with nothing to filter at each of them.
    const subagent = typeof chatId === 'string' ? this.chatState.get(chatId)?.subagent : undefined;
    if (subagent) {
      this.delegateLastActivity.set(chatId as string, this.opts.now());
      if (isOutboxEvent(event)) {
        this.opts.emit({
          type: 'host.delegate_entry',
          parentChatId: subagent.parentChatId,
          event: {
            ...event,
            ...(nativeRef !== undefined ? { nativeRef } : {}),
            ...(branchId !== undefined ? { branchId } : {}),
          },
        } as WireEvent);
      }
      if (!o.skipHistory) this.trackToolRun(event);
      return;
    }
    this.opts.emit(
      nativeRef !== undefined || branchId !== undefined
        ? ({
            ...event,
            ...(nativeRef !== undefined ? { nativeRef } : {}),
            ...(branchId !== undefined ? { branchId } : {}),
          } as WireEvent)
        : event,
    );
    if (!o.skipHistory) this.trackToolRun(event);
    this.trackHookToolTally(event);
    this.trackRunningBash(event);
  }

  /**
   * spec/20-hooks.md § On the agent's response — always-on tool-call tally,
   * independent of `summarizeToolRun`. Counts by tool name; read and cleared
   * by `maybeCheckAgentResponseHooks` at turn settle.
   */
  private trackHookToolTally(event: WireEvent): void {
    if (event.type !== 'chat.tool_call') return;
    let tally = this.hookToolTally.get(event.chatId);
    if (!tally) {
      tally = new Map();
      this.hookToolTally.set(event.chatId, tally);
    }
    tally.set(event.tool, (tally.get(event.tool) ?? 0) + 1);
  }

  /**
   * "Ran 2 commands, read 1 file" — a cheap, deterministic rendering of a
   * tool tally for a hook's own context (spec/20-hooks.md § On the agent's
   * response). Not the nicer web copy (`toolSummary.ts`'s `toolRunNarrative`)
   * — that is user-facing prose this is not; a hook author reads this
   * verbatim in their own script/prompt, so the exact words don't carry the
   * weight a transcript label would.
   */
  private static describeHookToolTally(tally: Map<string, number> | undefined): string {
    if (!tally || tally.size === 0) return 'No tool calls';
    return [...tally].map(([tool, n]) => `${tool} ×${n}`).join(', ');
  }

  /**
   * spec/14 § Tool runs — follow the live stream's tool runs. A groupable call
   * joins the open run; anything a surface would draw as its own row between
   * two calls (a message, an edit, a Monitor, a view_file, a permission card,
   * an artifact) closes it, as does the end of the turn.
   */
  private trackToolRun(event: WireEvent): void {
    if (!this.opts.summarizeToolRun) return;
    const chatId = (event as { chatId?: unknown }).chatId;
    if (typeof chatId !== 'string' || !this.chatState.has(chatId)) return;
    let run = this.toolRuns.get(chatId);
    if (!run) {
      run = { calls: [] };
      this.toolRuns.set(chatId, run);
    }
    switch (event.type) {
      case 'chat.tool_call':
        if (isGroupableToolCall(event.tool, event.args)) {
          run.calls.push({ callId: event.callId, tool: event.tool, args: event.args });
          this.narrateToolRun(chatId, run);
        } else {
          this.closeToolRun(chatId);
        }
        return;
      case 'chat.tool_result': {
        // The summary describes what happened, not what was attempted, so a
        // call's outcome rides along with it.
        const call = run.calls.find((c) => c.callId === event.callId);
        if (!call) return;
        call.failed = event.isError === true;
        if (call.failed) {
          call.outcome =
            typeof event.result === 'string' ? event.result : JSON.stringify(event.result ?? '');
        }
        return;
      }
      case 'chat.message':
        this.closeToolRun(chatId);
        return;
      case 'chat.permission_request':
      case 'chat.artifact':
        this.closeToolRun(chatId);
        return;
      default:
        return;
    }
  }

  /**
   * While a run is open, keep a one-line AI narration of it current ("Looking
   * at the picture…") so no tool call ever shows as a bare static row. One
   * generation at a time per run; calls that arrive meanwhile are caught by a
   * single follow-up, so a long run costs a handful of queries, not one per call.
   */
  private narrateToolRun(chatId: string, run: ToolRunState): void {
    const gen = this.opts.summarizeToolRun;
    const state = this.chatState.get(chatId);
    if (!gen || !state) return;
    if (run.narrating) {
      run.narrationStale = true;
      return;
    }
    run.narrating = true;
    run.narrationStale = false;
    const calls = run.calls.map(({ tool, args, failed, outcome }) => ({
      tool,
      args,
      ...(failed !== undefined ? { failed } : {}),
      ...(outcome !== undefined ? { outcome } : {}),
    }));
    const callIds = run.calls.map((c) => c.callId);
    const settle = (result: { summary: string } | { error: string }): void => {
      run.narrating = false;
      if (run.closed || !this.chatState.has(chatId)) return;
      try {
        this.emit({
          type: 'chat.tool_run_summary',
          chatId,
          callIds,
          live: true,
          ...('summary' in result
            ? { summary: result.summary }
            : { summary: null, error: result.error }),
          seq: this.bumpSeq(chatId),
        });
      } catch (err) {
        this.opts.logger.error({ chatId, err }, 'tool run narration: could not stamp it');
      }
      if (run.narrationStale) this.narrateToolRun(chatId, run);
    };
    void gen({ chatId, folder: state.folder, calls, live: true }).then(
      (summary) => settle({ summary }),
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.opts.logger.warn({ chatId, callIds, err: message }, 'tool run narration failed');
        settle({ error: message });
      },
    );
  }

  /**
   * Close a chat's open tool run. Every run, even a lone call, is summarised in the background and its label (or
   * the reason there is none) stamped into the stream, keyed by its call ids.
   */
  private closeToolRun(chatId: string): void {
    const gen = this.opts.summarizeToolRun;
    const run = this.toolRuns.get(chatId);
    if (!gen || !run || run.calls.length === 0) return;
    const calls = run.calls;
    run.calls = [];
    run.closed = true;
    // Each closed run gets its own record: a late live narration holds the old one.
    this.toolRuns.set(chatId, { calls: [] });
    const state = this.chatState.get(chatId);
    if (!state) return;
    const callIds = calls.map((c) => c.callId);
    const stamp = (result: { summary: string } | { error: string }): void => {
      if (!this.chatState.has(chatId)) return;
      try {
        this.emit({
          type: 'chat.tool_run_summary',
          chatId,
          callIds,
          ...('summary' in result
            ? { summary: result.summary }
            : { summary: null, error: result.error }),
          seq: this.bumpSeq(chatId),
        });
      } catch (err) {
        this.opts.logger.error({ chatId, err }, 'tool run summary: could not stamp it');
      }
    };
    void gen({
      chatId,
      folder: state.folder,
      calls: calls.map(({ tool, args, failed, outcome }) => ({
        tool,
        args,
        ...(failed !== undefined ? { failed } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
      })),
    }).then(
      (summary) => stamp({ summary }),
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.opts.logger.warn({ chatId, callIds, err: message }, 'tool run summary failed');
        stamp({ error: message });
      },
    );
  }

  /**
   * Diagnostics readout of the most-recent query's resume argument for a chat
   * (spec/02 ## Host restart behaviour). Returns `undefined` if no query has
   * run for the chat this process. `resumeSessionId` mirrors `options.resume`
   * handed to the SDK — `null`-equivalent (`undefined`) for a fresh first
   * turn, the persisted `meta.sessionId` for a resumed turn. Surfaced on
   * the live control UDS so the restart-resume guarantee (D3-6) is observable
   * against the running app.
   */
  lastQueryDiagnostics(
    chatId: string,
  ): { resumeSessionId: string | undefined; at: number } | undefined {
    return this.lastQuery.get(chatId);
  }

  /**
   * The mode the chat's NEXT turn will use: chat override → host default →
   * `auto` (spec/02 § Permission mode). Resolved here, on the
   * host that owns both scopes, and carried on `chat.state` so no surface
   * has to re-derive it from a host default it does not have.
   */
  /**
   * Whether this host currently holds a usable backend credential — a LIVE
   * re-read, not the boot-time snapshot, so a `claude login` since boot counts.
   * Callers use it to refuse a dispatch before creating a chat that could never
   * run a turn: spawning first made the server settle the run as `ok` for work
   * that never happened (spec/08 § Logs calls that `dispatch-error`). Checks
   * the host's own resolution — first stored key with credit
   * the host's active account.
   */
  /**
   * The account this chat's current — or most recent — turn resolved onto.
   *
   * For attributing what a turn SPENDS — usage reports, and the failure that
   * says a key is out of credit. Deliberately not part of chat state: it is a
   * property of the turn, and the next turn resolves the host's keys again
   * (spec/10 § Backend credentials — multiple accounts).
   */
  accountRunningOn(chatId: string): string | undefined {
    return this.runningOnAccount.get(chatId);
  }

  async backendCredential(model?: string, preferredAccountId?: string): Promise<OAuthCheckResult> {
    // A chat that names an account is checked against that account: one with
    // `auto` off runs for the chat locked to it whatever the order holds.
    return await this.resolveOAuth(
      model ?? this.opts.defaultModel?.(),
      preferredAccountId !== undefined
        ? { chatId: 'pending-spawn', preferredAccountId, check: true }
        : undefined,
    );
  }

  /**
   * The mode this chat's next turn will run under (spec/02 § Permission mode).
   *
   * It is simply what the chat is carrying — there is no resolution chain to
   * walk. Every chat is stamped at creation (`spawnChat`) and every chat
   * restored from disk is stamped on the way in (`stampMissingPermissionMode`),
   * so a chat in state with no mode is a bug rather than a case to paper over
   * with the host default.
   */
  chatPermissionMode(chatId: string): SdkPermissionMode {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (state.permissionMode === undefined) {
      throw new Error(`chat ${chatId} carries no permission mode`);
    }
    return state.permissionMode;
  }

  /** This host's id, for callers that emit frames on the host's behalf. */
  get hostId(): string {
    return this.opts.hostId;
  }

  /**
   * Set the host-wide default (spec/02 § Permission mode). It seeds the chats
   * created AFTER it and reaches no existing chat: every chat already carries
   * its own mode, and quietly re-pointing them here is the behaviour the stamp
   * exists to prevent.
   */
  setPermissionModeDefault(mode: SdkPermissionMode): void {
    this.opts.permissionModeDefault = mode;
  }

  /**
   * Set the per-provider overrides of the host default (spec/02 § Permission
   * mode). Refuses a mode the provider cannot run rather than swapping it.
   */
  setProviderPermissionDefaults(defaults: Record<string, SdkPermissionMode>): void {
    for (const [id, mode] of Object.entries(defaults)) {
      const modes = (HARNESS_PERMISSION_MODES as Record<string, readonly SdkPermissionMode[]>)[id];
      if (!modes?.includes(mode)) {
        throw new Error(`provider ${id} cannot run permission mode ${mode}`);
      }
    }
    this.providerPermissionDefaults = { ...defaults };
  }

  private providerPermissionDefaults: Record<string, SdkPermissionMode> = {};

  /** The mode a new chat on `model` is stamped with: its provider's default, else the host's. */
  private permissionModeDefaultFor(model: string | null | undefined): SdkPermissionMode {
    const own = this.providerPermissionDefaults[harnessOfModel(model)];
    if (own !== undefined) return own;
    const dflt = this.permissionModeDefault();
    return harnessModesInclude(model, dflt) ? dflt : 'default';
  }

  /** The host-wide default currently in force. */
  permissionModeDefault(): SdkPermissionMode {
    return this.opts.permissionModeDefault ?? 'auto';
  }

  /** Settings → Goals: how many refusals in a row end a goal's pushing. */
  setGoalRefusalLimit(limit: number): void {
    this.goalRefusalLimit = limit;
  }

  /**
   * Update the Manager's live bounded-context window (from `host.settings`
   * → `managerContextWindow`). Takes effect on the Manager's next turn.
   */
  setManagerContextWindow(window: number): void {
    this.opts.managerContextWindow = window;
  }

  /** The Manager prompt (`managerPrompt`), appended to the Manager's turns from its next one. */
  setManagerPrompt(prompt: string): void {
    this.managerPrompt = prompt;
  }

  /**
   * Point the Manager at a folder (spec/06 § Manager prompt and folder). Done
   * now when the Manager is idle, else at the start of its next turn, so a
   * running turn is never moved under itself.
   */
  setManagerFolder(folder: string): void {
    this.wantedManagerFolder = folder;
    const state = this.chatState.get(SPECIAL_THREAD_IDS.manager);
    if (state && state.activity !== 'running' && state.activity !== 'awaiting-permission') {
      this.applyManagerFolder();
    }
  }

  /**
   * Move the Manager to the wanted folder: its chat folder changes and its
   * provider session is retired (a session belongs to its folder), with a
   * divider saying so. A path that is not a folder on this host is refused
   * in the Manager's record, and the folder stays as it was.
   */
  private applyManagerFolder(): void {
    const chatId = SPECIAL_THREAD_IDS.manager;
    const wanted = this.wantedManagerFolder;
    const state = this.chatState.get(chatId);
    if (wanted === undefined || !state || state.folder === wanted) return;
    this.wantedManagerFolder = undefined;
    const say = (content: string): void => {
      this.emit({
        type: 'chat.message',
        chatId,
        role: 'system',
        content,
        seq: this.bumpSeq(chatId),
        createdAt: this.opts.now(),
      });
    };
    let isFolder = false;
    try {
      isFolder = statSync(wanted).isDirectory();
    } catch {
      isFolder = false;
    }
    if (!isFolder) {
      this.opts.logger.error({ folder: wanted }, 'manager: folder refused, not a folder here');
      // Said once per path: the same setting arrives again at every restart.
      if (this.opts.metaStore.read(chatId)?.folderRefused === wanted) return;
      this.opts.metaStore.update(chatId, (m) => ({ ...m, folderRefused: wanted }));
      const host = this.opts.hostName?.() ?? this.opts.hostId;
      say(`Folder not changed: ${wanted} is not a folder on ${host}`);
      return;
    }
    state.folder = wanted;
    this.opts.metaStore.update(chatId, (m) => {
      const { folderRefused: _refused, ...rest } = m;
      void _refused;
      return { ...rest, folder: wanted };
    });
    const hadSession = state.sessionId !== undefined;
    this.retireSession(chatId);
    say(`Folder changed · ${wanted}${hadSession ? ' · new session' : ''}`);
    this.opts.logger.info({ folder: wanted }, 'manager: folder changed');
    this.emitState(chatId);
  }

  /**
   * Change this chat's permission mode (spec/02 § Permission mode). There is no
   * clearing it: a chat always has a mode, so the only thing this can do is
   * replace one with another.
   *
   * Written through to the chat's meta, so it outlives this host.
   */
  setChatPermissionMode(chatId: string, mode: SdkPermissionMode): void {
    const s = this.chatState.get(chatId);
    if (!s) throw new ChatNotFoundError(chatId);
    const previous = s.permissionMode;
    s.permissionMode = mode;
    this.opts.metaStore.update(chatId, (m) => ({ ...m, permissionMode: mode }));
    this.emitState(chatId);
    // The running process keeps the mode its turn started with unless told.
    void setLiveRunPermissionMode(chatId, mode).catch((err: unknown) => {
      this.opts.logger.error(
        { err, chatId, mode },
        'could not move the running turn to the new permission mode',
      );
    });
    // Re-picking the mode a chat is already on changes nothing, so it marks
    // nothing — the line records where the conversation changed, not where the
    // menu was opened.
    if (previous !== mode) this.markPermissionModeChange(chatId, mode);
  }

  /**
   * Claude Code itself landed this turn on `plan` — the mode it was given
   * (e.g. `bypassPermissions`) is unavailable to this host's `claude` build or
   * this chat's model, and Claude Code substituted `plan` rather than
   * `default` (spec/02 § Permission mode's plan-mode exception). Unlike every
   * OTHER substitution target, `plan` is not a dead end — it still means
   * normal per-tool-call approval, the same thing a person choosing `plan`
   * gets — so this stamps the chat onto `plan` exactly as `setChatPermissionMode`
   * does for a person's own choice, marking the record `automatic` so the
   * transcript says Claude Code made the change, not the person the chat
   * belongs to.
   */
  private recordAutomaticPermissionModeChange(chatId: string, mode: SdkPermissionMode): void {
    const s = this.chatState.get(chatId);
    if (!s || s.permissionMode === mode) return;
    s.permissionMode = mode;
    this.opts.metaStore.update(chatId, (m) => ({ ...m, permissionMode: mode }));
    this.emitState(chatId);
    this.markPermissionModeChange(chatId, mode, { automatic: true });
  }

  /**
   * Record, in the transcript, that the chat's permission mode changed here
   * (spec/02 § Permission mode). It is a `system` `chat.message` carrying the
   * new mode, the same arrangement a compaction boundary uses — so a surface
   * that does not know the field still renders the one-line record.
   *
   * The marker is also written to the chat's meta, because Claude Code's own
   * transcript has no idea this happened: nothing else would replay it once
   * this host process is gone. `automatic` marks the plan-mode exception —
   * Claude Code made the change, not the mode control.
   */
  private markPermissionModeChange(
    chatId: string,
    mode: SdkPermissionMode,
    opts: { automatic?: boolean } = {},
  ): void {
    const automatic = opts.automatic === true;
    this.logRecord(chatId, {
      k: 'permission.mode',
      mode,
      ...(automatic ? { automatic: true as const } : {}),
    });
    const seq = this.bumpSeq(chatId);
    const at = this.opts.now();
    this.opts.metaStore.update(chatId, (m) => ({
      ...m,
      permissionModeMarks: [
        ...(m.permissionModeMarks ?? []),
        { seq, mode, at, ...(automatic ? { automatic: true as const } : {}) },
      ],
      updatedAt: at,
    }));
    this.emit(this.permissionModeMarkEvent(chatId, mode, seq, automatic));
  }

  /**
   * Say in the chat that this turn runs on a different account because the
   * last one ran out (spec/10 § Backend credentials). Emitted as a system line,
   * so it is logged and replayed like every other message.
   */
  private sayAccountSwitch(
    chatId: string,
    model: string | undefined,
    fromId: string,
    toId: string,
  ): void {
    const reason = this.opts.accountSpent?.(model, fromId);
    if (!reason?.spent) return;
    // Both accounts spent (a shared pool, or a rotation walking a spent host):
    // nothing has credit to move to, so "switched" would be a false claim that
    // flips back and forth every turn. The turn fails with its own limit message.
    if (this.opts.accountSpent?.(model, toId)?.spent) return;
    const from = this.opts.accountLabel?.(model, fromId) ?? fromId;
    const to = this.opts.accountLabel?.(model, toId) ?? toId;
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `Switched from ${from} to ${to} — ${from} is out of credit`,
      seq: this.bumpSeq(chatId),
      accountSwitch: { from, to, ...(reason.until !== undefined ? { until: reason.until } : {}) },
    });
    this.emitState(chatId);
  }

  /** The wire frame for one recorded mode change; one owner for live and replay. */
  private permissionModeMarkEvent(
    chatId: string,
    mode: SdkPermissionMode,
    seq: number,
    automatic = false,
  ): ChatMessageEvent {
    return {
      type: 'chat.message',
      chatId,
      role: 'system',
      content: permissionModeChangeLine(mode, automatic),
      seq,
      permissionModeChange: mode,
      ...(automatic ? { permissionModeChangeAutomatic: true as const } : {}),
    };
  }

  /**
   * Change the model this chat runs on (spec/04 § Model). Takes effect on the
   * chat's NEXT turn: `runQuery` reads `state.model` as it starts, so a turn
   * already in flight keeps the model it began on and is not interrupted.
   *
   * Validated against the host's live catalogue when one is wired, and REFUSED
   * — leaving the chat on the model it was already running — when the id is not
   * offered or the catalogue cannot be read. Written through to the chat's meta
   * so the change outlives this host, then announced with a `chat.state` so
   * every surface holding the chat converges on it.
   *
   * The host's last-used model is deliberately NOT updated: that value seeds
   * what NEW chats start on, and a change scoped to one chat must not silently
   * repoint every future spawn (spec/04 § Model).
   */
  async setChatModel(
    chatId: string,
    model: string,
    opts?: {
      /** spec/04 § History — "switch and compact": the cheap path for a huge
       * chat. Ignored (falls through to the default full native handoff) when
       * this isn't actually a cross-provider switch, or the outgoing harness
       * has no digest generator configured for it. */
      compact?: boolean;
      /** Once the model has changed, run the turn this chat owes on it. */
      retry?: boolean;
    },
  ): Promise<void> {
    const s = this.chatState.get(chatId);
    if (!s) throw new ChatNotFoundError(chatId);
    if (this.opts.knownModelIds) {
      let known: ReadonlySet<string>;
      try {
        known = await this.opts.knownModelIds();
      } catch (err) {
        // Can't check ⇒ can't honour. Reported as "this host has no
        // catalogue" because from the caller's side that is exactly the
        // situation: there is no list to pick from right now.
        throw new NoModelCatalogueError(this.opts.hostId, (err as Error).message);
      }
      if (!known.has(model)) throw new UnknownModelError(this.opts.hostId, model);
      // Re-read: awaiting the catalogue yields, so the chat could have been
      // deleted underneath us. Mutating a state object that is no longer in the
      // registry would write the change nowhere and report success.
      if (!this.chatState.get(chatId)) throw new ChatNotFoundError(chatId);
    }
    // spec/04 § Provider switches — a chat keeps one provider for its life.
    // Choosing another provider's model starts a new linked chat, which the
    // surface asks the server to draft; a request that still arrives here
    // (an older surface) is refused and the chat keeps its model.
    if (
      !isReservedSpecialThread(chatId) &&
      s.model !== undefined &&
      harnessOfModel(s.model) !== harnessOfModel(model)
    ) {
      throw new ProviderSwitchNeedsNewChatError(chatId, s.model, model);
    }
    s.model = model;
    this.opts.metaStore.update(chatId, (m) => {
      const { switchedFrom: _dropped, ...rest } = m;
      void _dropped;
      return { ...rest, model };
    });
    // Approval mode follows the provider: a mode the new model cannot run moves
    // to its static closest (wire `closestPermissionModeForModel`), recorded as
    // an automatic change so the transcript says it was not the user's pick.
    const current = this.chatPermissionMode(chatId);
    const closest = closestPermissionModeForModel(current, model);
    if (closest !== current) this.recordAutomaticPermissionModeChange(chatId, closest);
    this.emitState(chatId);
    // After the state is out, so the re-sent turn starts on the new model.
    if (opts?.retry) this.resumeRateLimitedNow(chatId);
  }

  /**
   * Put the Manager and Speakers on the account's `specialThreadModel`
   * (Settings → Manager; spec/06 § Session rotation). Each thread already on it
   * is left alone; the rest switch like any mid-chat model change, from their
   * next turn. A model this host does not offer is refused, naming it.
   */
  async applySpecialThreadModel(model: string): Promise<void> {
    for (const chatId of Object.values(SPECIAL_THREAD_IDS)) {
      const s = this.chatState.get(chatId);
      if (!s || s.model === model) continue;
      await this.setChatModel(chatId, model);
    }
  }

  /**
   * Lock this chat to another shared account from its next turn, or (`null`)
   * hand the choice back to the account strategy (spec/10 § Backend
   * credentials — preferred account). Written through to meta so it outlives
   * this host. Whether the host holds the account is the caller's check.
   */
  setChatPreferredAccount(chatId: string, accountId: string | null): void {
    const s = this.chatState.get(chatId);
    if (!s) throw new ChatNotFoundError(chatId);
    const previous = s.preferredAccountId;
    if (accountId === null) delete s.preferredAccountId;
    else s.preferredAccountId = accountId;
    this.opts.metaStore.update(chatId, (m) => {
      const { preferredAccountId: _drop, ...rest } = m;
      return accountId === null ? rest : { ...rest, preferredAccountId: accountId };
    });
    this.emitState(chatId);
    // Subagents inherit the parent's lock, so they follow it when it moves.
    // Only those still on the old lock: one given its own account stays there.
    if (previous !== undefined && previous !== accountId) {
      for (const child of this.chatState.list()) {
        if (child.subagent?.parentChatId === chatId && child.preferredAccountId === previous) {
          this.setChatPreferredAccount(child.chatId, accountId);
        }
      }
    }
    // A chat waiting out its old account's limit has a new account to try. Any
    // trace of the pause counts, not only a parked turn: a limit that parked
    // nothing still has a block and a reset timer, and left standing they kept
    // announcing "resumes automatically at 20:00" for a chat already running on
    // the new account.
    if (
      this.creditParked(chatId) ||
      this.limitBlocks.has(chatId) ||
      this.rateLimitTimers.has(chatId) ||
      this.rateLimitPendingTurns.has(chatId)
    ) {
      this.resumeRateLimitedNow(chatId);
    }
  }

  /**
   * Set this chat's Claude thinking-effort override from its NEXT turn
   * (spec/04 § Effort), or clear it with `effort: null`. Unlike `setChatModel`
   * there IS a clear reading — `null` is a real, requestable value meaning "no
   * override, let the model decide" — so it is not required to carry a level.
   *
   * Refused when the chat's current model is not on the Claude backend
   * (`EffortNotSupportedError`): Codex has no equivalent option, and the chat
   * must not be left thinking it switched when it did not.
   */
  async setChatEffort(chatId: string, effort: EffortLevel | null): Promise<void> {
    const s = this.chatState.get(chatId);
    if (!s) throw new ChatNotFoundError(chatId);
    if (!modelSupportsEffort(s.model)) throw new EffortNotSupportedError(chatId, s.model);
    s.effort = effort ?? undefined;
    this.opts.metaStore.update(chatId, (m) => ({ ...m, effort: effort ?? undefined }));
    this.emitState(chatId);
  }

  /**
   * How many of this host's chats are running on something other than the mode
   * a chat created right now would be stamped with (`host.host`). Every chat
   * carries a mode, so counting chats that HAVE one would only ever report the
   * chat count.
   */
  permissionOverrideCount(): number {
    const dflt = this.permissionModeDefault();
    let n = 0;
    for (const c of this.chatState.list()) {
      if (c.permissionMode !== undefined && c.permissionMode !== dflt) n++;
    }
    return n;
  }

  /**
   * The chat's full current `chat.state` frame, for a (re)connect replay: model,
   * context and background-task count included, so a server registry rebuilt
   * from the replay does not lose them.
   */
  currentStateEvent(chatId: string): ChatStateEvent | undefined {
    return this.buildStateEvent(chatId);
  }

  private emitState(chatId: string): void {
    if (!this.stopping) {
      this.trackSnoozeOutcome(chatId);
      this.wakeIfSnoozeComplete(chatId);
    }
    if (this.aggregateActivity(chatId) === 'running') {
      if (!this.runningSince.has(chatId)) this.runningSince.set(chatId, this.opts.now());
    } else {
      this.runningSince.delete(chatId);
    }
    const ev = this.buildStateEvent(chatId);
    /* v8 ignore next -- defensive only: every caller fetches/mutates the same chat's state synchronously (no `await`) immediately before calling emitState, so chatState can never go missing out from under it via the public API. */
    if (!ev) return;
    this.emit(ev);
  }

  /**
   * Turns this host owes the chat beyond the one its log has open, while it
   * is still working (a drain holds `running` until its queue is empty): those
   * queued behind it, and one it has begun setting up but not yet started.
   * The server counts them as work still to do, so a drain does not read idle
   * between its turns.
   */
  private turnsOwed(chatId: string): number {
    // A chat that settled has finished its piece of work: a turn queued after
    // that (a todo auto-advance, a self-wake) is new work, owed once it starts.
    if (this.chatState.get(chatId)?.activity !== 'running') return 0;
    const queued = this.turnQueues.get(chatId)?.length ?? 0;
    const starting = this.chatLog.currentTurnId(chatId) === undefined ? 1 : 0;
    return queued + starting;
  }

  /**
   * A provider that takes no system prompt (an ACP agent) is never given the
   * Manager prompt (spec/06 § Manager prompt and folder). Said in the Manager's thread
   * once per session, not on every turn: the flag is cleared whenever the
   * session is.
   */
  private noteManagerPromptNotApplied(chatId: string, model: string | undefined): void {
    if (this.managerPrompt === undefined || this.managerPrompt.trim() === '') return;
    const meta = this.opts.metaStore.read(chatId);
    if (!meta || meta.managerPromptNoted === true) return;
    this.opts.metaStore.update(chatId, (m) => ({ ...m, managerPromptNoted: true }));
    const provider = providerDescriptor(providerForModel(model)).label;
    this.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `Manager prompt not applied · ${provider} takes no system prompt`,
      seq: this.bumpSeq(chatId),
      createdAt: this.opts.now(),
    });
  }

  /**
   * What a turn appends to the system prompt: the patch-tools guidance, then
   * on the Manager's turns only the Manager prompt, and for a subagent its reply note.
   */
  private appendedPromptFor(chatId: string): { toolsPrompt?: string } {
    const parts = [
      this.harnessConfig.toolsPrompt,
      chatId === SPECIAL_THREAD_IDS.manager ? this.managerPrompt : undefined,
      this.opts.metaStore.read(chatId)?.subagent ? SUBAGENT_REPLY_INSTRUCTION : undefined,
    ].filter((p): p is string => p !== undefined && p.trim() !== '');
    return parts.length > 0 ? { toolsPrompt: parts.join('\n\n') } : {};
  }

  /** {@link sessionInfo}'s last answer per chat, recomputed only when the record grows. */
  private readonly sessionInfoCache = new Map<
    string,
    { lastSeq: number; sessionId: string; info: NonNullable<ChatStateEvent['session']> }
  >();

  /**
   * A special thread's current provider session: the messages it has carried
   * since it began and when that was; `null` with no session.
   */
  private sessionInfo(chatId: string, lastSeq: number): ChatStateEvent['session'] {
    const sessionId = this.chatState.get(chatId)?.sessionId;
    const meta = this.opts.metaStore.read(chatId);
    if (sessionId === undefined || !meta) return null;
    const cached = this.sessionInfoCache.get(chatId);
    if (cached && cached.lastSeq === lastSeq && cached.sessionId === sessionId) return cached.info;
    const info = {
      messages: this.sessionMessages(chatId, meta),
      startedAt: meta.sessionStartedAt ?? meta.updatedAt,
    };
    this.sessionInfoCache.set(chatId, { lastSeq, sessionId, info });
    return info;
  }

  /** One-line snippet of the chat's latest user/assistant message, or null. */
  private lastMessagePreview(chatId: string): string | null {
    const head = this.chatLog.lastMessage(chatId);
    return head === null ? null : makePreviewSnippet(head);
  }

  /**
   * Build the current `chat.state` frame without emitting it — the pure half
   * of `emitState`, so a caller that needs the frame (a status probe, a test)
   * gets an authoritative activity even when it missed the live running ->
   * idle edge while disconnected (patch/todo.md — "Patch showing stop after
   * message has returned").
   */
  private buildStateEvent(chatId: string): ChatStateEvent | undefined {
    const s = this.chatState.get(chatId);
    if (!s) return undefined;
    const rateLimitResumingAt = this.rateLimitResumingAt.get(chatId) ?? null;
    const resumeKind = rateLimitResumingAt !== null ? this.resumeKindMap.get(chatId) : undefined;
    const runningOn = this.runningOnAccount.get(chatId);
    const runningLabel =
      runningOn !== undefined ? this.opts.accountLabel?.(s.model, runningOn) : undefined;
    const lastSeq = this.chatLog.recordedHighWater(chatId);
    const ev: ChatStateEvent = {
      type: 'chat.state',
      ...(runningOn !== undefined && runningLabel !== undefined
        ? { account: { id: runningOn, label: runningLabel } }
        : {}),
      chatId,
      hostId: this.opts.hostId,
      preferredAccountId: s.preferredAccountId ?? null,
      // How far this host's own log of the chat reaches; the server compares it
      // with what it has committed (spec/01 § Message log).
      ...(lastSeq >= 0 ? { lastSeq } : {}),
      // What was said last (not the first prompt, which is `preview`), so a
      // surface not subscribed to the chat can show it and mark it unread.
      lastMessagePreview: this.lastMessagePreview(chatId),
      // The seq of that message: the unread dot counts agent messages only, not
      // every record the log gains (notes, call summaries, tool rows).
      ...(this.chatLog.lastMessageSeq(chatId) >= 0
        ? { lastMessageSeq: this.chatLog.lastMessageSeq(chatId) }
        : {}),
      // The server decides the chat's status from the turn and question facts
      // this host reports (spec/12 § Chat status). `activity` and `lastError`
      // are only for a server too old to (no `serverStatus` in its auth.ok):
      // the server link strips them for any server that does.
      activity: this.aggregateActivity(chatId),
      // A fact the server counts as owed work: turns this host holds queued
      // to run once the current one ends, and one it is already setting up.
      queuedTurns: this.turnsOwed(chatId),
      // spec/06 § Bounded context — a special thread's current session.
      ...(isReservedSpecialThread(chatId) ? { session: this.sessionInfo(chatId, lastSeq) } : {}),
      // spec/12 § Continue — a fact for the server: the last turn's process died
      // with the machine and nothing has continued it yet.
      ...(this.interruptedChats.has(chatId) ? { interrupted: true } : {}),
      // spec/09 § Whose turn it was — who started the turn this state belongs
      // to. Carried on every emit, not just the settling one, so a surface (or
      // the server) that joins mid-turn already knows what the idle frame will
      // mean when it arrives.
      turnOrigin: s.turnOrigin,
      // spec/09 § A turn the user stopped — whether the turn this state belongs
      // to was killed by the user instead of finishing. Carried on every emit
      // for the same reason `turnOrigin` is: the frame the server acts on is
      // the running → idle edge, and it has to speak for the turn that ended.
      turnStopped: s.turnStopped,
      // spec/09 § A turn that failed — whether this errored turn is final. Read
      // by the server on the edge into `errored` to decide whether to notify.
      turnRetrying: s.turnRetrying,
      permissionMode: this.chatPermissionMode(chatId),
      lastUpdated: s.lastUpdated,
      // spec/14 § Sidebar ordering — drives sidebar ordering instead of
      // `lastUpdated`. Carried on every emit for the same reason `lastUpdated`
      // is: a surface that joins mid-chat converges on the truth without
      // asking.
      lastUserActivity: s.lastUserActivity,
      createdAt: s.createdAt,
      pinned: s.pinned,
      pinnedAt: s.pinnedAt,
      disabled: s.disabled,
      status: s.status,
      snoozedUntil: s.snoozedUntil,
      snoozeRecords: s.snoozeRecords,
      runningSince: this.runningSince.get(chatId) ?? null,
      // spec/04 § Hidden — only meaningful while active; an archived chat keeps
      // the flag as where it returns to, but is drawn as archived.
      hidden: s.hidden,
      name: s.name,
      preview: s.preview,
      goal: s.goal,
      goalQueue: s.goalQueue,
      goalReminderEvery: s.goalReminderEvery,
      goalCheckInEvery: s.goalCheckInEvery,
      goalProgress: s.goalProgress,
      lastGoal: s.lastGoal,
      reminder: s.reminder,
      reminderEvery: s.reminderEvery,
      statusSummary: s.statusSummary,
      statusKind: s.statusKind,
      statusDeclared: s.declaredStatus !== null,
      // spec/09 § What the message says — the closing text of the turn this
      // state belongs to. Carried on EVERY emit like `turnOrigin`/`turnStopped`
      // rather than only the settling one, so the frame the server acts on (the
      // running → idle edge) speaks for the turn that ended without the reader
      // having to stitch two frames together.
      turnSummary: s.turnSummary,
      todos: s.todos,
      // spec/02 § Self-wake ("Visible, never invisible"): a scheduled future turn
      // is never hidden state. Read straight from wake.json (the source of
      // truth, so it's right after a restart or a catch-up fire) rather than
      // mirroring it onto chat_state, where it could drift.
      pendingWake: toPendingWake(this.wake.peek(chatId)),
      folder: s.folder,
      // The wire's shape only: `outOfCredit` is the host's own note (meta.json)
      // and a frame carrying it fails the server's decode and is dropped.
      lastError:
        s.lastError === null
          ? null
          : { code: s.lastError.code, message: s.lastError.message, at: s.lastError.at },
      rateLimitResumingAt,
      ...(resumeKind !== undefined ? { resumeKind } : {}),
      waitingForWakeSince: this.waitingForWakeSince.get(chatId) ?? null,
      // Not gated on a resume time: a limit nobody parked is still a limit, and
      // the block is the whole structured account of it (spec/12).
      limitBlock: this.limitBlocks.get(chatId) ?? null,
      // spec/12 § A usage or rate limit — what releases the pause, and whether
      // credit has come back for a chat that stopped for it.
      // Set whenever a turn is held owed on a limit, a park restored with no
      // recorded behaviour following the current setting: the server reads it
      // as "the host still holds the owed turn" (spec/12 § Limits and sign-in).
      limitNext:
        this.limitNext.get(chatId) ??
        (this.rateLimitPendingTurns.has(chatId) ? this.limitBehaviour : null),
      // The limit the held turn met, whole, on every frame while it is held.
      limitHold: this.rateLimitPendingTurns.has(chatId)
        ? (this.limitHolds.get(chatId) ?? null)
        : null,
      creditReturned: this.creditReturned.has(chatId),
      // spec/02 § Background task completions — how many of this chat's
      // patch_watch tasks are still running after the turn that launched them
      // ended. Read straight off the persisted watch records (watch.ts), not
      // folded from the transcript: a watch's `running` status IS the count.
      // Sent on EVERY state emit, `0` included: `0` is the positive claim that
      // nothing is running, and a surface that never hears it is talking to a
      // host that does not track them and must show no background state at
      // all.
      // Running `patch_delegate` subagents are background work too: the chat is
      // idle but agents it launched are still going.
      backgroundTasks: this.watch.count(chatId) + this.countRunningDelegates(chatId),
      // The sub-agent share of the count above, so surfaces can tell agents from tasks.
      runningAgents: this.countRunningDelegates(chatId),
      // spec/14 § Composer — context ring. `null` is "not measured", never zero.
      context: s.context ?? null,
      // spec/04 § Model — the model the chat's NEXT turn will run on, carried on
      // EVERY state emit rather than only the one that follows a change, so a
      // surface that opened the chat late (or reconnected) converges on it too.
      // It is also the acknowledgement of a `chat.model_request`. Omitted when
      // the chat has no model of its own; the surface must not read that as a
      // model, only as "unchanged, and don't guess".
      ...(s.model !== undefined ? { model: s.model } : {}),
      // spec/04 § Effort — the Claude thinking-effort level the chat's NEXT
      // turn will run at, carried on every emit for the same reason `model`
      // is. Omitted for a chat on the Codex backend — effort does not apply
      // there, and the field must not be read as "overridable but unset".
      ...(modelSupportsEffort(s.model) ? { effort: s.effort ?? null } : {}),
    };
    return ev;
  }
}

/**
 * The longest closing text a `chat.state` will carry (spec/09 § What the message
 * says). Sized for where it ends up rather than for the wire: an Android push
 * and a desktop toast both cut a long body themselves, and they cut it blind —
 * mid-word, with no ellipsis — so the host does it here where the text is
 * still whole and the cut can be made somewhere sensible.
 */
const TURN_SUMMARY_MAX = 240;

/** The most recent assistant message in the chat's rolling window, if any. */
function lastAssistantMessage(state: ChatState): ChatMessageSnapshot | undefined {
  for (let i = state.lastMessages.length - 1; i >= 0; i--) {
    const msg = state.lastMessages[i];
    if (msg?.role === 'assistant') return msg;
  }
  return undefined;
}

/**
 * An assistant's final message reduced to one line a notification can carry, or
 * `null` when there was nothing to reduce.
 *
 * Whitespace is collapsed, not just trimmed: the agent's last word is usually
 * markdown — headings, bullet lists, blank lines — and a push body and a toast
 * both render it as a single run of text, where the raw newlines read as gaps
 * rather than structure.
 */
function toTurnSummary(raw: string): string | null {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  if (text.length <= TURN_SUMMARY_MAX) return text;
  // Leave room for the ellipsis, then back up to the last word boundary — but
  // only if one is near enough the end to be a cut rather than a truncation of
  // its own. A single unbroken 300-character token has no boundary worth
  // finding, so it is cut where it is.
  const cut = cutAt(text, TURN_SUMMARY_MAX - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const body = lastSpace >= TURN_SUMMARY_MAX / 2 ? cut.slice(0, lastSpace) : cut;
  return `${body.replace(/[\s,;:.!?—–-]+$/, '')}…`;
}

/**
 * Project a persisted `WakeRecord` down to the wire's `PendingWake` — the
 * surface only needs what the bar renders (when it fires, what it will say, and
 * any validity cutoff), not the host's bookkeeping (`chatId`, `createdAt`).
 */
function toPendingWake(rec: WakeRecord | null): PendingWake | null {
  if (!rec) return null;
  return {
    message: rec.message,
    fireAt: rec.fireAt,
    ...(rec.notAfter !== undefined ? { notAfter: rec.notAfter } : {}),
    ...(rec.every !== undefined ? { every: rec.every } : {}),
    // A loop absorbing a tick because the chat is busy — `fireAt` is stale
    // until `onTurnEnd` arms the next one, so surfaces read this instead of
    // a countdown to a time that isn't real yet.
    ...(rec.waiting === true ? { waiting: true } : {}),
  };
}

/**
 * Group 20 fix #3: compute a unified-diff-ish text for the surface to
 * render alongside the raw permission card. Conservative — we just join
 * old + new strings with `--- a/<path>` / `+++ b/<path>` so surfaces
 * that don't have Monaco can still show *something* meaningful. NO
 * FALLBACK: if the tool args don't match the expected shape this
 * returns null and the surface falls back to args-summary rendering.
 */
function computeEditInfo(
  tool: string,
  args: Record<string, unknown>,
): { filePath: string; proposedDiff: string } | null {
  if (tool === 'Edit' && typeof args['file_path'] === 'string') {
    const fp = args['file_path'] as string;
    const oldStr = typeof args['old_string'] === 'string' ? (args['old_string'] as string) : '';
    const newStr = typeof args['new_string'] === 'string' ? (args['new_string'] as string) : '';
    return {
      filePath: fp,
      proposedDiff: unifiedDiff(fp, oldStr, newStr),
    };
  }
  if (tool === 'Write' && typeof args['file_path'] === 'string') {
    const fp = args['file_path'] as string;
    const content = typeof args['content'] === 'string' ? (args['content'] as string) : '';
    return {
      filePath: fp,
      proposedDiff: unifiedDiff(fp, '', content),
    };
  }
  if (tool === 'NotebookEdit' && typeof args['notebook_path'] === 'string') {
    const fp = args['notebook_path'] as string;
    const oldStr = typeof args['old_source'] === 'string' ? (args['old_source'] as string) : '';
    const newStr = typeof args['new_source'] === 'string' ? (args['new_source'] as string) : '';
    return {
      filePath: fp,
      proposedDiff: unifiedDiff(fp, oldStr, newStr),
    };
  }
  return null;
}

/**
 * spec/14 § File browser — live updates: the absolute path a file-editing
 * tool call is ABOUT, read straight off its args — no diff, no reversal, just
 * "which file". Shares `computeEditInfo`'s per-tool arg shape (Edit/Write's
 * `file_path`, NotebookEdit's `notebook_path`) but skips building a
 * `unifiedDiff` this caller has no use for. Returns null for any other tool,
 * or when the expected arg is missing/not a string.
 */
function editToolFilePath(tool: string, args: Record<string, unknown>): string | null {
  if (tool === 'Edit' || tool === 'Write') {
    return typeof args['file_path'] === 'string' ? (args['file_path'] as string) : null;
  }
  if (tool === 'NotebookEdit') {
    return typeof args['notebook_path'] === 'string' ? (args['notebook_path'] as string) : null;
  }
  return null;
}

function unifiedDiff(filePath: string, before: string, after: string): string {
  const beforeLines = before === '' ? [] : before.split('\n');
  const afterLines = after === '' ? [] : after.split('\n');
  let out = `--- a/${filePath}\n+++ b/${filePath}\n@@ -1,${beforeLines.length} +1,${afterLines.length} @@\n`;
  for (const l of beforeLines) out += `-${l}\n`;
  for (const l of afterLines) out += `+${l}\n`;
  return out;
}

function resolveAbsForChat(root: string, fp: string): string {
  /* v8 ignore next -- defensive only: the sole caller passes `state?.folder ?? ''`, and that `state` lookup is itself unreachable-as-undefined (see the ignore comment at its call site) — `root` is always a real folder path through the public API. */
  if (root.length === 0) return fp;
  if (fp.startsWith('/')) return fp;
  // Lazy resolve via path.join semantics — node:path is not statically
  // imported here, so we do a simple join. NO FALLBACK: if the host
  // cwd doesn't match the chat folder, the dirty-marker comparison
  // simply misses (acceptable graceful degrade for a non-critical UX).
  return root.endsWith('/') ? `${root}${fp}` : `${root}/${fp}`;
}

/**
 * Raised when a surface answers `approve_with_edits` with a payload the named
 * tool cannot take. NO FALLBACK: the caller denies the tool call and reports
 * this, rather than approving a call whose answer was silently dropped —
 * which for `AskUserQuestion` means the agent proceeding on an answer the user
 * never gave (spec/02 § Questions are not approvals).
 */
export class PermissionEditInvalidError extends Error {}

/**
 * The `updatedInput` an `approve_with_edits` produces for `tool`
 * (spec/03 § Answering with content). `editedNewString` is ONE string, and
 * where it lands is per-tool: the three file-edit tools take it as the new file
 * content, and `AskUserQuestion` takes it as the JSON-encoded answers the user
 * picked. Anything else has no argument for it to land in, which is an error,
 * not a pass-through.
 */
function updatedInputForPermissionEdit(
  tool: string,
  args: Record<string, unknown>,
  edited: string,
): Record<string, unknown> {
  if (tool === 'Edit') return { ...args, new_string: edited };
  if (tool === 'Write') return { ...args, content: edited };
  if (tool === 'NotebookEdit') return { ...args, new_source: edited };
  if (tool === 'AskUserQuestion') return { ...args, answers: parseQuestionAnswers(edited) };
  throw new PermissionEditInvalidError(
    `approve_with_edits: tool '${tool}' has no editable argument to substitute into`,
  );
}

/**
 * The surface's JSON answers for an `AskUserQuestion`, validated to the shape
 * the tool's own `answers` argument declares: `{[questionText]: string}`, a
 * multi-select's labels already joined into that one string. Throws on anything
 * else — an unparseable or wrong-shaped answer must be visible, because the
 * failure it replaces (approving with `answers` absent) looks to the agent like
 * a question that was asked and answered with nothing.
 */
function parseQuestionAnswers(edited: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(edited);
  } catch (err) {
    throw new PermissionEditInvalidError(
      `AskUserQuestion answers are not valid JSON: ${(err as Error).message}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PermissionEditInvalidError(
      'AskUserQuestion answers must be a JSON object of question text -> answer',
    );
  }
  const answers: Record<string, string> = {};
  for (const [question, answer] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof answer !== 'string' || answer.length === 0) {
      throw new PermissionEditInvalidError(
        `AskUserQuestion answer for ${JSON.stringify(question)} is not a non-empty string`,
      );
    }
    answers[question] = answer;
  }
  if (Object.keys(answers).length === 0) {
    throw new PermissionEditInvalidError('AskUserQuestion answers object is empty');
  }
  return answers;
}

/**
 * G2-d4: clean a raw user prompt into a one-line preview snippet for the
 * sidebar. Strips dev control-token markers ([[edit]], [[permission]], …),
 * collapses whitespace, and truncates. Returns null if nothing readable
 * remains (e.g. a bare `[[permission]]` marker), so we never overwrite a
 * meaningful label with an empty string.
 */
export function makePreviewSnippet(prompt: string): string | null {
  // Strip the appended `[Attachments]` block first so a pasted image never
  // titles/previews the chat with a raw file path. When the turn was
  // attachment-ONLY (no typed text), label it from the attachment instead of
  // returning null (which would leave the row showing only its folder).
  const attIdx = prompt.indexOf(`${ATTACHMENT_BLOCK_HEADER}\n`);
  const body = attIdx >= 0 ? prompt.slice(0, attIdx) : prompt;
  const cleaned = body
    .replace(/\[\[[^\]]*\]\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '') {
    if (attIdx < 0) return null;
    // Tolerate a `)` in the display name (e.g. `photo (1).jpg`) so an
    // image-only turn is still labelled from its filename rather than falling
    // through — same fragility fixed in `parseAttachmentBlock`.
    const m = /- (image|file): .+[/\\][^\s/\\]+ \((.*)\)/.exec(prompt.slice(attIdx));
    if (!m) return null;
    /* v8 ignore next -- `m[2]` is the `(.*)` group; a successful match always defines it (possibly as ''), so the `?? ''` fallback is unreachable defensive code. */
    const name = (m[2] ?? '').trim();
    if (m[1] === 'image') return name && name.toLowerCase() !== 'image' ? name : 'Image';
    return name !== '' ? name : 'Attachment';
  }
  const MAX = 120;
  return cleaned.length > MAX ? `${cutAt(cleaned, MAX - 1)}…` : cleaned;
}

/** What names one harness message's event in the log, so a re-send of it is recognised. */
function nativeDedupeKey(ref: NativeRef, event: WireEvent): string {
  return `${ref.harness}:${ref.id}:${identityHash(eventIdentity(event) ?? event.type)}`;
}

/** The MCP server's arguments plus the tools this chat's provider keeps natively. */
function mcpArgsOmitting(args: string[], model: string | undefined): string[] {
  const omitted = patchToolsOmittedFor(model);
  return omitted.length > 0 ? [...args, `--omit-tools=${omitted.join(',')}`] : args;
}

/** The provider session a side branch runs in, when it has one yet. */
function branch0SessionId(
  meta: { branches?: Array<{ branchId: string; sessionId?: string }> } | null | undefined,
  branchId: string,
): string | undefined {
  return meta?.branches?.find((b) => b.branchId === branchId)?.sessionId;
}
