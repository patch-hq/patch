import type { ChatFileRoots } from './chatFiles.js';
import { HARNESS_TRAITS, harnessTraitsForModel } from './harnesses.js';
import { survivingTurn } from './durableTurn.js';
import { mcpHttpHeaders, resolveMcpSpec } from './mcpClient.js';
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
import { DEFAULT_AUTO_JOBS, type ProviderCapability } from '@patch/wire';
import type {
  WireEvent,
  ChatMessageEvent,
  AutoJobSettings,
  HarnessId,
  LogRecord,
  McpServerConfig,
} from '@patch/wire';

import { FolderTrust } from './folderTrust.js';
import { chatDirOf, patchHomeOf, type MetaStore, type UnreadableChat } from './meta.js';
import { type ExtraMcpServer } from './providers/claude/env.js';
import { type SdkRunOptions } from './sdkBackend.js';
import { type SessionProbe } from './history.js';
import {
  ChatStateMap,
  chatStateFromMeta,
  lastAssistantMessage,
  type ChatState,
} from './chatState.js';
import { ChatEvents, nativeDedupeKey, type ChatEventsPort } from './chat/events.js';
import type { ChatContext, ChatOpts } from './chat/context.js';
import type { AppendedPiece } from './chat/appendedPrompt.js';
import { ContextCapture } from './context/capture.js';
import { prompts } from './promptStore.js';
import { ChatPanels } from './chat/panels.js';
import { ChatPermissions } from './permission/open.js';
import { restrictedPatchHome } from './chat/restriction.js';
import { reaches } from './keyGuard.js';
import { ChatLifecycle } from './chat/lifecycle.js';
import { ChatSnooze } from './chat/snooze.js';
import { GoalRunner } from './chat/goalRunner.js';
import { ChatDecisions } from './chat/decisions.js';
import { AgentResponseHooks } from './chat/agentResponseHooks.js';
import { PendingWork } from './chat/pendingWork.js';
import { WakeScheduler } from './wake.js';
import { LiveChats, metaHasLiveWork } from './liveChats.js';
import { BranchGraph } from './chat/branchGraph.js';
import { DISALLOWED_PATCH_TOOLS, Delegates } from './chat/delegates.js';
import { SpecialThread } from './chat/specialThread.js';
import { ChatNotFoundError, refuseUnlessCapable } from './chat/errors.js';
import { HostFacts } from './chat/hostFacts.js';
import { StateEventBuilder } from './chat/stateEvent.js';
import { VoiceBridge } from './chat/voiceBridge.js';
import { WatchScheduler } from './watch.js';
import { asChat } from './launchEnv.js';
import { StrayProcesses } from './strayProcesses.js';
import { RunningWork } from './chat/running.js';
import { agentDisabledToolIds } from '@patch/wire';
import { patchToolsOmittedFor } from '@patch/wire';
import { ChatPermissionMode } from './permissionMode.js';
import { AccountRoute } from './chat/accountRoute.js';
import type { HostOptions, OAuthCheckResult } from './hostOptions.js';
import { Admission } from './chat/admission.js';
import { Intake } from './chat/intake.js';
import type { Availability } from './availability/index.js';
import { Preflight } from './chat/preflight.js';
import { SessionTurns } from './chat/sessionTurns.js';
import { EnvelopeHandler } from './chat/envelopes.js';
import { Startup } from './chat/startup.js';
import { ToolRuns } from './chat/toolRuns.js';
import { TurnRun } from './chat/turnRun.js';
import { AmbientEvents } from './chat/ambientEvents.js';
import { TurnOrigins } from './chat/turnRequest.js';
import { BrowserService } from './browserService.js';
import { ScreenCardWaitingError } from './screen/errors.js';
import { ScreenService } from './screen/service.js';
import { createUnsupportedScreenDriver } from './screen/none.js';
import { stoppedChats } from './screen/stopped.js';
import { hostname } from 'node:os';
import { ChatAttachments } from './chatAttachments.js';
import { AgentChanges } from './hostFiles/agentChanges.js';
import { UserEdits } from './hostFiles/userEdits.js';
import { ChatCleanup } from './chat/cleanup.js';
import { SessionHistory } from './chat/sessionHistory.js';
import { ChatSettings } from './chat/settings.js';
import { ChatSpawner } from './chat/spawner.js';
import { ChatTitles } from './chat/titles.js';
import { ChatWakes } from './chat/wakes.js';
import { ChatWatches } from './chat/watches.js';

import { ChatLog, HistoryWriteError } from './chatLog.js';
import { readTrack } from './readTrack.js';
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
  readonly folderTrust: FolderTrust;
  /**
   * Who a connected server is, for a chat's level for its tools: the same server under any name, never another under
   * the same one. Undefined where the host cannot say, and then no level is offered. Set where the servers are known.
   */
  mcpIdentity: (chatId: string, server: string) => string | undefined = () => undefined;

  /**
   * The running turn's end and what it is parked on (spec/02 § Turn control):
   * the abort, the stated cause, and every approval, question and hand-off.
   */
  readonly turnControl = new TurnControl<TurnRun>(undefined, (chatId) => {
    this.emitState(chatId);
    this.branches.emit(chatId);
  });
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
  /** Q1: whether a model can run now, from the three owners of that fact. */
  readonly availability: Availability;
  readonly sessionProbe: SessionProbe;
  /** Where the provider keeps sessions shared across chats; absent means its own default. */
  readonly sessionStoreRoot: string | undefined;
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
      // A chat on its way to another host is the server's no longer: it refuses what this host still says of it.
      emit: (event) => {
        const chatId = (event as { chatId?: unknown }).chatId;
        if (typeof chatId === 'string' && this.lifecycle.movingOut.has(chatId)) return;
        options.emit(event);
      },
    };
    this.metaStore = options.metaStore;
    this.folderTrust =
      options.folderTrust ?? new FolderTrust(patchHomeOf(this.metaStore), options.logger);
    this.logger = options.logger;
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
    this.availability = options.availability;
    this.delegates = new Delegates(this);
    this.specialThread = new SpecialThread(this);
    this.branches = new BranchGraph(this);
    this.voice = new VoiceBridge(this);
    this.permissions = new ChatPermissions(this);
    this.permissionMode = new ChatPermissionMode(this);
    // spec/01 § Chat record — a turn's start and end reach the server's record
    // the moment the log writes them, including the end a restart writes for a
    // turn its process left open.
    this.chatLog.onRecord((chatId, record) => {
      this.sendTurnBoundary(chatId, record);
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
      deliver: (chatId, message, restricted) => this.wakes.deliver(chatId, message, restricted),
      dirForChat: (chatId) => chatDirOf(this.metaStore, chatId),
      allChatIds: () => this.startup.liveChatIds(),
      onPersisted: (chatId) => this.liveChats.add(chatId),
      // spec/02 § Self-wake — "count the interval from the end of the turn":
      // a loop tick due while the chat's pump is occupied is absorbed rather
      // than queued (see wake.ts `fire`/`onTurnEnd`).
      isBusy: (chatId) => this.intake.pumping.has(chatId),
      isLimited: (chatId) => this.wakes.isWaitingOnCredit(chatId),
      now: () => this.opts.now(),
      logger: this.opts.logger,
    });
    // patch_watch (background-task reliability overhaul, part 1): the host
    // itself owns the spawn, so it holds a real pid/pgid a native
    // Bash/Agent-run_in_background call never gives it (backgroundTaskStats.ts).
    this.watch = new WatchScheduler({
      deliver: (chatId, message, restricted) => this.watches.deliver(chatId, message, restricted),
      dirForChat: (chatId) => chatDirOf(this.metaStore, chatId),
      allChatIds: () => this.startup.liveChatIds(),
      chatEnv: (chatId, restricted) => ({
        PATCH_CHAT_ID: chatId,
        ...asChat(this.chatTokenFor(chatId, restricted)),
      }),
      onPersisted: (chatId) => this.liveChats.add(chatId),
      onChange: (chatId, o) => this.running.changed(chatId, o),
      confine: (chatId, command, cwd, restricted, approvedMode) =>
        this.watches.confine(chatId, command, cwd, restricted, approvedMode),
      outsideWork: (cwd) => this.folderTrust.outsideWork(cwd),
      now: () => this.opts.now(),
      logger: this.opts.logger,
      checkIn: () => this.watches.checkIn,
    });
    this.strays = new StrayProcesses({
      changed: (chatId) => this.running.changed(chatId),
      now: () => this.opts.now(),
      logger: this.opts.logger,
    });
    this.stateEvent = new StateEventBuilder(this);
    this.hostFacts = new HostFacts(this);
    this.browser = new BrowserService(this, {
      ...(options.browser ? { manager: options.browser } : {}),
      root: join(patchHomeOf(this.metaStore), 'browser'),
      runDir: join(patchHomeOf(this.metaStore), 'run'),
      ...(options.webBotAuth ? { webBotAuth: options.webBotAuth } : {}),
      ...(options.appBrowser ? { appBrowser: options.appBrowser } : {}),
      ...(options.computerUse ? { computerUse: options.computerUse } : {}),
    });
    this.screen = new ScreenService({
      driver: options.screen?.driver ?? createUnsupportedScreenDriver('this host'),
      mode: options.screen?.mode ?? (() => 'ask'),
      setMode: options.screen?.setMode ?? (() => undefined),
      experimental: options.screen?.experimental ?? (() => false),
      logger: this.opts.logger.child({ component: 'screen' }),
      hostName: options.hostName ?? (() => hostname()),
      askPermission: (chatId, tool, description) =>
        this.permissions.request(chatId, tool, {}, description),
      // An unnamed chat reads "New chat" everywhere (spec/04 § Name).
      chatName: (chatId) => this.chatState.get(chatId)?.name?.trim() || 'New chat',
      sessionChanged: (chatId) => this.emitState(chatId),
      stopped: stoppedChats(this.metaStore),
      mayInput: ({ once }) => {
        const held = this.permissions.heldFromScreen(once);
        if (!held) return;
        const { request } = this.permissions
          .snapshot()
          .find((r) => r.requestId === held.requestId)!;
        throw new ScreenCardWaitingError({
          chat: this.chatState.get(held.chatId)?.name?.trim() || 'New chat',
          request: request.access?.title ?? request.tool,
        });
      },
    });
    this.attachments = new ChatAttachments(this);
    this.agentChanges = new AgentChanges({
      hostId: this.opts.hostId,
      statePath: join(patchHomeOf(this.metaStore), 'agent-changes.json'),
      folderOf: (chatId) => this.chatState.get(chatId)?.folder,
      emit: (event) => this.events.emit(event),
      now: () => this.now(),
      logger: this.opts.logger.child({ component: 'agent-changes' }),
    });
    this.userEdits = new UserEdits({ chats: () => this.chatState.list() });
    this.snooze = new ChatSnooze(this);
    // What stops with an archived or deleted chat, once its turn has: the stop is what settles a
    // turn that might otherwise arm a timer, so the order here is the order that matters.
    this.lifecycle = new ChatLifecycle(this);
    this.goals = new GoalRunner(this);
    this.decisions = new ChatDecisions(this);
    this.agentHooks = new AgentResponseHooks(this);
    // Seed the mutable harness config from the initial opts (Task 3).
    if (options.harnessConfig) {
      this.harnessConfig = { ...options.harnessConfig };
    }
    this.startup = new Startup(this);
    this.admission = new Admission(this);
    this.preflight = new Preflight(this);
    this.sessionTurns = new SessionTurns(this);
    this.chatState.setWorking((chatId) => this.sessionTurns.isWorking(chatId));
    this.envelopes = new EnvelopeHandler(this);
    this.contextCapture = new ContextCapture(this);
  }

  /** The run is over: it is no longer in flight, and no longer owed. */
  forgetRun(run: TurnRun): void {
    if (!run.policy.settlesChat) return;
    this.runs.delete(run.chatId);
    this.agentChanges.runEnded(run.chatId);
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
      args: this.delegates.isJudge(chatId)
        ? [...server.args, '--toolset=judge']
        : mcpArgsOmitting(server.args, model),
    };
  }

  /**
   * The chat's control-socket token, or the one for what a restricted turn starts; a chat that is archived,
   * deleted or not here has none.
   */
  chatTokenFor(chatId: string, restricted: boolean): string | undefined {
    const meta = this.metaStore.read(chatId);
    if (!meta || meta.status === 'archived' || meta.status === 'deleted') return undefined;
    return this.opts.chatToken?.(chatId, meta.tokenEpoch ?? 0, restricted);
  }

  readonly accounts = new AccountRoute();
  readonly delegates: Delegates;
  readonly branches: BranchGraph;
  readonly specialThread: SpecialThread;
  readonly wake: WakeScheduler;
  readonly watch: WatchScheduler;
  readonly strays: StrayProcesses;
  readonly running = new RunningWork(this);
  readonly pending = new PendingWork(this);

  readonly snooze: ChatSnooze;
  readonly lifecycle: ChatLifecycle;
  readonly goals: GoalRunner;
  readonly decisions: ChatDecisions;
  readonly panels = new ChatPanels(this);
  readonly agentHooks: AgentResponseHooks;
  readonly browser: BrowserService;
  /** Screen control on the computer this host runs on (spec/02 § Screen control). */
  readonly screen: ScreenService;
  readonly attachments: ChatAttachments;
  readonly agentChanges: AgentChanges;
  readonly userEdits: UserEdits;

  /** Settings → Chats: which automatic AI jobs run at all (spec/02 § Automatic AI jobs). */
  autoJobs: AutoJobSettings = { ...DEFAULT_AUTO_JOBS };

  /** Settings → Chats: which automatic AI jobs run; takes effect on the next one. */
  setAutoJobs(jobs: AutoJobSettings): void {
    this.autoJobs = jobs;
  }

  /** Per-host harness config (Task 3). Updated via `setHarnessConfig`. */
  harnessConfig: NonNullable<HostOptions['harnessConfig']> = {};

  /**
   * The tools a chat's agent loses this turn: what is switched off for the chat, every tool of a
   * group whose Agent switch is off on this host (spec/07 § Voice tools), and for a subagent the
   * ones that talk to the user, which is its parent's job. A group off is a ceiling: a chat can
   * switch more off, never a tool of an off group back on.
   */
  disabledTools(chatId: string): string[] | undefined {
    const chat = this.chatState.get(chatId);
    const off = new Set([
      ...(chat?.disabledTools ?? []),
      ...agentDisabledToolIds(this.harnessConfig.agentToolGroupsOff ?? []),
      ...(chat?.subagent ? DISALLOWED_PATCH_TOOLS : []),
    ]);
    return off.size > 0 ? [...off] : undefined;
  }

  private mcpServersOf(folder: string, from?: { repo: boolean }): McpServerConfig[] {
    return [
      ...this.opts.discoverMcpServers(folder, from),
      ...(this.harnessConfig.mcpServers ?? []),
    ];
  }

  /** The servers chats are given have changed: a running one's way into a server that is gone ends too. */
  mcpServersChanged(): void {
    const given = new Map<string, Set<string>>();
    const namesIn = (folder: string): Set<string> => {
      const names = given.get(folder) ?? new Set(this.mcpServersOf(folder).map((s) => s.name));
      given.set(folder, names);
      return names;
    };
    void this.opts.sharedMcp?.withdraw((name, folder) => namesIn(folder ?? '').has(name));
  }

  /** What the next turn starts with besides the chat's own settings: the host's extra MCP servers, shared or remote. */
  extraMcpServers(folder: string, from = { repo: true }): Promise<ExtraMcpServer[]> {
    return this.shareMcp(this.mcpServersOf(folder, from), folder);
  }

  /** Whether the chat runs without its folder's own settings, hooks, skills and instructions. */
  folderUntrusted(chatId: string): boolean {
    return this.folderTrust.isUntrusted(this.chatState.require(chatId).folder);
  }

  /** A person on a surface trusting the chat's folder: only the server link calls this (spec/04 § Folder trust). */
  trustChatFolder(chatId: string): void {
    this.folderTrust.trust(this.chatState.require(chatId).folder);
    // A chat not in memory is in no list the change walks.
    this.emitState(chatId);
  }

  /** A person on a surface untrusting the chat's folder: only the server link calls this (spec/04 § Folder trust). */
  untrustChatFolder(chatId: string): void {
    const { folder } = this.chatState.require(chatId);
    try {
      if (this.folderTrust.canUntrust(folder)) this.folderTrust.untrust(folder);
      else if (this.folderTrust.isTrusted(folder)) {
        throw new Error(
          'This folder is trusted through a folder above it, its repository, or Patch itself.',
        );
      }
    } finally {
      // Also on refusal: a surface offering this was out of date.
      this.emitState(chatId);
    }
  }

  /** Update the per-host harness config — applies to the next turn. */
  setHarnessConfig(config: NonNullable<HostOptions['harnessConfig']>): void {
    this.harnessConfig = config;
    this.mcpServersChanged();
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

  /** The chat's extra MCP servers: the host's shared copies of the local ones when a pool is configured. */
  private async shareMcp(servers: McpServerConfig[], folder: string): Promise<ExtraMcpServer[]> {
    const pool = this.opts.sharedMcp;
    if (servers.length === 0) return [];
    if (pool) await pool.listen();
    return Promise.all(
      servers.map(async (given): Promise<ExtraMcpServer> => {
        // The pool is handed the stand-in, which is all it writes down; it asks as it starts the server.
        if ('command' in given && pool) return pool.entryFor(given, folder);
        const s = await resolveMcpSpec(given);
        if ('url' in s) {
          // A remote server is reached directly, with its account token asked for now.
          const headers = await mcpHttpHeaders(s);
          return {
            name: s.name,
            url: s.url,
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
          };
        }
        return s;
      }),
    );
  }

  shutdown(): void {
    this.beginShutdown();
    this.screen.close();
    void this.opts.sharedMcp?.close().catch((err: unknown) => {
      this.opts.logger.error({ err }, 'shutdown: shared MCP pool close failed');
    });
    this.snooze.dispose();
    this.startup.stop();
    this.running.dispose();
    this.strays.dispose();
    this.sessionTurns.runners.dispose();
    // Disarm in-memory wake timers (the persisted wake.json files remain, so a
    // restart re-adds them — spec/02 § Self-wake durability).
    this.wake.dispose();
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
  readonly preflight: Preflight;
  readonly envelopes: EnvelopeHandler;
  /** What each chat's agent was handed, recorded as manifests (BUILD-PLAN part 3B). */
  readonly contextCapture: ContextCapture;
  readonly liveChats: LiveChats;

  /**
   * What the provider's own record says about the turn drawn at `anchorSeq`:
   * whether it produced anything for it, and in which session. A record entry
   * carrying a `nativeRef` is the provider's acknowledgement; an entry from
   * before provider ids were kept counts when it is the provider's output.
   * A user message says nothing, as Patch wrote it before sending.
   */
  /**
   * Continue (`chat.continue_request`, spec/12 § Continue): the one way a
   * failed turn carries on. A chat whose last turn failed (the error row's Continue)
   * gets one visible message; any other chat is left alone.
   */
  async continueChat(chatId: string): Promise<boolean> {
    if (this.chatState.get(chatId)?.lastError == null) {
      this.opts.logger.info({ chatId }, 'continue: the chat has not failed; ignored');
      return false;
    }
    return this.sessionTurns.carryOn(chatId);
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
   * The text a chat's manifests (or judge rulings) name by hash, for serving `patch.blob.request`
   * with `kind: 'context'`. Scoped to the chat like `readChatBlob`: a hash another chat holds is not
   * served here. `null` means this host does not hold it, which is a 404.
   */
  readContextBlob(chatId: string, sha: string): { bytes: Buffer; mime: string } | null {
    this.chatState.require(chatId);
    const bytes = this.contextCapture.readText(chatId, sha);
    return bytes === null ? null : { bytes, mime: 'text/plain; charset=utf-8' };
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
    const targetBranchId = req.branchId ?? meta.activeBranchId;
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
      // spec/02 § Background work — a `patch_delegate` subagent is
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

  readonly intake: Intake = new Intake(this);
  readonly sessionTurns: SessionTurns;
  readonly cleanup = new ChatCleanup(this);
  readonly sessionHistory = new SessionHistory(this, (chatId) => this.cleanup.inUse(chatId));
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
    restricted: boolean,
    dirName?: string,
  ): Pick<SdkRunOptions, 'durableTurn'> {
    const config = this.opts.durableTurns;
    if (!config) return {};
    if (localId === undefined) throw new Error(`durableTurnFor: chat ${chatId} turn has no id`);
    const surviving = survivingTurn(config, chatId, localId, dirName);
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
        ...(dirName !== undefined ? { dirName } : {}),
        localId,
        restricted,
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
  async promoteInput(chatId: string, localId: string): Promise<void> {
    if (this.refuseUnlessCapable(chatId, 'interrupt')) return;
    await this.stopChat(chatId, 'message', localId);
  }

  /** True when the chat's provider lacks `capability`: the refusal has been said to every surface. */
  refuseUnlessCapable(chatId: string, capability: ProviderCapability): boolean {
    return refuseUnlessCapable(this, chatId, capability);
  }

  /**
   * End the chat's running turn, by `by` (every caller names one): `user` (the
   * surface's Stop button) and `other` (a manager, agent, CLI, loop-guard stop or
   * an archive) end it `stopped`, with `stoppedBy` saying which; only the user's
   * holds the goal. `message` (a newer message cutting it off) ends it
   * `interrupted`, and names it when it is known: that message is never what is cut
   * off. The turn control releases whatever the turn was parked on and
   * aborts it (spec/04 § Stopping).
   */
  async stopChat(chatId: string, by: StopActor, message?: string): Promise<void> {
    const sessionStopped =
      by === 'message'
        ? this.sessionTurns.interrupt(chatId, message).then(() => false)
        : this.sessionTurns.stop(chatId, by);
    // Stated BEFORE the abort it makes, so whichever settling frame the aborted
    // run produces already carries it (spec/09 § A turn the user stopped).
    const ended = this.turnControl.end(chatId, statedEndOf(by));
    if (!ended) {
      // Idle already. Say so again: the server may still believe this chat is
      // running and be holding messages for it, and it releases them only on an
      // idle report — silence here left them queued for ever.
      // Messages withdrawn before the agent began them are what this stop ended, unless it ended a turn heard since.
      const onlyWithdrew = await sessionStopped;
      this.intake.announceStopped(
        chatId,
        onlyWithdrew ? { turnId: undefined, ...statedEndOf(by) } : undefined,
      );
      if (!this.intake.pumping.has(chatId)) {
        this.emitState(chatId);
      }
      return;
    }
    const run = this.runs.get(chatId);
    if (run) await run.catch(() => undefined);
    await sessionStopped;
    // Backstop: if no queue drain got there first, announce it here.
    this.intake.announceStopped(chatId);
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
   * One chat as the host holds it: its loaded state, else its meta read for this call and not kept.
   * Never loads the chat (`chatState.get` does), so asking about every chat opens none of them.
   */
  peekChat(chatId: string): ChatState | undefined {
    const loaded = this.chatState.loaded(chatId);
    if (loaded) return loaded;
    const meta = this.opts.metaStore.read(chatId);
    return meta ? chatStateFromMeta(meta) : undefined;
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

  /** Where the chat's tools may read a file to show or publish: its folder,
   * and its private config dir if its provider keeps one. */
  chatFileRoots(chatId: string): ChatFileRoots | undefined {
    const state = this.chatState.get(chatId);
    if (!state) return undefined;
    const chatDir = chatDirOf(this.metaStore, chatId);
    const configDir = HARNESS_TRAITS[this.chatState.harnessOf(chatId)].configDir(chatDir);
    const { folder } = state;
    const guard = {
      patchHome: patchHomeOf(this.metaStore),
      cwd: folder,
      only: restrictedPatchHome(this, chatId),
      own: configDir,
    };
    return {
      folder,
      // A restricted process keeps its config, and the tool results it saves, in a dir of its own: still the chat's work.
      extraRoots: HARNESS_TRAITS[this.chatState.harnessOf(chatId)].ownDirs(chatDir),
      barred: (path, op) => reaches({ [op === 'write' ? 'changes' : 'opens']: [path] }, guard),
    };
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

  /** A turn whose history append failed before its query started: undo what the turn's start set up. */
  abandonTurnOnHistoryFailure(run: TurnRun, err: HistoryWriteError): void {
    const { chatId } = run;
    const end = this.turnControl.settle(chatId, 'failed', run.track);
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

  /** The model a new chat runs on: the one named, else the account's default. */
  newChatModel(named?: string): string | undefined {
    return named ?? this.opts.defaultModel?.();
  }

  async backendCredential(model?: string, preferredAccountId?: string): Promise<OAuthCheckResult> {
    // A chat that names an account is checked against that account: one with
    // `auto` off runs for the chat locked to it whatever the order holds.
    return await this.opts.accountService.resolveCredential(
      this.newChatModel(model),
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
      this.snooze.evaluate(chatId);
      this.goals.onState(chatId);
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
   * What a turn appends to the system prompt: the patch-tools guidance, then on the Manager's
   * turns the Manager prompt. A subagent gets its reply note instead of the guidance, which
   * is about reaching the user with tools it does not have.
   */
  appendedPromptFor(chatId: string): AppendedPiece[] {
    const judge = this.goals.judges.promptFor(chatId);
    // A judge chat is told its instructions and nothing of Patch's tools guidance.
    if (this.delegates.isJudge(chatId)) {
      return judge === undefined ? [] : [{ id: 'goal.judge.core', text: judge }];
    }
    const reply = this.delegates.replyInstruction(chatId);
    const candidates: Array<[string, string | undefined]> =
      reply === undefined
        ? [
            ['agent.tools-guidance', prompts.text('agent.tools-guidance')],
            ['agent.manager-prompt', this.specialThread.promptFor(chatId)],
          ]
        : [['agent.subagent-reply', reply]];
    return candidates.flatMap(([id, text]) =>
      text !== undefined && text.trim() !== '' ? [{ id, text }] : [],
    );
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
