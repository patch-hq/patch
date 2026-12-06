import { harnessOfSessionId, HARNESS_TRAITS, harnessTraitsForModel } from './harnesses.js';
import { survivingTurn } from './durableTurn.js';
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

import { dirname, join } from 'node:path';
import { ulid } from 'ulid';
import type { Logger } from 'pino';
import { DEFAULT_AUTO_JOBS } from '@patch/wire';
import type {
  WireEvent,
  ChatMessageEvent,
  AutoJobSettings,
  HarnessId,
  LogRecord,
  McpServerConfig,
} from '@patch/wire';

import { chatDirOf, patchHomeOf, type MetaStore, type UnreadableChat } from './meta.js';
import { type ExtraMcpServer, type SdkEnvelope, type SdkRunOptions } from './sdkBackend.js';
import { type SessionProbe } from './history.js';
import {
  ChatStateMap,
  chatStateFromMeta,
  lastAssistantMessage,
  type ChatState,
} from './chatState.js';
import { ChatEvents, nativeDedupeKey, type ChatEventsPort } from './chat/events.js';
import type { ChatContext, ChatOpts } from './chat/context.js';
import { ChatPermissions } from './chat/permissions.js';
import { ChatLifecycle } from './chat/lifecycle.js';
import { ChatSnooze } from './chat/snooze.js';
import { GoalJudgeInput } from './chat/goalJudgeInput.js';
import { GoalRunner } from './chat/goalRunner.js';
import { ChatTodos } from './chat/todos.js';
import { AgentResponseHooks } from './chat/agentResponseHooks.js';
import { PendingWork } from './chat/pendingWork.js';
import { WakeScheduler } from './wake.js';
import { LiveChats, metaHasLiveWork } from './liveChats.js';
import { BranchGraph } from './chat/branchGraph.js';
import { SideTurns } from './chat/sideTurns.js';
import { Delegates } from './chat/delegates.js';
import { SpecialThread } from './chat/specialThread.js';
import { OwedTurns, type ProviderRecord } from './owedTurn.js';
import { ChatNotFoundError, CapabilityUnsupportedError } from './chat/errors.js';
import { HostFacts } from './chat/hostFacts.js';
import { StateEventBuilder } from './chat/stateEvent.js';
import { VoiceBridge } from './chat/voiceBridge.js';
import { WatchScheduler } from './watch.js';
import { SPECIAL_THREAD_IDS, agentDisabledToolIds } from '@patch/wire';
import { modelHasCapability, patchToolsOmittedFor } from '@patch/wire';
import { ChatPermissionMode } from './permissionMode.js';
import { TurnFailedError } from './sdkBackend.js';
import { AccountRoute } from './chat/accountRoute.js';
import { ParkRegistry } from './chat/park.js';
import type { HostOptions, OAuthCheckResult } from './hostOptions.js';
import { Admission } from './chat/admission.js';
import { TurnPump } from './chat/turnPump.js';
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
import { TurnOrigins, type TurnRequest } from './chat/turnRequest.js';
import { BrowserService } from './browserService.js';
import { ChatAttachments } from './chatAttachments.js';
import { ChatFiles } from './chatFiles.js';
import { DocEditor } from './docEditor.js';
import { RESTART_INTERRUPTION_MARKER } from './recordEntries.js';
import { ChatCleanup } from './chat/cleanup.js';
import { ChatSettings } from './chat/settings.js';
import { ChatSpawner } from './chat/spawner.js';
import { ChatTitles } from './chat/titles.js';
import { ChatWakes } from './chat/wakes.js';
import { ChatWatches } from './chat/watches.js';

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
import { cutAt } from './textClean.js';
import {
  TurnControl,
  loggedStoppedBy,
  outcomeOfEnd,
  type TurnEnd,
  statedEndOf,
  type StopActor,
} from './turnControl.js';
import { RepeatFailureGuard } from './repeatFailureGuard.js';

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
  readonly turnOrigins: TurnOrigins;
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
  readonly owed: OwedTurns = new OwedTurns({
    logger: {
      info: (...a: Parameters<Logger['info']>) => this.opts.logger.info(...a),
      warn: (...a: Parameters<Logger['warn']>) => this.opts.logger.warn(...a),
      error: (...a: Parameters<Logger['error']>) => this.opts.logger.error(...a),
    },
    send: (req) => this.pump.sendInput({ ...req, own: true }),
    persist: (chatId) => this.pump.persistPendingTurn(chatId),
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
    this.liveChats = new LiveChats(
      join(patchHomeOf(this.metaStore), 'live-chats.json'),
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
        blobsDir: join(patchHomeOf(this.metaStore), 'blobs'),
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
      deliver: (chatId, message) => this.wakes.deliver(chatId, message),
      dirForChat: (chatId) => chatDirOf(this.metaStore, chatId),
      allChatIds: () => this.startup.liveChatIds(),
      onPersisted: (chatId) => this.liveChats.add(chatId),
      // spec/02 § Self-wake — "count the interval from the end of the turn":
      // a loop tick due while the chat's pump is occupied is absorbed rather
      // than queued (see wake.ts `fire`/`onTurnEnd`).
      isBusy: (chatId) => this.pump.pumping.has(chatId),
      isLimited: (chatId) => this.wakes.isWaitingOnCredit(chatId),
      now: () => this.opts.now(),
      logger: this.opts.logger,
    });
    // patch_watch (background-task reliability overhaul, part 1): the host
    // itself owns the spawn, so it holds a real pid/pgid a native
    // Bash/Agent-run_in_background call never gives it (backgroundTaskStats.ts).
    this.watch = new WatchScheduler({
      deliver: (chatId, message) => this.watches.deliver(chatId, message),
      dirForChat: (chatId) => chatDirOf(this.metaStore, chatId),
      allChatIds: () => this.startup.liveChatIds(),
      onPersisted: (chatId) => this.liveChats.add(chatId),
      now: () => this.opts.now(),
      logger: this.opts.logger,
      checkIn: () => this.watches.checkIn,
    });
    this.stateEvent = new StateEventBuilder(this);
    this.hostFacts = new HostFacts(this);
    this.browser = new BrowserService(this, {
      ...(options.browser ? { manager: options.browser } : {}),
      root: join(patchHomeOf(this.metaStore), 'browser'),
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
    if (run.policy.durable) this.pump.runningTurn.delete(run.chatId);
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
  // Public action interface (server WS / CLI / cross-chat tools)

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
  readonly pump: TurnPump = new TurnPump(this);
  readonly cleanup = new ChatCleanup(this);
  readonly spawner = new ChatSpawner(this);
  readonly settings = new ChatSettings(this);
  readonly titles = new ChatTitles(this);
  readonly wakes = new ChatWakes(this);
  readonly watches = new ChatWatches(this);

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
   * Interrupt the running turn so the server's queue starts handing over now
   * (spec/04 ## Message queueing — the "I meant this instead, stop what you're
   * doing" control, and a message stalled behind a tool call that never returns).
   * The queue keeps its order; this only ends the turn in the way.
   */
  async promoteInput(chatId: string): Promise<void> {
    if (this.refusals.refuseUnlessCapable(chatId, 'interrupt')) return;
    await this.stopChat(chatId, 'message');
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
      if (!this.pump.pumping.has(chatId) && this.chatState.get(chatId)?.activity === 'idle') {
        this.emitState(chatId);
      }
      return;
    }
    this.repeatFailures.clear(chatId);
    const run = this.runs.get(chatId);
    if (run) await run.catch(() => undefined);
    await delegatesStopped;
    // Backstop: if no queue drain got there first, announce it here.
    this.pump.announceStopped(chatId);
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

  // -------------------------------------------------------------------------
  // Retiring the old copy of a chat a move before linked chats took over from
  // the server's copy (spec/04 § Moving to another host). Moves no longer copy
  // chats; a copy already owed its retire is still set aside when the server
  // asks. `chatMove.ts` does the files.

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
      if (run.policy.durable) this.pump.persistPendingTurn(chatId);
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
    const targetHarness = this.chatState.harnessOf(chatId);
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
    const chatDir = chatDirOf(this.metaStore, chatId);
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
    return HARNESS_TRAITS[this.chatState.harnessOf(chatId)].configDir(
      chatDirOf(this.metaStore, chatId),
    );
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
      this.pump.runningTurn.delete(chatId);
      this.pump.persistPendingTurn(chatId);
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
