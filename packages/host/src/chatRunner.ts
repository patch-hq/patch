import {
  harnessOfModel,
  harnessOfSessionId,
  HARNESS_TRAITS,
  harnessTraitsForModel,
} from './harnesses.js';
import { survivingTurn, agentPidFor } from './durableTurn.js';
import { cancelBashCall } from './cancelCommand.js';
import type { SleepWatch } from './sleepWatch.js';
import { expandHome } from './expandHome.js';
import { SharedMcpPool } from './sharedMcp.js';
import { mcpHttpHeaders } from './mcpClient.js';
// Host's session manager.
//
// Owns chat_state, the per-chat AbortControllers, the per-chat seq counter,
// and the bridge from SDK envelopes to `@patch/wire` events. Public methods
// on `Daemon` are the action-execution interface used by group 7+ over the
// server-daemon WS link, and by the loopback CLI control HTTP.
//
// Per spec/02-host.md and spec/04-chats-and-folders.md.

import { existsSync, realpathSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ulid } from 'ulid';
import type { Logger } from 'pino';
import { modelSupportsEffort, DEFAULT_AUTO_JOBS } from '@patch/wire';
import type {
  WireEvent,
  ChatActivity,
  ChatMessageEvent,
  ChatStoppedEvent,
  AutoJobSettings,
  HarnessId,
  LogRecord,
  McpServerConfig,
  EffortLevel,
} from '@patch/wire';

import { ChatMeta, type MetaStore, type UnreadableChat } from './meta.js';
import { type ExtraMcpServer, type SdkEnvelope, type SdkRunOptions } from './sdkBackend.js';
import { persistedUserContent, type SessionProbe } from './history.js';
import { extractNotes } from './notes.js';
import { randomUUID } from 'node:crypto';
import {
  ChatStateMap,
  chatStateFromMeta,
  lastAssistantMessage,
  type ChatState,
  type ChatLastError,
} from './chatState.js';
import { ChatEvents, nativeDedupeKey, type ChatEventsPort } from './chat/events.js';
import type { ChatContext, ChatOpts } from './chat/context.js';
import { ChatPermissions } from './chat/permissions.js';
import { ChatLifecycle } from './chat/lifecycle.js';
import { ChatSnooze } from './chat/snooze.js';
import { GoalJudgeInput } from './chat/goalJudgeInput.js';
import { GoalRunner } from './chat/goalRunner.js';
import { ChatTodos } from './chat/todos.js';
import { AgentResponseHooks, buildHookAdviceBlock } from './chat/agentResponseHooks.js';
import { PendingWork } from './chat/pendingWork.js';
import { WakeScheduler, parseDelayMs, type WakeRecord } from './wake.js';
import { LiveChats, metaHasLiveWork } from './liveChats.js';
import { type PendingTurn } from './restartResume.js';
import { BranchGraph } from './chat/branchGraph.js';
import { SideTurns } from './chat/sideTurns.js';
import { Delegates } from './chat/delegates.js';
import { SpecialThread } from './chat/specialThread.js';
import { OwedTurns, type ProviderRecord } from './owedTurn.js';
import {
  ChatNotFoundError,
  NoModelCatalogueError,
  UnknownModelError,
  ProviderSwitchNeedsNewChatError,
  CapabilityUnsupportedError,
  EffortNotSupportedError,
} from './chat/errors.js';
import { HostFacts } from './chat/hostFacts.js';
import { StateEventBuilder } from './chat/stateEvent.js';
import { VoiceBridge } from './chat/voiceBridge.js';
import {
  DEFAULT_CHECK_IN_MS,
  DEFAULT_CHECK_IN_PROMPT,
  WatchScheduler,
  readProgress,
  type WatchProgress,
  type WatchRecord,
} from './watch.js';
import {
  isReservedSpecialThread,
  closestPermissionModeForModel,
  SPECIAL_THREAD_IDS,
  agentDisabledToolIds,
} from '@patch/wire';
import { modelHasCapability, patchToolsOmittedFor, type ProviderCapability } from '@patch/wire';
import { ChatPermissionMode } from './permissionMode.js';
import { TurnFailedError } from './sdkBackend.js';
import { AccountRoute } from './chat/accountRoute.js';
import { ParkRegistry } from './chat/park.js';
import type { HostOptions, OAuthCheckResult } from './hostOptions.js';
import { turnRequestOf, type SendInputOptions, type SpawnChatOptions } from './sendOptions.js';
import { Admission } from './chat/admission.js';
import { Preflight } from './chat/preflight.js';
import { EnvelopeHandler } from './chat/envelopes.js';
import { Startup } from './chat/startup.js';
import { ToolRuns } from './chat/toolRuns.js';
import { FailureHandler } from './chat/failure.js';
import { TurnRun } from './chat/turnRun.js';
import { AmbientEvents } from './chat/ambientEvents.js';
import { runLoop } from './chat/runLoop.js';
import { buildSdkOptions } from './chat/sdkOptions.js';
import { TurnRefusals } from './chat/refusals.js';
import { buildPrompt, type PromptHost } from './chat/prompt.js';
import {
  isPersonsMessage,
  TurnOrigins,
  type ForkRun,
  type TurnRequest,
} from './chat/turnRequest.js';
import { BrowserService } from './browserService.js';
import { ChatAttachments, parseAttachmentBlock } from './chatAttachments.js';
import { ChatFiles } from './chatFiles.js';
import { DocEditor } from './docEditor.js';
import {
  sweepAgentWorktrees,
  cutoffMs,
  WORKTREE_IDLE_DAYS,
  type WorktreeSweepResult,
} from './cleanup.js';
import { parseLeadingGoal } from './goalCommand.js';

/** How often a turn held for a sleeping host asks whether it has woken. */
const WAKE_POLL_MS = 15_000;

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

/**
 * Sentinel seq for control-path `chat.error` events emitted when no chat
 * context exists (F4). Negative so a surface's replay logic — which only ever
 * sees `seq >= 0` for real persisted stream events — won't mistake it for a
 * gap-fill or reuse it. See `allocErrorSeq`.
 *
 * Single source of truth lives in `@patch/wire` (the wire `ChatErrorEvent.seq`
 * schema admits this exact sentinel); re-exported here for daemon-local use.
 */

export { OUT_OF_BAND_SEQ } from '@patch/wire';
import { OUT_OF_BAND_SEQ } from '@patch/wire';
import { ChatLog, HistoryWriteError } from './chatLog.js';
import { readTrack, readTrackRecords } from './readTrack.js';
import { recordEntries, turnBoundaryOf } from './recordEntries.js';
import { ChatMoveError, setAsideMovedChat, type ChatMovePaths } from './chatMove.js';
import { cutAt } from './textClean.js';
import {
  TurnControl,
  loggedStoppedBy,
  outcomeOfEnd,
  type TurnEnd,
  statedEndOf,
  type StopActor,
} from './turnControl.js';
import { RepeatFailureGuard, type RepeatTrip } from './repeatFailureGuard.js';

/**
 * Hard cap on events returned by a single `patch_history` page. A caller
 * requesting more is CLAMPED to this (never rejected) — mirrors the job-runs
 * 200 cap. Enforced here as the single source of truth.
 */
export const HISTORY_PAGE_HARD_CAP = 200;

/**
 * One persisted track of a chat's branch graph (spec/04 § Branching). Same
 * shape as the wire `ChatBranch` plus the daemon-internal `sessionId` — the
 * Claude session backing that track, which never leaves the host.
 */

export class Daemon implements ChatContext {
  readonly chatState: ChatStateMap;
  readonly opts: ChatOpts;
  readonly metaStore: MetaStore;
  readonly logger: Logger;

  /**
   * The running turn's end and what it is parked on (spec/02 § Turn control):
   * the abort, the stated cause, and every approval, question and hand-off.
   */
  readonly turnControl = new TurnControl<TurnRun>(undefined, (chatId) => {
    this.emitState(chatId);
    this.branches.emit(chatId);
  });
  readonly sideTurns: SideTurns;
  /**
   * Chats with an active serial pump — a turn is running OR its queue is
   * draining. This is the SINGLE guard that gates "enqueue behind the running
   * turn" vs "run now": set synchronously before the pump's first `await`, so
   * concurrent `sendInput` calls can't both start a turn (no race).
   */
  readonly pumping = new Set<string>();
  readonly turnOrigins: TurnOrigins;
  /**
   * The turn currently being run by the pump, keyed by chatId: what
   * `persistPendingTurn` writes to meta.json while it runs.
   */
  readonly runningTurn = new Map<string, PendingTurn>();
  /** Seen spawn-request localIds → returned chatId, for spawn idempotency. */
  private readonly seenSpawnLocalIds = new Map<string, string>();
  /** Per-chat run promise — used so stopChat can await teardown deterministically in tests. */
  readonly runs = new Map<string, Promise<unknown>>();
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
  /** Turns the log shows open at start, until resume carries one on or closes it as interrupted. */
  /** The one owner of a cut-off or owed turn (`owedTurn.ts`). */
  readonly owed = new OwedTurns({
    logger: {
      info: (...a: Parameters<Logger['info']>) => this.opts.logger.info(...a),
      warn: (...a: Parameters<Logger['warn']>) => this.opts.logger.warn(...a),
      error: (...a: Parameters<Logger['error']>) => this.opts.logger.error(...a),
    },
    send: (req) => this.sendInput({ ...req, own: true }),
    persist: (chatId) => this.persistPendingTurn(chatId),
    emitState: (chatId) => this.emitState(chatId),
    recordInterruption: (chatId) => this.chatEvents.notice(chatId, RESTART_INTERRUPTION_MARKER),
    setInterruptedFact: (chatId, interrupted) =>
      this.opts.metaStore.update(chatId, (meta) => {
        if (interrupted) return { ...meta, interrupted: true };
        const { interrupted: _gone, ...rest } = meta;
        return rest;
      }),
    providerRecord: (chatId, anchorSeq) => this.providerRecord(chatId, anchorSeq),
    currentSessionId: (chatId) => this.chatState.get(chatId)?.sessionId,
    model: (chatId) => this.chatState.get(chatId)?.model,
    cannotContinue: (chatId, message) => this.refusals.fail(chatId, 'sdk_error', message),
    isUnattendedChild: (chatId) => this.delegates.isUnattended(chatId),
  });
  /**
   * Chats being moved to another host (spec/04 § Moving a chat to another
   * host): exported, and not yet retired or released. A new turn is refused
   * while a chat is here, so nothing lands in a copy that is about to stop
   * being the chat.
   */
  private readonly movingOut = new Set<string>();
  /**
   * Chats a title generation has already been kicked off for. Guards the
   * once-per-chat guarantee (spec/04 § Name): after the first successful turn
   * fires the summariser, later turns never regenerate — even if that first
   * attempt returned null / is still in flight.
   */
  private readonly titleGenerated = new Set<string>();
  readonly sessionProbe: SessionProbe;
  /** Where the provider keeps sessions shared across chats; absent means its own default. */
  private readonly sessionStoreRoot: string | undefined;
  /** The chats' own history log and seq authority (spec/04 § History). */
  readonly chatLog: ChatLog;
  readonly chatEvents: ChatEvents;
  /** Events as the modules the turn does not drive see them. */
  readonly events: ChatEventsPort;
  readonly voice: VoiceBridge;
  readonly stateEvent: StateEventBuilder;
  readonly hostFacts: HostFacts;
  readonly permissions: ChatPermissions;
  readonly permissionMode: ChatPermissionMode;
  readonly toolRuns: ToolRuns;
  /** OAuth gate run before every query. See HostOptions.resolveOAuth. */
  readonly resolveOAuth: NonNullable<HostOptions['resolveOAuth']>;
  /**
   * Per-chat record of the resume argument handed to the SDK on the MOST
   * RECENT query (spec/02 ## Host restart behaviour, spec/04 ## Resume).
   * `resumeSessionId` is the value of `options.resume` passed to `query()` —
   * `undefined` for a chat's genuine first turn, the persisted
   * `meta.sessionId` for every resumed turn. Surfaced via
   * `lastQuery` on the host control UDS so the resume guarantee
   * is OBSERVABLE on the running app (D3-6), not only via the mock SDK's
   * in-process `lastOptions()` hook. Diagnostics only — never gates behaviour.
   */
  readonly lastQuery = new Map<string, { resumeSessionId: string | undefined; at: number }>();

  constructor(options: HostOptions) {
    this.opts = {
      ...options,
      now: options.now ?? (() => Date.now()),
      generateChatId: options.generateChatId ?? (() => ulid()),
      discoverMcpServers: options.discoverMcpServers ?? (() => []),
      secrets: options.secrets ?? (() => undefined),
      sharedMcp:
        options.sharedMcp ?? (options.sdkBackendKind === 'real' ? new SharedMcpPool() : undefined),
    };
    this.metaStore = options.metaStore;
    this.logger = options.logger;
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
    this.turnOrigins = new TurnOrigins(this.chatState);
    // spec/02 § Chat loading: a chat nobody has asked for is not in memory;
    // the first thing that names it opens it.
    this.chatState.setLoader(
      (chatId) => this.startup.openChat(chatId),
      () => this.opts.metaStore.ids(),
    );
    this.liveChats = new LiveChats(join(this.patchHome(), 'live-chats.json'), options.logger);
    // A chat gaining work joins the live list the moment its meta says so.
    options.metaStore.observeWrites?.((m) => {
      if (metaHasLiveWork(m)) this.liveChats.add(m.chatId);
    });
    this.chatLog =
      options.chatLog ??
      new ChatLog({
        chatDir: (chatId) => dirname(options.metaStore.pathFor(chatId)),
        // pathFor → <home>/chats/<id>/meta.json, so <home>/blobs sits beside chats/.
        blobsDir: join(this.patchHome(), 'blobs'),
        logger: options.logger,
        now: this.opts.now,
      });
    this.chatEvents = new ChatEvents(this);
    this.events = new AmbientEvents(
      this.chatEvents,
      (chatId) => this.turnControl.runOf(chatId)?.ctx,
    );
    this.toolRuns = new ToolRuns(this);
    this.refusals = new TurnRefusals(this);
    this.parks = new ParkRegistry(this);
    this.failures = new FailureHandler(this);
    this.delegates = new Delegates(this);
    this.specialThread = new SpecialThread(this, options.managerContextWindow);
    this.branches = new BranchGraph(this);
    this.voice = new VoiceBridge(this);
    this.permissions = new ChatPermissions(this);
    this.permissionMode = new ChatPermissionMode(this);
    // spec/01 § Chat record — a turn's start and end reach the server's record
    // the moment the log writes them, including the end a restart writes for a
    // turn its process left open.
    this.chatLog.onRecord((chatId, record) => {
      this.sendTurnBoundary(chatId, record);
      if (record.rec.k === 'turn.start') this.owed.turnStarted(chatId);
      if (record.rec.k === 'turn.start' || record.rec.k === 'turn.end') this.hostFacts.emit(chatId);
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
      allChatIds: () => this.startup.liveChatIds(),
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
      allChatIds: () => this.startup.liveChatIds(),
      onPersisted: (chatId) => this.liveChats.add(chatId),
      now: () => this.opts.now(),
      logger: this.opts.logger,
      checkIn: () => this.watchCheckIn,
    });
    this.stateEvent = new StateEventBuilder(this);
    this.hostFacts = new HostFacts(this);
    this.browser = new BrowserService(this, {
      ...(options.browser ? { manager: options.browser } : {}),
      root: join(this.patchHome(), 'browser'),
      ...(options.webBotAuth ? { webBotAuth: options.webBotAuth } : {}),
      ...(options.appBrowser ? { appBrowser: options.appBrowser } : {}),
      ...(options.computerUse ? { computerUse: options.computerUse } : {}),
    });
    this.sideTurns = new SideTurns(this);
    this.attachments = new ChatAttachments(this);
    this.files = new ChatFiles(this);
    this.docs = new DocEditor(this);
    this.goalJudge = new GoalJudgeInput(this);
    this.snooze = new ChatSnooze(this);
    // What stops with an archived or deleted chat, once its turn has: the stop is what settles a
    // turn that might otherwise arm a timer, so the order here is the order that matters.
    this.lifecycle = new ChatLifecycle(this);
    this.goals = new GoalRunner(this);
    this.todos = new ChatTodos(this);
    this.agentHooks = new AgentResponseHooks(this);
    // Seed the mutable harness config from the initial opts (Task 3).
    if (options.harnessConfig) {
      this.harnessConfig = { ...options.harnessConfig };
    }
    this.startup = new Startup(this);
    this.admission = new Admission(this);
    this.preflight = new Preflight(this);
    this.envelopes = new EnvelopeHandler(this);
  }

  /** The run is over: it is no longer in flight, and no longer owed. */
  forgetRun(run: TurnRun): void {
    if (run.policy.settlesChat) this.runs.delete(run.chatId);
    if (run.policy.durable) this.runningTurn.delete(run.chatId);
  }

  /** The patch tools server for one chat's (or side branch's) turn. */
  mcpServerFor(chatId: string, model: string | undefined, branchId?: string) {
    const server = this.opts.mcpServer;
    if (!server) return undefined;
    return {
      ...server,
      env: {
        ...server.env,
        PATCH_CHAT_ID: chatId,
        ...(branchId !== undefined ? { PATCH_BRANCH_ID: branchId } : {}),
      },
      args: mcpArgsOmitting(server.args, model),
    };
  }

  readonly parks: ParkRegistry;
  readonly failures: FailureHandler;
  readonly accounts = new AccountRoute();
  readonly delegates: Delegates;
  readonly branches: BranchGraph;
  readonly specialThread: SpecialThread;
  readonly wake: WakeScheduler;
  readonly watch: WatchScheduler;
  readonly pending = new PendingWork(this);

  readonly snooze: ChatSnooze;
  readonly lifecycle: ChatLifecycle;
  readonly goals: GoalRunner;
  readonly todos: ChatTodos;
  readonly agentHooks: AgentResponseHooks;
  readonly goalJudge: GoalJudgeInput;
  readonly browser: BrowserService;
  readonly attachments: ChatAttachments;
  readonly files: ChatFiles;
  readonly docs: DocEditor;

  /** Spots an agent re-running the same failing tool call (repeatFailureGuard.ts). */
  readonly repeatFailures = new RepeatFailureGuard();

  /** Settings → Chats: which automatic AI jobs run at all (spec/02 § Automatic AI jobs). */
  autoJobs: AutoJobSettings = { ...DEFAULT_AUTO_JOBS };

  /** Settings → Chats: which automatic AI jobs run; takes effect on the next one. */
  setAutoJobs(jobs: AutoJobSettings): void {
    this.autoJobs = jobs;
  }

  /** Per-host harness config (Task 3). Updated via `setHarnessConfig`. */
  harnessConfig: NonNullable<HostOptions['harnessConfig']> = {};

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

  /** What the next turn starts with besides the chat's own settings: the host's extra MCP servers, shared or remote. */
  extraMcpServers(folder: string): Promise<ExtraMcpServer[]> {
    return this.shareMcp(
      [...this.opts.discoverMcpServers(folder), ...(this.harnessConfig.mcpServers ?? [])],
      folder,
    );
  }

  disabledTools(chatId: string, chatOff: string[] | undefined): string[] | undefined {
    return this.delegates.disabledTools(chatId, this.effectiveDisabledTools(chatOff));
  }

  /** Update the per-host harness config — applies to the next turn. */
  setHarnessConfig(config: NonNullable<HostOptions['harnessConfig']>): void {
    this.harnessConfig = config;
  }

  /** Chats whose turn is held until the host is fully awake, and since when. */
  readonly waitingForWakeSince = new Map<string, number>();
  /** Set once the host starts going down; see `beginShutdown`. */
  private stopping = false;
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
    this.snooze.dispose();
    this.startup.stop();
    this.delegates.dispose();
    this.parks.dispose();
    // NOT persisted away on shutdown: a parked turn is still owed, and
    // meta.json is exactly how the next host finds out about it.
    this.owed.forgetParks();
    // Disarm in-memory wake timers (the persisted wake.json files remain, so a
    // restart re-adds them — spec/02 § Self-wake durability).
    this.wake.dispose();
    // Disarm goal-evaluation watch-deferral polls (spec/04 § Goals). The goal
    // itself is persisted, so a restart just stops polling until this chat's
    // next real turn re-evaluates it.
    this.goals.dispose();
    // Stop the resident watch poll. Persisted watch records (and any process
    // they still name) are untouched — a fresh host re-attaches on hydrate.
    this.watch.dispose();
    // Fire-and-forget: shutdown() is sync, and a slow Playwright teardown must never block it.
    void this.browser.dispose().catch((err: unknown) => {
      this.opts.logger.error({ err }, 'shutdown: browser dispose failed');
    });
    try {
      this.startup.trimLiveChats();
    } catch (err) {
      this.opts.logger.error({ err }, 'shutdown: live-chats list trim failed');
    }
    // Make the history log durable and release its descriptors.
    try {
      this.chatEvents.flush();
    } catch (err) {
      this.opts.logger.error({ err }, 'shutdown: history log flush failed');
    }
  }

  readonly startup: Startup;
  readonly admission: Admission;
  private readonly preflight: Preflight;
  readonly envelopes: EnvelopeHandler;
  readonly liveChats: LiveChats;

  /**
   * What the provider's own record says about the turn drawn at `anchorSeq`:
   * whether it produced anything for it, and in which session. A record entry
   * carrying a `nativeRef` is the provider's acknowledgement; an entry from
   * before provider ids were kept counts when it is the provider's output.
   * A user message says nothing, as Patch wrote it before sending.
   */
  private providerRecord(chatId: string, anchorSeq: number): ProviderRecord {
    const meta = this.opts.metaStore.read(chatId);
    if (!meta) return { received: false };
    const records = readTrackRecords(
      this.chatLog,
      chatId,
      meta,
      meta.activeBranchId ?? this.chatEvents.branchIdFor(chatId),
      anchorSeq - 1,
    );
    let received = false;
    let sessionId: string | undefined;
    for (const record of records) {
      if (record.seq < anchorSeq) continue;
      const ev = record.rec.k === 'event' ? record.rec.event : undefined;
      if (ev?.type === 'chat.message' && ev.role === 'user') continue;
      if (record.nativeRef) {
        received = true;
        sessionId = record.nativeRef.sessionId;
      } else if (
        record.seq > anchorSeq &&
        ev &&
        ((ev.type === 'chat.message' && ev.role === 'assistant') ||
          ev.type === 'chat.tool_call' ||
          ev.type === 'chat.tool_result')
      ) {
        received = true;
        sessionId ??= this.chatState.get(chatId)?.sessionId;
      }
    }
    return received ? { received: true, sessionId } : { received: false };
  }

  /**
   * Continue (`chat.continue_request`, spec/12 § Continue): the one way a
   * cut-off turn carries on. An interrupted chat, or one whose last turn failed
   * (the error row's Continue), gets one visible message; any other chat is left alone.
   */
  async continueChat(chatId: string): Promise<boolean> {
    if (!this.owed.isInterrupted(chatId) && this.chatState.get(chatId)?.activity !== 'errored') {
      this.opts.logger.info(
        { chatId },
        'continue: the chat is neither interrupted nor failed; ignored',
      );
      return false;
    }
    return this.owed.continue(chatId);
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
    if (this.parks.waitingOnCredit(chatId)) return true;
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

  /**
   * Deliver a fired wake into its chat as a new user turn. Lazy-hydrates a chat
   * that's on disk but not in memory; drops silently if the chat was deleted.
   * The `[wake]` prefix rides in the message (data, not directive) so the agent
   * knows the turn came from its own timer, not the user.
   */
  private async deliverWake(chatId: string, message: string): Promise<void> {
    if (!this.startup.ensureLoaded(chatId)) {
      this.opts.logger.warn({ chatId }, 'wake: chat gone, dropping');
      return;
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

  /** Kill a running task's whole process group (patch_watch_stop). */
  stopWatch(chatId: string, taskId: string): boolean {
    const stopped = this.watch.stop(chatId, taskId);
    // Mirrors startWatch: the count must drop the moment a kill actually
    // lands, not wait for the chat's next turn to settle.
    if (stopped) this.emitState(chatId);
    return stopped;
  }

  /**
   * Deliver a watch's completion into its chat as a new user turn. Mirrors
   * `deliverWake` exactly — lazy-hydrates a chat that's on disk but not in
   * memory; drops silently if the chat was deleted.
   */
  private async deliverWatch(chatId: string, message: string): Promise<void> {
    if (!this.startup.ensureLoaded(chatId)) {
      this.opts.logger.warn({ chatId }, 'watch: chat gone, dropping completion');
      return;
    }
    // A chat the user hid to wait for this event comes back when it happens,
    // whether or not the agent remembers to say so (spec/04 § Hidden).
    if (
      this.chatState.get(chatId)?.hidden &&
      this.opts.metaStore.read(chatId)?.hiddenByUser === true
    ) {
      await this.lifecycle.setHidden(chatId, false);
    }
    await this.sendInput({ chatId, message, localId: randomUUID(), origin: 'machine' });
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
    const permissionMode = req.permissionMode ?? this.permissionMode.defaultFor(model);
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
    this.chatState.set(chatStateFromMeta(meta, now));

    if (req.localId !== undefined) {
      this.seenSpawnLocalIds.set(req.localId, chatId);
    }

    this.emitSpawned(chatId, req.spawnedByChatId);
    // Emit initial chat.state so surfaces have full sidebar info immediately.
    this.emitState(chatId);

    if (req.prompt !== undefined && req.prompt.length > 0) {
      // Kick off the first SDK run in the background; surface errors via
      // chat.error rather than rejecting spawnChat (the chat exists either way).
      // Routed through the pump so input arriving DURING the spawn turn queues
      // behind it instead of hitting the "already running" guard (spec/04).
      void this.runTurnsFrom({ chatId, message: req.prompt }).catch((err: unknown) =>
        this.chatEvents.backgroundFailure(chatId, 'spawn-prompt run failed', err),
      );
    }

    return chatId;
  }

  /** `chat.spawned` for a chat this host just made (or just made independent of its parent). */
  emitSpawned(chatId: string, parentChatId?: string): void {
    const state = this.chatState.get(chatId)!;
    const parentName =
      parentChatId === undefined ? undefined : this.chatState.get(parentChatId)?.name;
    this.chatEvents.emit({
      type: 'chat.spawned',
      chatId,
      hostId: this.opts.hostId,
      folder: state.folder,
      ...(parentChatId !== undefined ? { parentChatId } : {}),
      ...(parentName ? { parentChatName: parentName } : {}),
      ...(state.model !== undefined ? { model: state.model } : {}),
    });
  }

  /**
   * Resume a chat — ensures it's in chat_state (hydrating from disk if not in
   * memory), emits a fresh chat.state. Does NOT spawn an SDK session: that
   * happens lazily on the next user input via the stored sessionId
   * (per spec/04 ## Resume).
   */
  async resumeChat(chatId: string): Promise<ChatState> {
    const state = this.startup.ensureLoaded(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    // Opening/resuming an archived chat must NOT un-archive it (patch/todo.md:
    // "Archive should remove it from the home screen"). Merely viewing a chat
    // is not a signal to bring it back onto the home screen — it stays archived
    // (still openable + sendable) until the user explicitly unarchives it.
    this.emitState(chatId);
    return state;
  }

  /**
   * `change` edits the state and returns the meta fields to persist, or null when
   * nothing changed; surfaces get the stored state either way. `touch: false`: not
   * activity, so `updatedAt` stays. `emit: false`: the caller emits once it is done.
   */
  changeChat(
    chatId: string,
    change: (state: ChatState, now: number) => Partial<ChatMeta> | null,
    o: { touch?: boolean; emit?: boolean } = {},
  ): boolean {
    const state = this.chatState.require(chatId);
    const now = this.opts.now();
    const patch = change(state, now);
    if (patch !== null) {
      if (o.touch !== false) state.lastUpdated = now;
      this.opts.metaStore.update(chatId, (m) => ({
        ...m,
        ...patch,
        updatedAt: o.touch === false ? m.updatedAt : now,
      }));
    }
    if (patch === null || o.emit !== false) this.emitState(chatId);
    return patch !== null;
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
    this.chatState.require(chatId);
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
    this.chatState.require(req.chatId);
    // Clamp to the hard cap — a limit:5000 request yields at most 200 events,
    // never an error (spec/06 patch_history; C2-6).
    const limit = Math.min(req.limit ?? 50, HISTORY_PAGE_HARD_CAP);
    const fromSeq = req.fromSeq ?? 0;
    const meta = this.opts.metaStore.read(req.chatId);
    if (!meta) throw new ChatNotFoundError(req.chatId);
    const targetBranchId =
      req.branchId ?? meta.activeBranchId ?? this.chatEvents.branchIdFor(req.chatId);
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

  readonly refusals: TurnRefusals;
  /**
   * What runs after the current turn without the server: the turn this host itself owes
   * (a failover re-run, a retry), and a message for a subagent, which the server never sees.
   */
  private readonly owedNext = new Map<string, TurnRequest[]>();

  private promptHost(req: SendInputOptions): PromptHost {
    return {
      now: () => this.opts.now(),
      rewrite: () => this.opts.preprocessInput?.(req),
      recordGoalReminder: (chatId, at) =>
        this.opts.metaStore.update(chatId, (m) => ({ ...m, goalReminderLastAt: at })),
      consumeSendBacks: (chatId) =>
        this.branches.consumeSendBacks(
          chatId,
          this.opts.metaStore.read(chatId)?.activeBranchId ?? this.chatEvents.branchIdFor(chatId),
        ),
      consumeVoice: (chatId) => this.voice.consume(chatId),
      consumeDocumentDiffs: (chatId) => this.docs.consumeDiffs(chatId),
      consumeDocumentComments: (chatId) => this.docs.consumeComments(chatId),
      directCallNote: (chatId) => this.opts.directCallNote?.(chatId),
      attachmentPath: (chatId, att) => this.attachments.resolvePath(chatId, att),
    };
  }

  async sendInput(req: SendInputOptions): Promise<void> {
    const state = this.chatState.require(req.chatId);
    if (this.movingOut.has(req.chatId)) {
      throw new Error('This chat is moving to another host; send it again once it has arrived.');
    }
    // Archived means stopped: only a person, another agent's `patch_send_to` or a job's own fire
    // bring it back. Patch's internal deliveries (check-in, goal check, wake) are dropped, not run.
    if (
      state.status === 'archived' &&
      req.fromUser !== true &&
      req.fromAgent === undefined &&
      req.jobTrigger !== true
    ) {
      this.opts.logger.info(
        { chatId: req.chatId, origin: req.origin ?? 'user' },
        'dropped an internal delivery to an archived chat',
      );
      return;
    }
    this.delegates.rearm(req.chatId);
    // Carries the drawn turn through the queue by localId, without a field on every hop.
    if (req.deliverDrawn !== undefined && req.localId !== undefined) {
      this.owed.noteDrawn(req.chatId, req.localId, req.deliverDrawn);
    }
    const sentBack = this.admission.sendBack(req);
    if (sentBack !== false) {
      // A turn parked on a question was not working: the message that replaced the
      // question must not wait for the agent to finish its reply to the refusal.
      if (sentBack === 'and-stop') await this.stopChat(req.chatId, 'message');
      return;
    }

    // `/goal` is Patch's, not Claude Code's: a person's turn still leading with it sets the goal
    // and sends only the text after it.
    if (isPersonsMessage(req)) {
      const lead = parseLeadingGoal(req.message);
      if (lead !== null) {
        await this.goals.setGoal(req.chatId, lead.goal);
        if (lead.message === '') return;
        req.message = lead.message;
      }
    }

    // spec/20-hooks.md — an `advise` outcome rides with the chat's NEXT turn, prepended to the
    // message so it is visible in the transcript and to the agent. Consumed once.
    if (state.pendingHookAdvice.length > 0) {
      const notes = state.pendingHookAdvice;
      state.pendingHookAdvice = [];
      req.message = `${buildHookAdviceBlock(notes)}${req.message}`;
    }

    // Any send un-archives (spec/04 § Lifecycle). It comes back where it was: `hidden` survives, so a
    // hidden job's chat returns to Hidden unless the message is a person's or another agent's.
    if (state.status === 'archived') {
      await this.lifecycle.setArchived(req.chatId, false);
    }
    // The agent is told too, once: its own context never contains the log line.
    const archiveStopped = this.opts.metaStore.read(req.chatId)?.archiveStopped;
    if (archiveStopped && archiveStopped.length > 0) {
      this.opts.metaStore.update(req.chatId, (m) => ({ ...m, archiveStopped: undefined }));
      req.message = `[Patch: this chat was archived, which stopped: ${archiveStopped.join(', ')}. No results will arrive from these; restart them if still needed.]\n\n${req.message}`;
    }
    if (req.fromUser === true) this.lifecycle.userSpoke(req.chatId);
    if ((req.fromAgent === true || req.fromUser === true) && state.hidden) {
      await this.lifecycle.setHidden(req.chatId, false);
    }
    // A person writing to a chat that came back is the first interaction with
    // its set; an agent's patch_send_to into a snoozed chat ends the snooze —
    // unless the chat has a goal: it stays away until the goal is done.
    if (req.fromUser === true) this.snooze.clearBack(req.chatId);
    if (req.fromAgent === true && state.snoozedUntil !== null && (state.goal ?? null) === null) {
      await this.snooze.set(req.chatId, null, { byAgent: true });
    }

    // spec/04 § Branching — a branch other than the active one has its own pump; the active one
    // (or none) runs through the single pump below.
    if (req.branchId !== undefined) {
      const meta = this.opts.metaStore.read(req.chatId);
      const activeBranchId = meta?.activeBranchId ?? this.chatEvents.branchIdFor(req.chatId);
      if (req.branchId !== activeBranchId) {
        if (!meta?.branches?.some((b) => b.branchId === req.branchId)) {
          throw new Error(`sendInput: chat ${req.chatId} has no branch ${req.branchId}`);
        }
        await this.sideTurns.send({
          chatId: req.chatId,
          branchId: req.branchId,
          message: req.message,
          localId: req.localId,
        });
        return;
      }
    }

    if (!this.admission.admit(req, state)) return;

    const message = buildPrompt(this.promptHost(req), state, req);

    // A message the server's queue pulled at a tool boundary goes into the running
    // turn: recorded now, handed to the agent in front of its next tool result.
    if (req.deliver !== undefined) {
      req.deliver(this.deliverMidTurn(req, message));
      return;
    }
    // The turn this host itself owes (a retry, a failover re-run) is sent while the turn
    // that failed is still ending, and a subagent's messages wait for its turn: they run
    // as soon as that one is over.
    if ((req.own === true || state.subagent) && this.pumping.has(req.chatId)) {
      this.owedNext.set(req.chatId, [
        ...(this.owedNext.get(req.chatId) ?? []),
        turnRequestOf(req, message),
      ]);
      return;
    }
    // Owed from the moment it is taken: the ack above and the inbox position the
    // server is told about must not outrun the record that this turn exists.
    this.owed.holdAccepted(req.chatId, {
      message: req.message,
      localId: req.localId,
      ...(req.fork ? { fork: { throughNativeId: req.fork.throughNativeId } } : {}),
      ...(req.origin && req.origin !== 'user' ? { origin: req.origin } : {}),
      ...(req.retryOfSeq !== undefined ? { retryOfSeq: req.retryOfSeq } : {}),
      ...(req.jobTrigger ? { jobTrigger: true } : {}),
    });
    // Idle: run THIS turn now, then drain anything that queues up while it (and
    // each subsequent queued turn) runs. Awaiting the full drain preserves the
    // "await sendInput ⇒ my turn ran" contract callers/tests rely on.
    await this.runTurnsFrom(turnRequestOf(req, message));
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
  durableTurnFor(
    chatId: string,
    harness: HarnessId,
    localId: string | undefined,
  ): Pick<SdkRunOptions, 'durableTurn'> {
    const config = this.opts.durableTurns;
    if (!config || !HARNESS_TRAITS[harness].detachedTurnRunner) return {};
    if (localId === undefined) throw new Error(`durableTurnFor: chat ${chatId} turn has no id`);
    const surviving = survivingTurn(config, chatId, localId);
    // A reattached turn is replayed whatever the previous host had not marked
    // as handled, which can include a message it had already logged. Nothing
    // arrives twice (spec/05 § Loading): what the log holds is not logged again.
    if (surviving !== undefined) {
      for (const { record, event } of this.chatLog.openTurnEvents(chatId)) {
        if (record.nativeRef)
          this.chatLog.seedDedupe(chatId, nativeDedupeKey(record.nativeRef, event as WireEvent));
      }
    }
    return {
      durableTurn: {
        config,
        chatId,
        localId,
        ...(this.accounts.ranOn.has(chatId) ? { accountId: this.accounts.ranOn.get(chatId) } : {}),
        ...(surviving !== undefined ? { attach: { consumed: surviving.consumed } } : {}),
        log: this.opts.logger,
      },
    };
  }

  /**
   * Own the per-chat serial pump: run `firstMessage`, then drain any turns that
   * queued up while it (and each subsequent turn) ran. The single execution path
   * for both a fresh idle turn (`sendInput`) and a spawn's initial prompt — so
   * input arriving during the spawn turn queues correctly too.
   */
  private async runTurnsFrom(first: TurnRequest): Promise<void> {
    const { chatId } = first;
    this.pumping.add(chatId);
    const releaseSleep = this.opts.sleepGuard?.acquire();
    // The turn's one identity: minted here when the caller (a spawn prompt, a
    // tick) brought none, so the owed-turn record and the turn directory name
    // the same id from the moment the turn is accepted.
    try {
      const committed = await this.runQuery({ ...first, localId: first.localId ?? randomUUID() });
      if (committed) this.opts.onTurnCommitted?.(chatId);
      // A stop that ended the turn has to be on the wire before anything else is
      // said about the chat (see `announceStopped`).
      this.announceStopped(chatId);
      // The turn the host owes (a failover re-run, a retry) runs next; everything
      // else waits in the server's queue.
      for (
        let next = this.owedNext.get(chatId)?.shift();
        next;
        next = this.owedNext.get(chatId)?.shift()
      ) {
        const ran = await this.runQuery(next);
        if (ran) this.opts.onTurnCommitted?.(chatId);
        this.announceStopped(chatId);
      }
    } finally {
      this.owedNext.delete(chatId);
      releaseSleep?.();
      this.pumping.delete(chatId);
      this.owed.pumpEnded(chatId);
      this.hostFacts.emit(chatId, this.admission.sentBack.delete(chatId));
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
        this.turnOrigins.settle(chatId);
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
      this.turnOrigins.endDrain(chatId);
      // The pump is done, so the chat owes nothing. Clears the crash marker even
      // when `runQuery` threw before its own finally could (a preflight failure
      // leaves the queue behind it un-drained).
      this.persistPendingTurn(chatId);
    }
  }

  /**
   * Take one message the server's queue pulled, into the running turn at a tool
   * boundary instead of leaving it for after the whole turn (spec/04 § Message
   * delivery). Recorded in the transcript here and announced as delivered; the
   * text for the agent is returned, to go in front of it.
   */
  private deliverMidTurn(req: SendInputOptions, message: string): string {
    const { chatId, localId } = req;
    const content = persistedUserContent(message);
    const drawn = this.owed.isDrawn(chatId, localId);
    if (drawn) {
      // Already in the chat where it was said; delivered here, recorded once.
      this.owed.takeDrawn(chatId, localId);
      this.opts.onDrawnTurnStarted?.(chatId, localId);
    } else if (content !== null) {
      this.chatEvents.notes(chatId, extractNotes(message));
      // Same as the turn-opening message: lift the `[Attachments]` block into
      // structured refs so the bubble shows the image, not the raw path text.
      const [hydrated] = this.attachments.hydrateReplay(chatId, [
        {
          type: 'chat.message',
          chatId,
          role: 'user',
          content,
          seq: this.chatEvents.nextSeq(chatId),
          createdAt: this.opts.now(),
          localId,
          midTurn: true,
        },
      ]);
      this.chatEvents.emit(hydrated as ChatMessageEvent);
    }
    if (!drawn) {
      this.chatEvents.emit({
        type: 'chat.dequeued',
        chatId,
        localId,
        reason: 'running',
        delivered: true,
      });
    }
    if (req.origin !== 'machine') this.turnOrigins.personSpoke(chatId);
    return req.origin === 'machine'
      ? `An automatic message arrived while you were working:\n\n${message}`
      : `The user sent a message while you were working:\n\n${message}`;
  }

  /**
   * Mirror "what this chat still owes the agent" — the running turn and the
   * one owed — to meta.json, so a host that is killed mid-turn leaves a record of
   * exactly what died. `hydrate` re-sends it (see `resumeInterruptedTurns`).
   *
   * Called whenever the pump's contents change. Cheap enough to do eagerly: the
   * write is the same atomic meta.json rewrite the seq mirror already performs
   * after every emit, and the pump changes far less often than that.
   *
   * A chat whose meta.json is gone (deleted mid-turn) has nothing to record and
   * nothing to resume, so a missing file is not an error here.
   */
  persistPendingTurn(chatId: string): void {
    const running = this.runningTurn.get(chatId);
    const parked = this.owed.parked(chatId);
    const resumeOwed = this.owed.headOwedTurn(chatId);
    // A parked turn IS the running one waiting to go round again, so one write
    // moves the turn from running to owed. A restart finds it here.
    const turn = parked ?? running ?? resumeOwed;
    if (!this.opts.metaStore.read(chatId)) return;
    this.opts.metaStore.update(chatId, (m) => {
      const { pendingTurn: _prev, ...rest } = m;
      return {
        ...rest,
        // A fork's `fromSessionId` stays out of meta: a host rolled back to an
        // older build reads meta strictly and would refuse the key.
        ...(turn
          ? {
              pendingTurn:
                (turn.fork as ForkRun | undefined)?.fromSessionId === undefined
                  ? turn
                  : { ...turn, fork: { throughNativeId: turn.fork!.throughNativeId } },
            }
          : {}),
        updatedAt: this.opts.now(),
      };
    });
  }

  /**
   * Hold a turn until the host is in a full wake. Surfaces see
   * `waitingForWakeSince` for as long as it is held. Returns once the host
   * is awake, or the turn is stopped.
   */
  async holdUntilFullyAwake(chatId: string, watch: SleepWatch, signal: AbortSignal): Promise<void> {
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

  /**
   * Interrupt the running turn so the server's queue starts handing over now
   * (spec/04 ## Message queueing — the "I meant this instead, stop what you're
   * doing" control, and a message stalled behind a tool call that never returns).
   * The queue keeps its order; this only ends the turn in the way.
   */
  async promoteInput(chatId: string): Promise<void> {
    if (this.refuseUnlessCapable(chatId, 'interrupt')) return;
    await this.stopChat(chatId, 'message');
  }

  /**
   * An agent re-ran the same failing tool call until the guard tripped: end the
   * turn and tell the user, rather than let it hammer on (a blocked CLI can
   * raise an OS permission dialog on every attempt).
   */
  stopRepeatingChat(chatId: string, loop: RepeatTrip): void {
    this.opts.logger.error(
      { chatId, ...loop },
      'agent repeated the same failing tool call; stopping',
    );
    this.chatEvents.emit({
      type: 'notify',
      chatId,
      message: `Stopped: the agent ran the same failing ${loop.tool} call ${loop.count} times (${loop.summary})`,
      priority: 'urgent',
    });
    void this.stopChat(chatId, 'other').catch((err: unknown) =>
      this.chatEvents.backgroundFailure(chatId, 'stopping a repeating chat failed', err),
    );
  }

  /**
   * End the chat's running turn, by `by` (every caller names one): `user` (the
   * surface's Stop button) and `other` (a manager, agent, CLI, loop-guard stop or
   * an archive) end it `stopped`, with `stoppedBy` saying which; only the user's
   * holds the goal. `message` (a newer message cutting it off) ends it
   * `interrupted`. The turn control releases whatever the turn was parked on and
   * aborts it (spec/04 § Stopping).
   */
  async stopChat(chatId: string, by: StopActor): Promise<void> {
    // spec/06 § Cross-chat tools — "archiving or stopping the parent stops
    // its subagents". Unconditional, before the early return below: a parent
    // that is itself idle (nothing of its OWN to abort) can still have a
    // subagent running, and that is exactly the case this cascade is for.
    // Started, not awaited, and stopped in parallel: Stop must abort THIS
    // chat's turn at once, not wait for each subagent to wind down first.
    const delegatesStopped = this.delegates.stopAllOf(chatId);
    // Stated BEFORE the abort it makes, so whichever settling frame the aborted
    // run produces already carries it (spec/09 § A turn the user stopped).
    const ended = this.turnControl.end(chatId, statedEndOf(by));
    if (by === 'user') {
      // A bare stop holds the goal whether or not a turn is running: one
      // landing while the judge is thinking must not be followed by a resubmit.
      this.goals.pauseForStop(chatId);
    }
    if (!ended) {
      // Idle already. Say so again: the server may still believe this chat is
      // running and be holding messages for it, and it releases them only on an
      // idle report — silence here left them queued for ever.
      await delegatesStopped;
      if (this.parks.cancelRetryOnStop(chatId)) return;
      if (!this.pumping.has(chatId) && this.chatState.get(chatId)?.activity === 'idle') {
        this.emitState(chatId);
      }
      return;
    }
    this.repeatFailures.clear(chatId);
    const run = this.runs.get(chatId);
    if (run) await run.catch(() => undefined);
    await delegatesStopped;
    // Backstop: if no queue drain got there first, announce it here.
    this.announceStopped(chatId);
  }

  /**
   * Finalise a reply that was still streaming when its turn ended (stopped or
   * failed) as a durable `chat.message` at the seq its deltas reserved, so the
   * partial output stays in the chat and in replay. No-op when nothing streamed.
   */
  finalisePartialReply(run: TurnRun): void {
    const { chatId, pendingDelta: pending } = run;
    if (!pending) return;
    run.pendingDelta = undefined;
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
    run.events.emit(ev);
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
    const end = this.turnControl.takeAnnouncement(chatId);
    if (!end) return;
    // A promote names itself: a surface must not have to guess interrupted from
    // stopped off whether the chat has already flipped back to `running`.
    const stopped: ChatStoppedEvent = {
      type: 'chat.stopped',
      chatId,
      reason: end.cause === 'interrupted' ? 'interrupted' : 'user-stop',
      ...(end.turnId !== undefined ? { turnId: end.turnId } : {}),
      cause: end.cause,
      ...(end.stoppedBy !== undefined ? { stoppedBy: end.stoppedBy } : {}),
    };
    this.chatEvents.emit(stopped);
  }

  /** Command text of each chat's Bash calls that have not returned, by callId. */
  private readonly runningBash = new Map<string, Map<string, string>>();

  trackRunningBash(event: WireEvent): void {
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
    this.chatEvents.emit({
      type: 'chat.error',
      chatId,
      error: { code: refused.code, message: refused.message },
      seq: OUT_OF_BAND_SEQ,
    });
    this.opts.logger.warn({ chatId, capability }, `refused: provider lacks ${capability}`);
    return true;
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
  aggregateActivity(chatId: string): ChatActivity {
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
    if (this.turnControl.sideTurnRunning(chatId) && rank.running > rank[best]) best = 'running';
    // Whatever the turn is parked on (an approval, a question, a hand-off) is the
    // same "waiting on you" to the sidebar and the notifier alike.
    if (this.turnControl.blockers(chatId).length > 0) best = 'awaiting-permission';
    return best;
  }

  // -------------------------------------------------------------------------
  // Retiring the old copy of a chat a move before linked chats took over from
  // the server's copy (spec/04 § Moving to another host). Moves no longer copy
  // chats; a copy already owed its retire is still set aside when the server
  // asks. `chatMove.ts` does the files.

  patchHome(): string {
    return dirname(dirname(dirname(this.opts.metaStore.pathFor('_'))));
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
    this.turnControl.forget(chatId);
    this.chatState.delete(chatId);
    this.branches.forget(chatId);
    this.startup.hydratedFromDisk.delete(chatId);
    this.admission.forget(chatId);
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
    await this.lifecycle.stopAllWork(chatId);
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
      if (this.turnControl.isRunning(state.chatId)) continue;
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
      this.turnControl.forget(state.chatId);
      this.chatState.delete(state.chatId);
      this.startup.hydratedFromDisk.delete(state.chatId);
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
      if (this.turnControl.isRunning(state.chatId)) continue;
      if (this.pending.awaitingOutside(state.chatId)) continue;
      if (state.lastUpdated > cutoff) continue;
      const metaDir = dirname(this.opts.metaStore.pathFor(state.chatId));
      this.chatLog.close(state.chatId);
      rmSync(metaDir, { recursive: true, force: true });
      this.turnControl.forget(state.chatId);
      this.chatState.delete(state.chatId);
      this.startup.hydratedFromDisk.delete(state.chatId);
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
          this.turnControl.isRunning(s.chatId) ||
          this.pending.awaitingOutside(s.chatId) ||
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

  /**
   * Run one turn. Starting a turn takes several steps after the chat has been
   * marked as running (the session is made ready, remote MCP tokens are read
   * from Secrets, the shared MCP pool is listened on) and any of them can
   * throw. A throw there must fail the turn in the chat and give the chat
   * back: left alone it keeps the abort handle registered and the turn open,
   * and every later message is refused as "already running" until the host
   * restarts.
   */
  async runQuery(req: TurnRequest): Promise<boolean> {
    const { chatId } = req;
    const run = new TurnRun(req, this.chatEvents);
    try {
      return await this.runQueryFrom(run);
    } catch (err) {
      // Once the run itself owns the turn it cleans up after itself; so does a
      // throw from before anything was held (another turn's handle is not ours).
      if (!run.starting) throw err;
      run.starting = false;
      const reason = err instanceof Error ? err.message : String(err);
      this.opts.logger.error({ chatId, err }, 'a turn threw while starting');
      const end = this.turnControl.settle(chatId, 'failed', run.track);
      this.forgetRun(run);
      if (run.policy.durable) this.persistPendingTurn(chatId);
      const turnOpen = run.turnId !== undefined;
      const message = `The turn could not be started: ${reason}`;
      this.preflight.fail(run, 'sdk_error', message);
      if (turnOpen) {
        run.error = { code: 'sdk_error', message };
        this.closeTurnInHistory(run, end);
      }
      if (run.policy.settlesChat) this.delegates.onTurnSettled(chatId);
      // Still thrown: the pump ends here and settles whatever was queued behind
      // this turn (`runTurnsFrom`), as it does for any turn that throws.
      throw err;
    }
  }

  private async runQueryFrom(run: TurnRun): Promise<boolean> {
    const { chatId, fork, policy } = run;
    const cleared = await this.preflight.check(run);
    if (cleared === false) return false;
    const { state, oauth, refusedAtLimit, deliverDrawn } = cleared;

    const started = this.preflight.start(run, state, deliverDrawn);
    if (started === false) return false;
    const { turnIds } = started;

    const permissionMode = this.permissionMode.forTurn(chatId, state.model, oauth.accessToken);
    const targetHarness = this.harnessOf(chatId);
    if (policy.settlesChat) {
      if (
        chatId === SPECIAL_THREAD_IDS.manager &&
        !modelHasCapability(state.model, 'systemPrompt')
      ) {
        this.specialThread.noteNotApplied(chatId, state.model);
      }
      // Patch never carries one provider's session into another's (spec/04 § Provider switches).
      const sessionHarness: HarnessId | undefined = harnessOfSessionId(state.sessionId);
      if (sessionHarness !== undefined && sessionHarness !== targetHarness && !fork) {
        this.specialThread.retireSession(chatId, { why: 'it was made by another provider' });
      }
    }
    const resumeId: string | undefined =
      fork?.throughNativeId === null
        ? // Editing the FIRST message: the shared prefix is empty, so there is
          // nothing to resume. Resuming the parent would carry the original
          // message and everything after it into the new track.
          undefined
        : (fork?.fromSessionId ?? this.branches.sessionOf(chatId, run.track));
    const session = await this.readySession(chatId, targetHarness, resumeId);
    // Resume is a capability: refused, never replaced with a fresh session (spec/02 § Provider adapters).
    if (resumeId !== undefined && !modelHasCapability(state.model, 'resume')) {
      throw new CapabilityUnsupportedError(chatId, 'resume');
    }
    const sdkOpts = await buildSdkOptions(this, run, {
      state,
      oauth,
      session,
      resumeId,
      turnIds,
      permissionMode,
      harness: targetHarness,
    });
    // Observable on the live host (`lastQueryDiagnostics`, `patch doctor`): the restart-resume guarantee.
    if (policy.settlesChat) {
      this.lastQuery.set(chatId, { resumeSessionId: state.sessionId, at: this.opts.now() });
    }
    this.opts.logger.info(
      {
        chatId,
        resumeSessionId: state.sessionId ?? null,
        model: state.model ?? null,
        permissionMode,
      },
      state.sessionId ? 'starting SDK query (resume)' : 'starting SDK query (fresh session)',
    );

    // From here the run's own `finally` gives the chat back.
    run.starting = false;
    const loop = runLoop(
      this,
      run,
      () =>
        refusedAtLimit !== undefined
          ? refusedRun(refusedAtLimit)
          : this.opts.sdkBackend.run(sdkOpts),
      state.subagent !== undefined,
    );
    if (policy.settlesChat) this.runs.set(chatId, loop);
    return loop;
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
  maybeGenerateTitle(chatId: string, userPrompt: string): void {
    const gen = this.opts.generateTitle;
    if (!gen) return;
    if (!this.autoJobs.title) return;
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
  stampTurnSummary(run: TurnRun): void {
    const state = this.chatState.get(run.chatId);
    if (!state) return;
    const reply = lastAssistantMessage(state);
    state.turnSummary =
      reply && reply.seq > run.assistantSeqBefore ? toTurnSummary(reply.content) : null;
  }

  harnessOf(chatId: string): HarnessId {
    return harnessOfModel(this.chatState.get(chatId)?.model);
  }

  /** `~/.patch/chats/<chatId>` — the chat's own dir. */
  chatDirFor(chatId: string): string {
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
  closeTurnInHistory(run: TurnRun, end: TurnEnd): void {
    const { chatId } = run;
    if (run.policy.settlesChat) this.toolRuns.close(chatId);
    run.events.closeTurn(outcomeOfEnd(end.cause), run.error, loggedStoppedBy(end));
    // The chat's state once more, after the end: the last frame of a turn is read
    // against the status the end gave it, never against a turn still held open.
    if (run.policy.broadcast) this.emitState(chatId);
    this.opts.onTurnEnd?.(chatId, this.accounts.ranOn.get(chatId));
    try {
      this.chatEvents.mirrorSeq(chatId);
    } catch (err) {
      this.opts.logger.error({ chatId, err }, 'could not mirror seq to meta after a turn');
    }
  }

  /** A turn whose history append failed before its query started: undo what runQuery set up. */
  abandonTurnOnHistoryFailure(run: TurnRun, err: HistoryWriteError): void {
    const { chatId } = run;
    const end = this.turnControl.settle(chatId, 'failed', run.track);
    if (run.policy.durable) {
      this.runningTurn.delete(chatId);
      this.persistPendingTurn(chatId);
    }
    if (run.policy.settlesChat) this.reportHistoryFailure(chatId, err, undefined);
    run.error = { code: 'history_write_failed', message: err.message };
    this.closeTurnInHistory(run, end);
  }

  /**
   * Fail the chat loudly because its history could not be written (spec/04 §
   * History). The turn does not carry on and is not retried: every retry
   * would show things the chat then fails to remember.
   */
  reportHistoryFailure(chatId: string, err: HistoryWriteError, causeSeq: number | undefined): void {
    const message = `This chat's history could not be saved, so the turn was stopped. ${err.message}`;
    const at = this.opts.now();
    this.chatEvents.emit(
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

  /**
   * Send a turn record the log just wrote to the server's record (spec/01 §
   * Chat record) through the outbox. A subagent's turns are not on the wire,
   * like the rest of it.
   */
  private sendTurnBoundary(chatId: string, record: LogRecord): void {
    const boundary = turnBoundaryOf(chatId, record);
    if (!boundary) return;
    if (this.delegates.isDelegate(chatId)) return;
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
    if (this.delegates.isDelegate(chatId)) return;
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
    this.chatState.require(chatId);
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
    return this.accounts.ranOn.get(chatId);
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

  /** This host's id, for callers that emit frames on the host's behalf. */
  get hostId(): string {
    return this.opts.hostId;
  }

  /**
   * Say in the chat that this turn runs on a different account because the
   * last one ran out (spec/10 § Backend credentials). Emitted as a system line,
   * so it is logged and replayed like every other message.
   */
  sayAccountSwitch(chatId: string, model: string | undefined, fromId: string, toId: string): void {
    const reason = this.opts.accountSpent?.(model, fromId);
    if (!reason?.spent) return;
    // Both accounts spent (a shared pool, or a rotation walking a spent host):
    // nothing has credit to move to, so "switched" would be a false claim that
    // flips back and forth every turn. The turn fails with its own limit message.
    if (this.opts.accountSpent?.(model, toId)?.spent) return;
    const from = this.opts.accountLabel?.(model, fromId) ?? fromId;
    const to = this.opts.accountLabel?.(model, toId) ?? toId;
    this.chatEvents.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `Switched from ${from} to ${to} — ${from} is out of credit`,
      seq: this.chatEvents.nextSeq(chatId),
      accountSwitch: { from, to, ...(reason.until !== undefined ? { until: reason.until } : {}) },
    });
    this.emitState(chatId);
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
    const s = this.chatState.require(chatId);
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
      this.chatState.require(chatId);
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
    const current = this.permissionMode.of(chatId);
    const closest = closestPermissionModeForModel(current, model);
    if (closest !== current) this.permissionMode.automatic(chatId, closest);
    this.emitState(chatId);
    // After the state is out, so the re-sent turn starts on the new model.
    if (opts?.retry) this.parks.resumeNow(chatId);
  }

  /**
   * Put the Manager on the account's `specialThreadModel`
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
    let previous: string | undefined;
    this.changeChat(
      chatId,
      (s) => {
        previous = s.preferredAccountId;
        if (accountId === null) delete s.preferredAccountId;
        else s.preferredAccountId = accountId;
        return { preferredAccountId: accountId ?? undefined };
      },
      { touch: false },
    );
    // Subagents inherit the parent's lock, so they follow it when it moves.
    // Only those still on the old lock: one given its own account stays there.
    if (previous !== undefined && previous !== accountId) {
      for (const child of this.chatState.list()) {
        if (child.subagent?.parentChatId === chatId && child.preferredAccountId === previous) {
          this.setChatPreferredAccount(child.chatId, accountId);
        }
      }
    }
    // A chat waiting out its old account's limit has a new account to try.
    if (this.parks.waitingOnCredit(chatId)) {
      this.parks.resumeNow(chatId);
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
    this.changeChat(
      chatId,
      (s) => {
        if (!modelSupportsEffort(s.model)) throw new EffortNotSupportedError(chatId, s.model);
        s.effort = effort ?? undefined;
        return { effort: effort ?? undefined };
      },
      { touch: false },
    );
  }

  /**
   * How many of this host's chats are running on something other than the mode
   * a chat created right now would be stamped with (`host.host`). Every chat
   * carries a mode, so counting chats that HAVE one would only ever report the
   * chat count.
   */
  permissionOverrideCount(): number {
    const dflt = this.permissionMode.default();
    let n = 0;
    for (const c of this.chatState.list()) {
      if (c.permissionMode !== undefined && c.permissionMode !== dflt) n++;
    }
    return n;
  }

  now(): number {
    return this.opts.now();
  }

  emitState(chatId: string): void {
    if (!this.stopping) {
      this.snooze.observe(chatId);
    }
    this.stateEvent.observe(chatId);
    const ev = this.stateEvent.build(chatId);
    /* v8 ignore next -- defensive only: every caller fetches/mutates the same chat's state synchronously (no `await`) immediately before calling emitState, so chatState can never go missing out from under it via the public API. */
    if (!ev) return;
    // The facts first: whoever reads the chat's status on its state frame finds it current.
    this.hostFacts.emit(chatId);
    this.chatEvents.emit(ev);
  }

  /**
   * What a turn appends to the system prompt: the patch-tools guidance, then
   * on the Manager's turns only the Manager prompt, and for a subagent its reply note.
   */
  appendedPromptFor(chatId: string): { toolsPrompt?: string } {
    const parts = [
      this.harnessConfig.toolsPrompt,
      this.specialThread.promptFor(chatId),
      this.delegates.replyInstruction(chatId),
    ].filter((p): p is string => p !== undefined && p.trim() !== '');
    return parts.length > 0 ? { toolsPrompt: parts.join('\n\n') } : {};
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

/** The MCP server's arguments plus the tools this chat's provider keeps natively. */
function mcpArgsOmitting(args: string[], model: string | undefined): string[] {
  const omitted = patchToolsOmittedFor(model);
  return omitted.length > 0 ? [...args, `--omit-tools=${omitted.join(',')}`] : args;
}
