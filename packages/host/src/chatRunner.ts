import {
  harnessOfModel,
  harnessOfSessionId,
  HARNESS_TRAITS,
  harnessTraitsForModel,
  type CredentialRejection,
} from './harnesses.js';
import { survivingTurn, agentPidFor } from './durableTurn.js';
import { cancelBashCall } from './cancelCommand.js';
import type { SleepWatch } from './sleepWatch.js';
import { expandHome } from './expandHome.js';
import { checkChatFolderAccess } from './folderAccess.js';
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
import {
  providerDescriptor,
  retiredModelNotice,
  modelSupportsEffort,
  ChatErrorCode,
  heldMessageExpiredText,
  DEFAULT_AUTO_JOBS,
} from '@patch/wire';
import type {
  WireEvent,
  ChatActivity,
  ChatErrorEvent,
  ChatMessageEvent,
  ChatMessageDeltaEvent,
  ChatToolCallEvent,
  ChatToolResultEvent,
  ChatProviderContextEvent,
  ChatNoteEvent,
  ChatStoppedEvent,
  AutoJobSettings,
  HarnessId,
  LoggedEvent,
  LogRecord,
  NativeRef,
  McpServerConfig,
  EffortLevel,
} from '@patch/wire';

import { ChatMeta, type UnreadableChat } from './meta.js';
import {
  sdkCredential,
  type ExtraMcpServer,
  type SdkEnvelope,
  type SdkRunOptions,
} from './sdkBackend.js';
import { persistedUserContent, type SessionProbe } from './history.js';
import { extractNotes, noteBlock, type NoteItem } from './notes.js';
import { randomUUID } from 'node:crypto';
import {
  ChatStateMap,
  chatStateFromMeta,
  lastAssistantMessage,
  type ChatState,
  type ChatLastError,
  type SdkPermissionMode,
} from './chatState.js';
import { ChatEvents, nativeDedupeKey, stoppedByField, type EmitContext } from './chat/events.js';
import { ChatPermissions } from './chat/permissions.js';
import type { ChatHostCore } from './chat/hostCore.js';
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
import { assistantContextTokens, resultContextWindow } from './contextUsage.js';
import {
  isReservedSpecialThread,
  closestPermissionModeForModel,
  SPECIAL_THREAD_IDS,
  agentDisabledToolIds,
} from '@patch/wire';
import { modelHasCapability, patchToolsOmittedFor, type ProviderCapability } from '@patch/wire';
import { ChatPermissionMode } from './permissionMode.js';
import { isModelOutput, setLiveRunPermissionMode, TurnFailedError } from './sdkBackend.js';
import { AccountRoute } from './chat/accountRoute.js';
import { ParkRegistry } from './chat/park.js';
import type { HostOptions, OAuthCheckResult } from './hostOptions.js';
import {
  chatInputToSendOptions,
  sendOptionsToChatInput,
  turnRequestOf,
  type SendInputOptions,
  type SpawnChatOptions,
} from './sendOptions.js';
import { makePreviewSnippet } from './chat/prompt.js';
import { Startup } from './chat/startup.js';
import { ToolRuns } from './chat/toolRuns.js';
import { FailureHandler } from './chat/failure.js';
import { TurnRun } from './chat/turnRun.js';
import { AmbientEvents } from './chat/ambientEvents.js';
import { runLoop, type RunLoopHost } from './chat/runLoop.js';
import { buildSdkOptions, type SdkOptionsHost } from './chat/sdkOptions.js';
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

const DELEGATE_ORPHAN_SWEEP_MS = 60_000;
const DELEGATE_IDLE_NOTICE_MS = 30 * 60_000;
const DELEGATE_ACTIVITY_REFRESH_MS = 15_000;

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
import { untilAborted } from './untilAborted.js';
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

export class Daemon {
  readonly chatState: ChatStateMap;
  private readonly opts: Required<
    Pick<HostOptions, 'now' | 'generateChatId' | 'discoverMcpServers' | 'secrets'>
  > &
    Omit<HostOptions, 'now' | 'generateChatId' | 'discoverMcpServers' | 'secrets'>;

  /**
   * The running turn's end and what it is parked on (spec/02 § Turn control):
   * the abort, the stated cause, and every approval, question and hand-off.
   */
  private readonly turnControl = new TurnControl<TurnRun>();
  /**
   * Chats with an active serial pump — a turn is running OR its queue is
   * draining. This is the SINGLE guard that gates "enqueue behind the running
   * turn" vs "run now": set synchronously before the pump's first `await`, so
   * concurrent `sendInput` calls can't both start a turn (no race).
   */
  private readonly pumping = new Set<string>();
  readonly turnOrigins: TurnOrigins;
  /** Callers waiting for an input to be accepted (`submitInput`), by chat and localId. */
  private readonly inputAcceptWaiters = new Map<string, () => void>();
  /**
   * The turn currently being run by the pump, keyed by chatId: what
   * `persistPendingTurn` writes to meta.json while it runs.
   */
  private readonly runningTurn = new Map<string, PendingTurn>();
  /** Seen (chatId, localId) tuples for dedup. */
  private readonly seenLocalIds = new Map<string, Set<string>>();
  /** Seen spawn-request localIds → returned chatId, for spawn idempotency. */
  private readonly seenSpawnLocalIds = new Map<string, string>();
  /** Per-chat run promise — used so stopChat can await teardown deterministically in tests. */
  private readonly runs = new Map<string, Promise<unknown>>();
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
  /** Turns the log shows open at start, until resume carries one on or closes it as interrupted. */
  /** The one owner of a cut-off or owed turn (`owedTurn.ts`). */
  private readonly owed = new OwedTurns({
    logger: {
      info: (...a: Parameters<Logger['info']>) => this.opts.logger.info(...a),
      warn: (...a: Parameters<Logger['warn']>) => this.opts.logger.warn(...a),
      error: (...a: Parameters<Logger['error']>) => this.opts.logger.error(...a),
    },
    send: (req) => this.sendInput({ ...req, own: true }),
    persist: (chatId) => this.persistPendingTurn(chatId),
    emitState: (chatId) => this.emitState(chatId),
    recordInterruption: (chatId) => this.recordInterruption(chatId),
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
  private readonly sessionProbe: SessionProbe;
  /** Where the provider keeps sessions shared across chats; absent means its own default. */
  private readonly sessionStoreRoot: string | undefined;
  /** The chats' own history log and seq authority (spec/04 § History). */
  readonly chatLog: ChatLog;
  private readonly events: ChatEvents;
  /** Events as the modules the turn does not drive see them. */
  private readonly ambientEvents: AmbientEvents;
  readonly voice: VoiceBridge;
  readonly stateEvent: StateEventBuilder;
  readonly hostFacts: HostFacts;
  readonly permissions: ChatPermissions;
  readonly permissionMode: ChatPermissionMode;
  readonly toolRuns: ToolRuns;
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
    this.turnOrigins = new TurnOrigins(this.chatState);
    // spec/02 § Chat loading: a chat nobody has asked for is not in memory;
    // the first thing that names it opens it.
    this.chatState.setLoader(
      (chatId) => this.startup.openChat(chatId),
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
    this.events = new ChatEvents({
      chatLog: this.chatLog,
      chatState: this.chatState,
      metaStore: options.metaStore,
      logger: options.logger,
      now: () => this.opts.now(),
      send: (event) => this.opts.emit(event),
      turnRunning: (chatId) => this.turnControl.isRunning(chatId),
      failTurn: (chatId) => this.turnControl.end(chatId, { cause: 'failed' }),
      onSubagentActivity: (chatId) => this.delegates.noteActivity(chatId),
      beforeLog: (event) => this.permissions.noteEcho(event),
      afterSend: (event, { skipHistory, subagent }) => {
        if (!skipHistory) this.toolRuns.track(event);
        if (subagent) return;
        if (event.type === 'chat.tool_call') this.agentHooks.noteToolCall(event.chatId, event.tool);
        this.trackRunningBash(event);
      },
    });
    this.ambientEvents = new AmbientEvents(
      this.events,
      (chatId) => this.turnControl.runOf(chatId)?.ctx,
    );
    const core: ChatHostCore = {
      chatState: this.chatState,
      metaStore: options.metaStore,
      events: this.ambientEvents,
      logger: options.logger,
      now: () => this.opts.now(),
      emitState: (chatId) => this.emitState(chatId),
    };
    this.toolRuns = new ToolRuns({
      ...core,
      enabled: () => this.autoJobs.toolRunLabels && options.summarizeToolRun !== undefined,
      summarize: options.summarizeToolRun,
    });
    this.refusals = new TurnRefusals({
      ...core,
      chatLog: this.chatLog,
      harnessOf: (chatId) => this.harnessOf(chatId),
    });
    this.parks = new ParkRegistry({
      ...core,
      owed: this.owed,
      accounts: this.accounts,
      isRunning: (chatId) => this.runs.has(chatId),
      isDelegate: (chatId) => this.delegates.isDelegate(chatId),
      onRetryScheduled: (chatId, errMsg) => this.delegates.onRetryScheduled(chatId, errMsg),
      forgetRefusal: (chatId) => this.refusals.forget(chatId),
      refuseVisibly: (chatId, sending) => this.startup.refuseVisibly(chatId, sending),
      persistPendingTurn: (chatId) => this.persistPendingTurn(chatId),
      hostOutOfCredit: (chatId) => this.opts.hostOutOfCredit?.(chatId),
      resumeAdmitTimeoutMs: options.resumeAdmitTimeoutMs ?? 30_000,
    });
    this.failures = new FailureHandler({
      ...core,
      owed: this.owed,
      accounts: this.accounts,
      parks: this.parks,
      accountLimitInfo: options.accountLimitInfo,
      accountRouting: options.accountRouting,
      nextAccountAfterExhausted: options.nextAccountAfterExhausted,
      hostOutOfCredit: (chatId) => this.opts.hostOutOfCredit?.(chatId),
      stopStated: (chatId) => this.turnControl.stated(chatId) !== undefined,
      sleptThrough: (errMsg, since) => {
        this.opts.sleepWatch?.check();
        return /went to sleep/i.test(errMsg) || this.opts.sleepWatch?.sleptSince(since) === true;
      },
      reportHistoryFailure: (chatId, failure, causeSeq) =>
        this.reportHistoryFailure(chatId, failure as HistoryWriteError, causeSeq),
      credentialRejected: (chatId, errMsg) =>
        this.credentialRejectionOf(chatId, errMsg) !== undefined,
      emitCredentialRejected: (chatId, errMsg, causeSeq) =>
        this.emitCredentialRejected(chatId, errMsg, causeSeq),
      retireLostSession: (chatId) => {
        // A hydrated chat is pinned to RESUME-only (F1 guard); with no session id that would reject every
        // future turn, so the recovery turn must be treated as a legitimate first turn (spec/04 line 46).
        this.startup.hydratedFromDisk.delete(chatId);
        this.specialThread.retireSession(chatId, {
          why: 'the provider could not resume its session',
        });
      },
      failoverRerunFailed: (chatId) => this.snooze.wakeIfComplete(chatId),
    });
    this.delegates = new Delegates({
      ...core,
      owed: this.owed,
      intervals: {
        orphanSweepMs: options.delegateOrphanSweepMs ?? DELEGATE_ORPHAN_SWEEP_MS,
        idleNoticeMs: options.delegateIdleNoticeMs ?? DELEGATE_IDLE_NOTICE_MS,
        activityRefreshMs: options.delegateActivityRefreshMs ?? DELEGATE_ACTIVITY_REFRESH_MS,
      },
      now: () => this.opts.now(),
      generateChatId: () => this.opts.generateChatId(),
      agentDefaultModel: () => this.opts.agentDefaultModel?.(),
      snippet: makePreviewSnippet,
      spawnChat: (req) => this.spawnChat(req),
      emitSpawned: (chatId, parentChatId) => this.emitSpawned(chatId, parentChatId),
      sendInput: (req) => this.sendInput(req),
      stopChat: (chatId) => this.stopChat(chatId, 'other'),
      ensureLoaded: (chatId) => this.startup.ensureLoaded(chatId) !== undefined,
      emitState: (chatId) => this.emitState(chatId),
      wasUserEnded: (chatId) => this.turnControl.wasUserEnded(chatId),
      hasRun: (chatId) => this.runs.has(chatId),
      turnRunning: (chatId) => this.turnControl.isRunning(chatId),
      hasScheduledWork: (chatId) => this.pending.hasScheduledWork(chatId),
      retryArmed: (chatId) => this.parks.retryArmed(chatId),
      accountOf: (chatId) => {
        const ranOn = this.accounts.ranOn.get(chatId);
        return ranOn === undefined
          ? undefined
          : (this.opts.accountLabel?.(this.chatState.get(chatId)?.model, ranOn) ?? ranOn);
      },
    });
    this.specialThread = new SpecialThread(
      {
        ...core,
        chatLog: this.chatLog,
        hostId: options.hostId,
        hostName: () => options.hostName?.() ?? options.hostId,
        voiceNoteSeqs: (chatId) => this.voice.noteSeqs(chatId),
        sendInput: (req) => this.sendInput(req),
        forgetHydration: (chatId) => this.startup.hydratedFromDisk.delete(chatId),
        ...(options.peekRemoteChat ? { peekRemoteChat: options.peekRemoteChat } : {}),
      },
      options.managerContextWindow,
    );
    this.branches = new BranchGraph({
      ...core,
      chatLog: this.chatLog,
      generateTitle: () => this.opts.generateTitle,
      summarizeSendBack: () =>
        this.autoJobs.sendBackSummary ? this.opts.summarizeBranchSendBack : undefined,
      harnessOf: (chatId) => this.harnessOf(chatId),
      refuseUnlessCapable: (chatId, capability) => this.refuseUnlessCapable(chatId, capability),
      sendInput: (req) => this.sendInput(req),
      sendToBranch: (req) => this.sendToBranch(req),
      turnRunning: (chatId) => this.turnControl.isRunning(chatId),
    });
    this.voice = new VoiceBridge({
      chatLog: this.chatLog,
      chatState: this.chatState,
      metaStore: options.metaStore,
      events: this.ambientEvents,
      now: () => this.opts.now(),
      permissionRequests: (chatId) => this.permissions.requestsFor(chatId),
    });
    this.permissions = new ChatPermissions({
      events: this.ambientEvents,
      chatState: this.chatState,
      turnControl: this.turnControl,
      metaStore: options.metaStore,
      logger: options.logger,
      now: () => this.opts.now(),
      emitState: (chatId) => this.emitState(chatId),
      mode: (chatId) => this.permissionMode.of(chatId),
      attended: (chatId) => this.turnOrigins.isAttended(chatId),
      surfaceForPrompt: (chatId) => this.lifecycle.surfaceForPrompt(chatId),
      promptEnded: (chatId) => this.lifecycle.promptEnded(chatId),
    });
    this.permissionMode = new ChatPermissionMode(
      {
        chatState: this.chatState,
        metaStore: options.metaStore,
        events: this.ambientEvents,
        logger: options.logger,
        now: () => this.opts.now(),
        emitState: (chatId) => this.emitState(chatId),
        requireState: (chatId) => {
          const state = this.chatState.get(chatId);
          if (!state) throw new ChatNotFoundError(chatId);
          return state;
        },
        applyToRunningTurn: (chatId, mode) => setLiveRunPermissionMode(chatId, mode),
      },
      options.permissionModeDefault,
    );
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
    this.stateEvent = new StateEventBuilder({
      hostId: options.hostId,
      chatLog: this.chatLog,
      chatState: this.chatState,
      metaStore: options.metaStore,
      turnControl: this.turnControl,
      owed: this.owed,
      wake: this.wake,
      watch: this.watch,
      runningOnAccount: this.accounts.ranOn,
      waitingForWakeSince: this.waitingForWakeSince,
      now: () => this.opts.now(),
      aggregateActivity: (chatId) => this.aggregateActivity(chatId),
      accountLabel: options.accountLabel,
      permissionMode: (chatId) => this.permissionMode.of(chatId),
      runningDelegates: (chatId) => this.delegates.running(chatId).length,
      sessionMessages: (chatId, meta) => this.specialThread.sessionMessages(chatId, meta),
      snippet: makePreviewSnippet,
    });
    this.hostFacts = new HostFacts({
      hostId: options.hostId,
      chatLog: this.chatLog,
      chatState: this.chatState,
      turnControl: this.turnControl,
      owed: this.owed,
      refused: this.refusals.refused,
      runningOnAccount: this.accounts.ranOn,
      limitBehaviour: () => this.parks.limitBehaviour,
      send: (event) => this.opts.emit(event),
    });
    this.browser = new BrowserService(
      {
        events: this.ambientEvents,
        logger: options.logger,
        requestPermission: (chatId, tool, args, description) =>
          this.permissions.request(chatId, tool, args, description),
        blockers: this.turnControl,
        onWaitingChange: (chatId) => {
          if (this.chatState.get(chatId)) this.emitState(chatId);
        },
      },
      {
        ...(options.browser ? { manager: options.browser } : {}),
        root: join(dirname(dirname(dirname(options.metaStore.pathFor('_')))), 'browser'),
        ...(options.webBotAuth ? { webBotAuth: options.webBotAuth } : {}),
        ...(options.appBrowser ? { appBrowser: options.appBrowser } : {}),
        ...(options.computerUse ? { computerUse: options.computerUse } : {}),
      },
    );
    this.attachments = new ChatAttachments({
      chatState: this.chatState,
      logger: options.logger,
      patchHome: () => this.patchHome(),
    });
    this.files = new ChatFiles({
      chatState: this.chatState,
      events: this.ambientEvents,
      logger: options.logger,
      beforeWrite: (chatId, rel, abs) => this.docs.beforeWrite(chatId, rel, abs),
      afterAgentEdit: (abs) => this.docs.afterAgentEdit(abs),
    });
    this.docs = new DocEditor({
      files: this.files,
      logger: options.logger,
      now: () => this.opts.now(),
    });
    const sendInput = (req: SendInputOptions) => this.sendInput(req);
    this.goalJudge = new GoalJudgeInput({
      ...core,
      chatLog: this.chatLog,
      watch: this.watch,
      wake: this.wake,
    });
    this.snooze = new ChatSnooze({
      ...core,
      chatLog: this.chatLog,
      pending: this.pending,
      owed: this.owed,
      strandedGraceMs: options.snoozeStrandedGraceMs,
      untilDoneLimitMs: options.snoozeUntilDoneLimitMs,
      aggregateActivity: (chatId) => this.aggregateActivity(chatId),
      draftGoal: options.draftGoal,
      setGoal: (chatId, goal) => this.goals.setGoal(chatId, goal),
    });
    // What stops with an archived or deleted chat, once its turn has: the stop is what settles a
    // turn that might otherwise arm a timer, so the order here is the order that matters.
    this.lifecycle = new ChatLifecycle({
      ...core,
      snooze: this.snooze,
      watch: this.watch,
      wake: this.wake,
      browser: this.browser,
      stoppers: [
        (chatId) => this.wake.cancel(chatId),
        // `watch.stop` posts no completion, so killing a task cannot start the chat again.
        (chatId) =>
          this.watch
            .list(chatId)
            .filter((rec) => rec.status === 'running')
            .forEach((rec) => this.watch.stop(chatId, rec.taskId)),
        (chatId) => this.parks.clear(chatId),
        (chatId) => this.goals.stop(chatId),
        (chatId) => {
          this.owed.unpark(chatId);
          this.persistPendingTurn(chatId);
        },
        (chatId) => this.stopSideBranches(chatId),
      ],
      changeChat: (chatId, change, o) => this.changeChat(chatId, change, o),
      stopChat: (chatId, by) => this.stopChat(chatId, by),
      sendInput,
      askResolved: (chatId) => this.goals.releaseUserHold(chatId),
    });
    this.goals = new GoalRunner({
      ...core,
      pending: this.pending,
      judge: this.goalJudge,
      lifecycle: this.lifecycle,
      snooze: this.snooze,
      turnControl: this.turnControl,
      owed: this.owed,
      permissions: this.permissions,
      evaluateGoal: options.evaluateGoal,
      watchPollMs: options.goalWatchPollMs,
      changeChat: (chatId, change, o) => this.changeChat(chatId, change, o),
      isRunning: (chatId) => this.stateEvent.isRunning(chatId),
      sendInput,
    });
    this.todos = new ChatTodos({
      ...core,
      autoAdvance: options.autoAdvanceTodos === true,
      sendInput,
    });
    this.agentHooks = new AgentResponseHooks({
      ...core,
      lifecycle: this.lifecycle,
      hostId: options.hostId,
      sendInput,
    });
    // Seed the mutable harness config from the initial opts (Task 3).
    if (options.harnessConfig) {
      this.harnessConfig = { ...options.harnessConfig };
    }
    this.startup = new Startup({
      ...core,
      hostId: options.hostId,
      chatLog: this.chatLog,
      liveChats: this.liveChats,
      durableTurns: options.durableTurns,
      recordOnly: options.recordOnly,
      owed: this.owed,
      pending: this.pending,
      turnControl: this.turnControl,
      pumping: this.pumping,
      runs: this.runs,
      permissionMode: this.permissionMode,
      snooze: this.snooze,
      wake: this.wake,
      watch: this.watch,
      goals: this.goals,
      hostFacts: this.hostFacts,
      refusals: this.refusals,
      readHistory: (req) => this.readHistory(req),
    });
    this.runLoopHost = {
      ...core,
      turnControl: this.turnControl,
      parks: this.parks,
      permissions: this.permissions,
      turnOrigins: this.turnOrigins,
      lifecycle: this.lifecycle,
      todos: this.todos,
      agentHooks: this.agentHooks,
      goals: this.goals,
      delegates: this.delegates,
      browser: this.browser,
      failures: this.failures,
      durableTurns: options.durableTurns,
      limitStallGraceMs: options.limitStallGraceMs,
      checkAgentResponseHooks: options.checkAgentResponseHooks === true,
      handleEnvelope: (run, env) => this.handleEnvelope(run, env),
      forgetRun: (chatId) => this.forgetRun(chatId),
      closeTurnInHistory: (run, end) => this.closeTurnInHistory(run, end),
      persistPendingTurn: (chatId) => this.persistPendingTurn(chatId),
      finalisePartialReply: (run) => this.finalisePartialReply(run),
      stampTurnSummary: (run) => this.stampTurnSummary(run),
      maybeGenerateTitle: (chatId, prompt) => this.maybeGenerateTitle(chatId, prompt),
    };
    this.sdkOptionsHost = {
      ...core,
      mcpServerFor: (chatId, model) => this.mcpServerFor(chatId, model),
      harness: () => this.harnessConfig,
      extraMcpServers: (folder) =>
        this.shareMcp(
          [...this.opts.discoverMcpServers(folder), ...(this.harnessConfig.mcpServers ?? [])],
          folder,
        ),
      disabledTools: (chatId, chatOff) =>
        this.delegates.disabledTools(chatId, this.effectiveDisabledTools(chatOff)),
      durableTurnFor: (chatId, harness, localId) => this.durableTurnFor(chatId, harness, localId),
      appendedPromptFor: (chatId) => this.appendedPromptFor(chatId),
      requestPermission: (chatId, ask) =>
        this.permissions.request(
          chatId,
          ask.tool,
          ask.args,
          ask.description,
          undefined,
          ask.decisionReason,
        ),
      pullQueued: (chatId) => this.opts.pullQueued?.(chatId),
      takeQueued: (event, deliver) => this.sendInput({ ...chatInputToSendOptions(event), deliver }),
    };
  }

  private readonly runLoopHost: RunLoopHost;
  private readonly sdkOptionsHost: SdkOptionsHost;

  /** The run is over: it is no longer in flight, and no longer owed. */
  private forgetRun(chatId: string): void {
    this.runs.delete(chatId);
    this.runningTurn.delete(chatId);
  }

  /** The patch tools server for one chat's (or side branch's) turn. */
  private mcpServerFor(chatId: string, model: string | undefined, branchId?: string) {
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
  private readonly failures: FailureHandler;
  readonly accounts = new AccountRoute();
  readonly delegates: Delegates;
  readonly branches: BranchGraph;
  readonly specialThread: SpecialThread;
  private readonly wake: WakeScheduler;
  private readonly watch: WatchScheduler;
  private readonly pending = new PendingWork({
    watchCount: (chatId) => this.watch.count(chatId),
    peekWake: (chatId) => this.wake.peek(chatId),
    hasRunningDelegates: (chatId) => this.delegates.running(chatId).length > 0,
    owed: {
      isOwed: (chatId) => this.owed.isOwed(chatId),
      isInterrupted: (chatId) => this.owed.isInterrupted(chatId),
      retrying: (chatId) => this.owed.retrying(chatId),
    },
    turnRunning: (chatId) => this.turnControl.isRunning(chatId),
    activity: (chatId) => this.aggregateActivity(chatId),
    hasGoal: (chatId) => (this.chatState.get(chatId)?.goal ?? null) !== null,
    busy: (chatId) => this.pumping.has(chatId),
    goalWorkArmed: (chatId) => this.goals.workArmed(chatId),
  });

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
  private readonly repeatFailures = new RepeatFailureGuard();

  /** Settings → Chats: which automatic AI jobs run at all (spec/02 § Automatic AI jobs). */
  private autoJobs: AutoJobSettings = { ...DEFAULT_AUTO_JOBS };

  /** Settings → Chats: which automatic AI jobs run; takes effect on the next one. */
  setAutoJobs(jobs: AutoJobSettings): void {
    this.autoJobs = jobs;
  }

  /** Per-host harness config (Task 3). Updated via `setHarnessConfig`. */
  private harnessConfig: NonNullable<HostOptions['harnessConfig']> = {};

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
  setHarnessConfig(config: NonNullable<HostOptions['harnessConfig']>): void {
    this.harnessConfig = config;
  }

  /** Chats whose turn is held until the host is fully awake, and since when. */
  private readonly waitingForWakeSince = new Map<string, number>();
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
      this.flushHistory();
    } catch (err) {
      this.opts.logger.error({ err }, 'shutdown: history log flush failed');
    }
  }

  readonly startup: Startup;
  private readonly liveChats: LiveChats;

  /** The chat's last turn was cut off with its machine: the inline line says where it stopped (spec/12 § Continue). */
  private recordInterruption(chatId: string): void {
    this.events.notice(chatId, RESTART_INTERRUPTION_MARKER);
  }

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
      meta.activeBranchId ?? this.events.branchIdFor(chatId),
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

  /** The machine has just woken: re-arm pending self-wakes from the wall clock. */
  wakesAfterSleep(): void {
    this.wake.afterSleep();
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
        this.events.backgroundFailure(chatId, 'spawn-prompt run failed', err),
      );
    }

    return chatId;
  }

  /** `chat.spawned` for a chat this host just made (or just made independent of its parent). */
  private emitSpawned(chatId: string, parentChatId?: string): void {
    const state = this.chatState.get(chatId)!;
    const parentName =
      parentChatId === undefined ? undefined : this.chatState.get(parentChatId)?.name;
    this.events.emit({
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
  private changeChat(
    chatId: string,
    change: (state: ChatState, now: number) => Partial<ChatMeta> | null,
    o: { touch?: boolean; emit?: boolean } = {},
  ): boolean {
    const state = this.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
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
    const targetBranchId =
      req.branchId ?? meta.activeBranchId ?? this.events.branchIdFor(req.chatId);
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

  /** Fork turns the host sent back to the server's queue, not yet started: their branch is already the active one. */
  private readonly forkWaiting = new Set<string>();
  private readonly refusals: TurnRefusals;
  /**
   * What runs after the current turn without the server: the turn this host itself owes
   * (a failover re-run, a retry), and a message for a subagent, which the server never sees.
   */
  private readonly owedNext = new Map<string, TurnRequest[]>();
  /** Chats that sent a turn back while their pump ran: the facts are stated again as it ends, which is what frees the queue. */
  private readonly sentBack = new Set<string>();

  /**
   * A turn reaching a host that cannot start it now goes back to the server's
   * queue, which holds the one list of what waits (spec/04 § Message queueing);
   * it comes again when the chat is free. Decided before anything of the turn is
   * taken — no reminder used, nothing acknowledged — so it arrives whole.
   * Says whether it went back, and whether it also answered a question that must
   * now be stopped.
   */
  private sendBackIfBusy(req: SendInputOptions): false | 'sent' | 'and-stop' {
    if (req.own === true || req.deliver !== undefined) return false;
    const { chatId } = req;
    // A subagent is the host's own: the server holds nothing for it.
    if (this.delegates.isDelegate(chatId)) return false;
    // A message for another branch runs on that branch's own pump.
    if (req.branchId !== undefined) {
      const meta = this.opts.metaStore.read(chatId);
      if (req.branchId !== (meta?.activeBranchId ?? this.events.branchIdFor(chatId))) return false;
    }
    // spec/02 § Questions are not approvals — a message sent while the agent's own
    // question is on screen IS the answer, and one sent while a browser hand-off
    // is open cancels the hand-off: cancel what the turn is parked on rather than
    // park behind it. Only a person's message does that: a wake, a job, a hook or
    // a goal resubmit says nothing about it.
    const target = this.events.branchIdFor(chatId);
    const activeBranchId = this.opts.metaStore.read(chatId)?.activeBranchId ?? target;
    const cancelled = isPersonsMessage(req)
      ? this.turnControl.releaseForMessage(
          chatId,
          // A message to one branch must not cancel what another is parked on.
          (b) => (b.branchId ?? activeBranchId) === target,
        )
      : 0;
    const busy =
      this.pumping.has(chatId) ||
      this.owed.parkedOnCredit(chatId) ||
      this.startup.awaitingRecovery.has(chatId);
    if (!busy) return false;
    // A duplicate of a turn already taken is answered below, not sent back.
    if (this.seenLocalIdsOf(chatId).has(req.localId)) return false;
    if (req.fork) this.forkWaiting.add(chatId);
    this.sentBack.add(chatId);
    this.opts.emit({
      type: 'host.queue_input',
      hostId: this.opts.hostId,
      event: sendOptionsToChatInput(req),
    });
    this.noteInputAccepted(chatId, req.localId);
    return cancelled > 0 ? 'and-stop' : 'sent';
  }

  /**
   * Every localId the chat holds a turn under: the ones in its history log and the
   * ones it owes (accepted, not yet drawn into the log), read once from disk so
   * the answer survives a restart.
   */
  private seenLocalIdsOf(chatId: string): Set<string> {
    let seen = this.seenLocalIds.get(chatId);
    if (!seen) {
      seen = new Set([
        ...this.chatLog.localIds(chatId),
        ...[this.opts.metaStore.read(chatId)?.pendingTurn?.localId].flatMap((id) =>
          id === undefined ? [] : [id],
        ),
      ]);
      this.seenLocalIds.set(chatId, seen);
    }
    return seen;
  }

  private promptHost(req: SendInputOptions): PromptHost {
    return {
      now: () => this.opts.now(),
      rewrite: () => this.opts.preprocessInput?.(req),
      recordGoalReminder: (chatId, at) =>
        this.opts.metaStore.update(chatId, (m) => ({ ...m, goalReminderLastAt: at })),
      consumeSendBacks: (chatId) =>
        this.branches.consumeSendBacks(
          chatId,
          this.opts.metaStore.read(chatId)?.activeBranchId ?? this.events.branchIdFor(chatId),
        ),
      consumeVoice: (chatId) => this.voice.consume(chatId),
      consumeDocumentDiffs: (chatId) => this.docs.consumeDiffs(chatId),
      consumeDocumentComments: (chatId) => this.docs.consumeComments(chatId),
      directCallNote: (chatId) => this.opts.directCallNote?.(chatId),
      attachmentPath: (chatId, att) => this.attachments.resolvePath(chatId, att),
    };
  }

  async sendInput(req: SendInputOptions): Promise<void> {
    const state = this.chatState.get(req.chatId);
    if (!state) throw new ChatNotFoundError(req.chatId);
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
    const sentBack = this.sendBackIfBusy(req);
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
      const activeBranchId = meta?.activeBranchId ?? this.events.branchIdFor(req.chatId);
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

    const seen = this.seenLocalIdsOf(req.chatId);
    // The host's own send of a turn it owes goes through under the id it already
    // holds; it only ever meets a runner that has the turn already.
    if (req.own === true && this.runningTurn.get(req.chatId)?.localId === req.localId) {
      this.opts.logger.info(
        { chatId: req.chatId, localId: req.localId },
        'owed turn already running: not run a second time',
      );
      return;
    }
    if (req.own !== true && seen.has(req.localId)) {
      // spec/12 § Guaranteed input delivery — any repeat of an id the host holds
      // (in the log or in what it owes) is a REDELIVERY: the surface's retry, a
      // reconnect flush, the server's re-send after a restart. Re-emit the ack so
      // the sender retires it, and never run it again.
      this.events.emit({ type: 'chat.input_ack', chatId: req.chatId, localId: req.localId });
      this.noteInputAccepted(req.chatId, req.localId);
      this.opts.logger.info(
        { chatId: req.chatId, localId: req.localId },
        'duplicate localId, re-acked without re-running',
      );
      return;
    }
    seen.add(req.localId);
    // spec/14 § Sidebar ordering — a person's message moves the chat's row at accept time, not when
    // it is dequeued.
    if (req.fromUser === true) {
      // A person's new message is a new try: it gets the whole retry ladder, not
      // what is left of the previous message's.
      this.parks.newTry(req.chatId);
      state.lastUserActivity = this.opts.now();
      this.opts.metaStore.update(req.chatId, (m) => ({
        ...m,
        lastUserActivity: state.lastUserActivity,
      }));
    }
    // The surface's live per-chat OFF set applies to this turn and any queued behind it; a turn
    // with none clears it.
    state.disabledTools = req.disabledTools;
    // spec/12 § Guaranteed input delivery — positive receipt on accept, before any output. The
    // facts go first so the server never reads the chat idle between the ack and the turn.
    if (!this.pumping.has(req.chatId)) this.owed.accept(req.chatId);
    this.hostFacts.emit(req.chatId);
    this.events.emit({ type: 'chat.input_ack', chatId: req.chatId, localId: req.localId });
    this.noteInputAccepted(req.chatId, req.localId);

    // The status summary describes the turn that just SETTLED; a new message makes it stale. A
    // DECLARED status is cleared only here: a machine turn is not evidence anyone saw it.
    if (req.origin !== 'machine') this.lifecycle.userTurnAccepted(req.chatId, state);
    // spec/09 — the previous turn's closing text is stale once a new message is accepted. No frame of
    // its own: the frame that starts the turn carries the cleared value.
    state.turnSummary = null;
    if (
      (state.statusSummary !== null || state.statusKind !== null) &&
      state.declaredStatus === null
    ) {
      state.statusSummary = null;
      state.statusKind = null;
      this.emitState(req.chatId);
    }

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
    await this.untilAccepted(req.chatId, req.localId, () => this.sendInput(req));
  }

  /**
   * Run `start` (a call that sends a message and runs its turn: `sendInput`, an
   * edit, a side thread) and resolve once the host has accepted `localId`, or the
   * call ends first (a refusal). The turn goes on afterwards.
   */
  async untilAccepted(chatId: string, localId: string, start: () => Promise<void>): Promise<void> {
    const key = `${chatId}\u0000${localId}`;
    let accept!: () => void;
    const accepted = new Promise<void>((resolve) => (accept = resolve));
    this.inputAcceptWaiters.set(key, accept);
    const run = start();
    // After acceptance a failed run is the chat's own error; it must not also
    // surface as an unhandled rejection here.
    run.catch((err: unknown) => {
      this.opts.logger.warn(
        { chatId, err: err instanceof Error ? err.message : String(err) },
        'untilAccepted: the turn it started failed',
      );
    });
    try {
      await Promise.race([accepted, run]);
    } finally {
      this.inputAcceptWaiters.delete(key);
    }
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
  private durableTurnFor(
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
      this.hostFacts.emit(chatId, this.sentBack.delete(chatId));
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
      this.emitNotes(chatId, extractNotes(message));
      // Same as the turn-opening message: lift the `[Attachments]` block into
      // structured refs so the bubble shows the image, not the raw path text.
      const [hydrated] = this.attachments.hydrateReplay(chatId, [
        {
          type: 'chat.message',
          chatId,
          role: 'user',
          content,
          seq: this.events.nextSeq(chatId),
          createdAt: this.opts.now(),
          localId,
          midTurn: true,
        },
      ]);
      this.events.emit(hydrated as ChatMessageEvent);
    }
    if (!drawn) {
      this.events.emit({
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
  private persistPendingTurn(chatId: string): void {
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
  private stopRepeatingChat(chatId: string, loop: RepeatTrip): void {
    this.opts.logger.error(
      { chatId, ...loop },
      'agent repeated the same failing tool call; stopping',
    );
    this.events.emit({
      type: 'notify',
      chatId,
      message: `Stopped: the agent ran the same failing ${loop.tool} call ${loop.count} times (${loop.summary})`,
      priority: 'urgent',
    });
    void this.stopChat(chatId, 'other').catch((err: unknown) =>
      this.events.backgroundFailure(chatId, 'stopping a repeating chat failed', err),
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

  /** Stopping a chat stops all its branches: every other branch's own pump, queue and all. */
  private stopSideBranches(chatId: string): void {
    const meta = this.opts.metaStore.read(chatId);
    for (const b of meta?.branches ?? []) {
      if (b.branchId === meta?.activeBranchId) continue;
      const queued = this.sideBranchQueues.get(this.branchKey(chatId, b.branchId))?.splice(0) ?? [];
      for (const item of queued) {
        this.events.emit({
          type: 'chat.dequeued',
          chatId,
          localId: item.localId,
          reason: 'cancelled',
        });
      }
      this.stopBranch(chatId, b.branchId, 'other');
    }
  }

  /**
   * Finalise a reply that was still streaming when its turn ended (stopped or
   * failed) as a durable `chat.message` at the seq its deltas reserved, so the
   * partial output stays in the chat and in replay. No-op when nothing streamed.
   */
  private finalisePartialReply(run: TurnRun): void {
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
    this.events.emit(stopped);
  }

  // -------------------------------------------------------------------------
  // Parallel branches (spec/04 § Branching): a side branch never becomes
  // `activeBranchId`, so it runs on this smaller independent pump (own queue,
  // abort controller and session) beside the active branch. It has no retry
  // ladder, compaction or provider switching, and its content is persisted to
  // its own track but not broadcast live; only `chat.state` and branch-tagged
  // permission requests reach surfaces.

  private branchKey(chatId: string, branchId: string): string {
    return `${chatId}::${branchId}`;
  }

  /** A side branch's queued messages, keyed by `branchKey`. */
  private readonly sideBranchQueues = new Map<
    string,
    Array<{ message: string; localId: string }>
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
    const graph = this.branches.graph(req.chatId);
    const branch = graph.branches.find((b) => b.branchId === req.branchId);
    if (!branch) {
      throw new Error(`sendToBranch: chat ${req.chatId} has no branch ${req.branchId}`);
    }
    this.events.emit({ type: 'chat.input_ack', chatId: req.chatId, localId: req.localId });
    const key = this.branchKey(req.chatId, req.branchId);
    if (this.branches.isRunning(req.chatId, req.branchId)) {
      const queue = this.sideBranchQueues.get(key) ?? [];
      queue.push({ message: req.message, localId: req.localId });
      this.sideBranchQueues.set(key, queue);
      this.events.emit({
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
    this.branches.setRunning(chatId, branchId, true);
    this.emitState(chatId);
    // spec/14 § Side threads panel — the tab's status dot reads this branch's
    // own `running`, not just the chat's aggregate activity.
    this.branches.emit(chatId);
    try {
      await this.runBranchQuery(chatId, branchId, firstMessage, localId, fork);
      for (;;) {
        const next = this.sideBranchQueues.get(key)?.shift();
        if (!next) break;
        this.events.emit({
          type: 'chat.dequeued',
          chatId,
          localId: next.localId,
          reason: 'running',
        });
        await this.runBranchQuery(chatId, branchId, next.message, next.localId);
      }
    } finally {
      this.branches.setRunning(chatId, branchId, false);
      this.sideBranchQueues.delete(key);
      this.emitState(chatId);
      this.branches.emit(chatId);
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
    this.events.emit({
      type: 'chat.error',
      chatId,
      error: { code: refused.code, message: refused.message },
      seq: OUT_OF_BAND_SEQ,
    });
    this.opts.logger.warn({ chatId, capability }, `refused: provider lacks ${capability}`);
    return true;
  }

  /** Stop a specific branch's running turn, or no-op if it has none. */
  stopBranch(chatId: string, branchId: string, by: StopActor): void {
    this.turnControl.end(chatId, statedEndOf(by), branchId);
  }

  /**
   * Stop EVERY branch of this chat (spec/04 § Branching — "Archiving/stopping
   * the chat stops all its branches"). The active branch goes through the
   * ordinary `stopChat`; every other branch through `stopBranch`.
   */
  async stopAllBranches(chatId: string, by: StopActor): Promise<void> {
    // Side branches are aborted first: `stopChat` waits for the active turn to
    // wind down, and a side turn must not keep running meanwhile (or for ever,
    // if that wait throws).
    const meta = this.opts.metaStore.read(chatId);
    for (const b of meta?.branches ?? []) {
      if (b.branchId !== meta?.activeBranchId) this.stopBranch(chatId, b.branchId, by);
    }
    await this.stopChat(chatId, by);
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
    const state = this.chatState.get(chatId);
    if (!state) return;
    this.branches.noteFirstMessage(chatId, branchId, prompt);

    const abortController = new AbortController();
    this.turnControl.begin(chatId, abortController, branchId);

    const oauth = await this.resolveOAuth(state.model);
    if (abortController.signal.aborted) {
      this.turnControl.settle(chatId, 'completed', branchId);
      return;
    }
    if (!oauth.ok) {
      this.turnControl.abandon(chatId, branchId);
      this.events.emit({
        type: 'host.unauthenticated',
        hostId: this.opts.hostId,
        backendId: harnessTraitsForModel(state.model).backendId,
        reason: oauth.reason,
      });
      return;
    }

    const turnId = randomUUID();
    this.turnControl.bindTurn(chatId, turnId, branchId);
    const reminder = this.branches.consumeSendBacks(chatId, branchId);
    const composedPrompt = reminder + prompt;
    const userContent = persistedUserContent(composedPrompt) ?? '';
    this.emitNotes(chatId, extractNotes(composedPrompt));
    const userSeq = this.events.nextSeq(chatId);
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
    const sideIds = this.branches.userTurnIds(chatId, sideResumeId, fork !== undefined);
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
      this.turnControl.abandon(chatId, branchId);
      this.opts.logger.error(
        { chatId, branchId, err },
        'side branch: could not record its user turn',
      );
      return;
    }

    const mcpServer = this.mcpServerFor(chatId, state.model, branchId);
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
      permissionMode: this.permissionMode.of(chatId),
      disabledTools: this.effectiveDisabledTools(state.disabledTools),
      onReapRefused: (message: string) => this.announceReapRefused(chatId, message),
      onPermissionRequest: (req: {
        tool: string;
        args: Record<string, unknown>;
        description?: string;
        decisionReason?: string;
      }) =>
        this.permissions.request(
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
    let naturalEnd: 'completed' | 'failed' = 'completed';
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
    } catch (err) {
      naturalEnd = 'failed';
      this.opts.logger.error({ chatId, branchId, err }, 'side branch turn failed');
    }
    const end = this.turnControl.settle(chatId, naturalEnd, branchId);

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
      this.chatLog.append(
        chatId,
        {
          k: 'turn.end',
          outcome: outcomeOfEnd(end.cause),
          ...stoppedByField(loggedStoppedBy(end)),
        },
        { branchId, sync: true },
        turnId,
      );
    } catch (err) {
      this.opts.logger.error({ chatId, branchId, err }, 'side branch: could not close its turn');
    }
    this.emitState(chatId);
    try {
      this.events.mirrorSeq(chatId);
    } catch (err) {
      this.opts.logger.error(
        { chatId, branchId, err },
        'could not mirror seq to meta after a side branch turn',
      );
    }
    if (!this.runs.has(chatId) && !this.turnControl.sideTurnRunning(chatId)) {
      this.browser.closeForChat(chatId);
    }
    if (branch && !branch.name) this.branches.generateName(chatId, branchId, prompt);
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
   * `permissions.raise` the active branch uses, branch-tagged.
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
      this.permissions.raise(chatId, env.permission, branchId);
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
    switch (env.type) {
      case 'tool_use':
        if (env.tool) {
          append({
            type: 'chat.tool_call',
            chatId,
            tool: env.tool.name,
            args: env.tool.args,
            callId: env.tool.callId,
            seq: this.events.nextSeq(chatId),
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
            seq: this.events.nextSeq(chatId),
          });
        }
        break;
      case 'assistant':
      case 'user':
      case 'system':
        if (env.content) {
          if (env.type === 'assistant')
            this.branches.noteReply(chatId, branchId, env.content, false);
          const seq = this.events.nextSeq(chatId);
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
          this.branches.noteReply(chatId, branchId, env.content, true);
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

  /**
   * Record each note a turn carries as its own `chat.note` entry (spec/04 §
   * Notes to the agent), ahead of the message it went with. The text is what
   * the model was sent, unaltered. Each is registered under its canonical seq
   * so a later replay of the provider transcript lands on the same one.
   */
  private emitNotes(chatId: string, notes: NoteItem[], ctx?: EmitContext): void {
    for (const note of notes) {
      const ev: ChatNoteEvent = {
        type: 'chat.note',
        chatId,
        label: note.label,
        text: note.text,
        seq: this.events.nextSeq(chatId, ctx),
        createdAt: this.opts.now(),
      };
      this.events.emit(ev, { ctx });
    }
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
    if (this.branches.anyRunning(chatId) && rank.running > rank[best]) best = 'running';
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

  private patchHome(): string {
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
  private async runQuery(req: TurnRequest): Promise<boolean> {
    const { chatId } = req;
    const run = new TurnRun(req, this.events);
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
      this.forgetRun(chatId);
      this.persistPendingTurn(chatId);
      const turnOpen = this.chatLog.currentTurnId(chatId) !== undefined;
      const message = `The turn could not be started: ${reason}`;
      this.refusals.fail(chatId, 'sdk_error', message);
      if (turnOpen) {
        run.error = { code: 'sdk_error', message };
        this.closeTurnInHistory(run, end);
      }
      this.delegates.onTurnSettled(chatId);
      // Still thrown: the pump ends here and settles whatever was queued behind
      // this turn (`runTurnsFrom`), as it does for any turn that throws.
      throw err;
    }
  }

  private async runQueryFrom(run: TurnRun): Promise<boolean> {
    const { req, chatId, fork, localId } = run;
    const { origin, retryOfSeq, jobTrigger, hookTrigger, goalTrigger } = req;
    const deliverDrawn = this.owed.takeDrawn(chatId, localId);
    run.anchorSeq = deliverDrawn ?? retryOfSeq;
    /* v8 ignore next 3 -- defensive invariant only: every path into runQuery (runTurnsFrom / drainQueue) is serialized behind the synchronous `pumping` add/check with no `await` in between, so a second runQuery for the same chatId can never observe an existing aborter. Unreachable via the public API. */
    if (this.turnControl.isRunning(chatId)) {
      throw new Error(`runQuery: chat ${chatId} is already running`);
    }
    const state = this.chatState.get(chatId);
    if (!state) throw new Error(`runQuery: unknown chatId ${chatId}`);
    // A settled child that runs again is running again, whatever restarted it.
    this.delegates.rearm(chatId);

    // A chat on Patch's retired local-model loop keeps its history but cannot
    // continue (spec/02 § Provider adapters): say so, never run it elsewhere.
    const retired = retiredModelNotice(state.model);
    if (retired) {
      return this.refusals.refuse(
        chatId,
        { code: 'model_retired', message: retired.message },
        false,
      );
    }
    this.delegates.onTurnStarting(chatId);

    // The first user message's one-line snippet is the chat's durable `preview`: it labels
    // otherwise-unnamed sidebar rows (archived ones carry no live timeline). Captured once.
    if (state.preview === null) {
      const snippet = makePreviewSnippet(run.prompt);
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

    // Fire-and-forget and before the turn runs, so a long first turn never delays the title.
    this.maybeGenerateTitle(chatId, run.prompt);

    // The Manager's session carries a bounded window; past it a fresh one starts, with the recent conversation as a note (spec/06).
    if (chatId === SPECIAL_THREAD_IDS.manager && !fork) {
      run.prompt = this.specialThread.beforeTurn(chatId) + run.prompt;
      // A fresh Manager session knows every open chat; a roster that cannot be read fails the turn.
      if (!state.sessionId && this.opts.openChatsRoster) {
        run.prompt = noteBlock('Open chats', await this.opts.openChatsRoster()) + run.prompt;
      }
    }

    // A chat restored from disk resumes; one created live this process is on its first turn.
    const isResume = this.startup.hydratedFromDisk.has(chatId);

    // A chat hydrated after its folder was deleted must not hand the SDK a bad cwd (spec/04 ## Resume).
    if (!existsSync(state.folder) || !statSync(state.folder).isDirectory()) {
      this.refusals.fail(chatId, 'folder_missing', `chat folder no longer exists: ${state.folder}`);
      return false;
    }

    // A turn cut off before its fork ran would write to an inactive track; a queued fork is the one legitimate difference.
    if (fork) this.forkWaiting.delete(chatId);
    if (!fork) {
      const activeBranch = this.opts.metaStore.read(chatId)?.activeBranchId;
      const writingTo = this.events.branchIdFor(chatId);
      const forkQueued = this.forkWaiting.has(chatId);
      const meta = this.opts.metaStore.read(chatId);
      const activeEntry = meta?.branches?.find((b) => b.branchId === activeBranch);
      const writingEntry = meta?.branches?.find((b) => b.branchId === writingTo);
      // A fork cut off before it ran leaves an active track nothing can land on: abandon it, or every later message is refused.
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
        this.branches.emit(chatId);
        this.emitState(chatId);
      } else if (activeBranch !== undefined && activeBranch !== writingTo && !forkQueued) {
        this.refusals.fail(
          chatId,
          'sdk_error',
          `history would be written to track ${writingTo} but the chat's active track is ${activeBranch}; refusing to write to an inactive track`,
        );
        return false;
      }
    }

    // The real SDK's `query({ resume })` hangs on a resume id with no transcript: start fresh instead (spec/04 ## Resume).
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
      this.specialThread.retireSession(chatId, { why: 'its session is no longer on this host' });
    }

    // Held before the first await, so a stop issued before the SDK call still finds the turn.
    this.turnControl.begin(chatId, run.abort, req.track?.branchId, run);
    run.starting = true;

    // macOS holds the first read of ~/Documents, ~/Desktop and ~/Downloads until the user answers a privacy prompt: say so now.
    const folderAdvice =
      process.platform === 'darwin' ? await checkChatFolderAccess(state.folder) : null;
    if (folderAdvice !== null && !run.abort.signal.aborted) {
      this.turnControl.abandon(chatId);
      this.refusals.fail(chatId, 'sdk_error', folderAdvice);
      return false;
    }

    // A dark wake would kill the turn when the host sleeps again: wait before reading the credential.
    if (this.opts.sleepWatch?.isFullyAwake() === false) {
      await this.holdUntilFullyAwake(chatId, this.opts.sleepWatch, run.abort.signal);
    }

    // OAuth gate (spec/10-auth.md): refresh the credential before the query. None is a refusal, never an API-key fallback,
    // and the chat stays idle, not errored.
    const credential = await this.resolveOAuth(state.model, {
      chatId,
      ...(state.preferredAccountId !== undefined
        ? { preferredAccountId: state.preferredAccountId }
        : {}),
      // The key the live session sits on: moving off it throws the session away.
      ...(state.sessionId !== undefined && state.sessionAccountId !== undefined
        ? { sessionAccountId: state.sessionAccountId }
        : {}),
      ...(this.accounts.runsOnAnyAccount(chatId) ? { anyAccount: true } : {}),
    });
    // An account at a cap Patch enforces starts no turn; it meets the limit below as if the provider had refused it.
    const refusedAtLimit =
      !credential.ok && credential.limit !== undefined
        ? { ...credential.limit, reason: credential.reason }
        : undefined;
    const oauth: OAuthCheckResult =
      refusedAtLimit !== undefined
        ? { ok: true, accessToken: '', accountId: refusedAtLimit.accountId }
        : credential;
    // The key this turn spends, so a failure can name it. Never persisted.
    if (oauth.ok) {
      const previous = this.accounts.ranOn.get(chatId);
      // A reattached turn still runs on the account it started on.
      const carriedOn =
        localId !== undefined && this.opts.durableTurns
          ? survivingTurn(this.opts.durableTurns, chatId, localId)?.accountId
          : undefined;
      this.accounts.setRanOn(chatId, carriedOn ?? oauth.accountId);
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
    // A stop during OAuth resolution is a clean user stop, not an auth failure.
    if (run.abort.signal.aborted) {
      this.turnControl.abandon(chatId);
      return this.refusals.idle(chatId);
    }
    if (!oauth.ok && oauth.code !== undefined) {
      // Not a sign-in problem: said in the chat in the refusal's words.
      this.turnControl.abandon(chatId);
      this.opts.logger.warn({ chatId, reason: oauth.reason }, 'runQuery refused');
      return this.refusals.refuse(chatId, { code: oauth.code, message: oauth.reason });
    }
    if (!oauth.ok) {
      this.turnControl.abandon(chatId);
      this.events.emit({
        type: 'host.unauthenticated',
        hostId: this.opts.hostId,
        backendId: harnessTraitsForModel(state.model).backendId,
        reason: oauth.reason,
      });
      this.opts.logger.error(
        { chatId, reason: oauth.reason },
        'runQuery refused: no credential for this provider (NO API-key fallback)',
      );
      // Said in the chat too: `host.unauthenticated` reaches Settings, and a vanished turn reads as a broken app.
      const traits = harnessTraitsForModel(state.model);
      return this.refusals.refuse(chatId, {
        code: ChatErrorCode.parse(
          providerDescriptor(harnessOfModel(state.model)).loginRequiredCode,
        ),
        message: traits.signedOutMessage(this.opts.hostId, oauth.reason),
      });
    }

    // A session resumes across accounts (spec/10 § Limits); only the prompt cache is the old account's.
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

    // A new turn means the chat is back in play: no double retry.
    this.parks.disarm(chatId);

    // Left standing when the turn settles: the server acts on the running → idle edge and needs the turn that just ended (spec/09).
    this.turnOrigins.begin(chatId, req);
    // The closing text describes one settled turn: clear the previous turn's.
    state.turnSummary = null;
    // A silent turn leaves the previous reply at the end of the rolling window looking fresh.
    run.assistantSeqBefore = lastAssistantMessage(state)?.seq ?? -1;

    this.owed.clearInterrupted(chatId);
    this.chatState.setActivity(chatId, 'running');
    this.goals.turnStarted(chatId);
    this.emitState(chatId);
    this.snooze.resumeAfterAnswer(chatId);

    // Recorded before the SDK runs: from here the turn can be killed with no other trace, and this survives only a host that never finished it.
    this.owed.turnStarted(chatId);
    this.runningTurn.set(chatId, {
      message: run.prompt,
      ...(localId !== undefined ? { localId } : {}),
      ...(fork ? { fork: { throughNativeId: fork.throughNativeId } } : {}),
      // A restart re-sends it as what it was.
      ...(origin ? { origin } : {}),
      // An attempt that dies here is still an attempt at the original turn (spec/12).
      ...(run.anchorSeq !== undefined ? { retryOfSeq: run.anchorSeq } : {}),
      ...(jobTrigger ? { jobTrigger } : {}),
    });
    this.persistPendingTurn(chatId);

    // The user turn is a `chat.message` at its own canonical seq, emitted after every preflight gate: live and persisted numbering would
    // otherwise drift, and a reconnecting surface (`fromSeq` is exclusive, spec/12) is handed a reply it already rendered. A turn whose runner
    // survived a restart is still the log's open turn and writes no second start.
    const carriedTurn =
      localId !== undefined &&
      this.opts.durableTurns !== undefined &&
      survivingTurn(this.opts.durableTurns, chatId, localId) !== undefined
        ? this.chatLog.openTurns(chatId).at(-1)
        : undefined;
    const turnId = carriedTurn?.turnId ?? randomUUID();
    run.startedAt = this.opts.now();
    this.events.forgetBranch(chatId);
    // A turn opening a new track (fork/side thread) is that track's OWN inaugural turn: it belongs to
    // `activeBranchId`, never to `branchIdFor`'s session-matching fallback, which finds the PARENT's.
    run.branchId =
      req.track?.branchId ??
      (fork
        ? (this.opts.metaStore.read(chatId)?.activeBranchId ?? `${chatId}-b0`)
        : this.events.branchIdFor(chatId));
    this.chatLog.beginTurn(chatId, turnId);
    this.turnControl.bindTurn(chatId, turnId);
    try {
      if (carriedTurn === undefined)
        run.events.record({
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
      this.abandonTurnOnHistoryFailure(run, err);
      return false;
    }
    const userContent = persistedUserContent(run.prompt);
    // A retried provider switch delivers the message already in the log (spec/04 § Handoff budget); a reattached turn already has its bubble (spec/02).
    const reattachesDrawnTurn =
      retryOfSeq !== undefined &&
      localId !== undefined &&
      this.opts.durableTurns !== undefined &&
      survivingTurn(this.opts.durableTurns, chatId, localId) !== undefined;
    // Already drawn, never received: delivered now, recorded once.
    const deliversDrawnTurn = !reattachesDrawnTurn && deliverDrawn !== undefined;
    // A fork resumes the session its kept entry was written in; otherwise the chat's own, unless another provider made it.
    const ownSession =
      state.sessionId !== undefined &&
      harnessOfSessionId(state.sessionId) === this.harnessOf(chatId)
        ? state.sessionId
        : undefined;
    const turnResumeId =
      fork?.throughNativeId === null ? undefined : (fork?.fromSessionId ?? ownSession);
    const turnIds =
      reattachesDrawnTurn || deliversDrawnTurn
        ? undefined
        : this.branches.userTurnIds(chatId, turnResumeId, fork !== undefined);
    if (reattachesDrawnTurn) {
      run.userMessageSeq = retryOfSeq;
    } else if (deliversDrawnTurn) {
      run.userMessageSeq = deliverDrawn;
      if (localId !== undefined) this.opts.onDrawnTurnStarted?.(chatId, localId);
    } else if (userContent !== null) {
      this.emitNotes(chatId, extractNotes(run.prompt), run.ctx);
      const raw: ChatMessageEvent = {
        type: 'chat.message',
        chatId,
        role: 'user',
        content: userContent,
        seq: run.events.nextSeq(),
        createdAt: this.opts.now(),
        // Echoed so the surface reconciles its optimistic bubble.
        ...(localId !== undefined ? { localId } : {}),
        // A re-send names the bubble it belongs to (spec/12).
        ...(retryOfSeq !== undefined ? { retryOfSeq } : {}),
        ...(jobTrigger ? { jobTrigger } : {}),
        ...(hookTrigger ? { hookTrigger } : {}),
        ...(goalTrigger ? { goalTrigger } : {}),
        // Never 'user', which is the default (spec/09 § Whose turn it was).
        ...(origin === 'machine' ? { origin } : {}),
      };
      run.userMessageSeq = raw.seq;
      const [hydrated] = this.attachments.hydrateReplay(chatId, [raw]);
      if (turnIds) run.ref = turnIds.ref;
      try {
        run.events.emit(hydrated as ChatMessageEvent);
      } catch (err) {
        if (!(err instanceof HistoryWriteError)) throw err;
        this.abandonTurnOnHistoryFailure(run, err);
        return false;
      } finally {
        run.ref = undefined;
      }
      if (retryOfSeq === undefined) {
        // First attempt: the turn now has a bubble, so re-persist the crash marker with it or a restart draws a second one.
        run.anchorSeq = raw.seq;
        const running = this.runningTurn.get(chatId);
        if (running !== undefined) {
          this.runningTurn.set(chatId, { ...running, retryOfSeq: raw.seq });
          this.persistPendingTurn(chatId);
        }
      }
    }

    const permissionMode = this.permissionMode.forTurn(chatId, state.model, oauth.accessToken);
    const targetHarness = this.harnessOf(chatId);
    if (chatId === SPECIAL_THREAD_IDS.manager && !modelHasCapability(state.model, 'systemPrompt')) {
      this.specialThread.noteNotApplied(chatId, state.model);
    }
    // Patch never carries one provider's session into another's (spec/04 § Provider switches).
    const sessionHarness: HarnessId | undefined = harnessOfSessionId(state.sessionId);
    if (sessionHarness !== undefined && sessionHarness !== targetHarness && !fork) {
      this.specialThread.retireSession(chatId, { why: 'it was made by another provider' });
    }
    const resumeId: string | undefined =
      fork?.throughNativeId === null
        ? // Editing the FIRST message: the shared prefix is empty, so there is
          // nothing to resume. Resuming the parent would carry the original
          // message and everything after it into the new track.
          undefined
        : (fork?.fromSessionId ?? state.sessionId);
    const session = await this.readySession(chatId, targetHarness, resumeId);
    // Resume is a capability: refused, never replaced with a fresh session (spec/02 § Provider adapters).
    if (resumeId !== undefined && !modelHasCapability(state.model, 'resume')) {
      throw new CapabilityUnsupportedError(chatId, 'resume');
    }
    const sdkOpts = await buildSdkOptions(this.sdkOptionsHost, run, {
      state,
      oauth,
      session,
      resumeId,
      turnIds,
      permissionMode,
      harness: targetHarness,
    });
    // Observable on the live host (`lastQueryDiagnostics`, `patch doctor`): the restart-resume guarantee.
    this.lastQuery.set(chatId, {
      resumeSessionId: state.sessionId,
      at: this.opts.now(),
    });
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
      this.runLoopHost,
      run,
      () =>
        refusedAtLimit !== undefined
          ? refusedRun(refusedAtLimit)
          : this.opts.sdkBackend.run(sdkOpts),
      state.subagent !== undefined,
    );
    this.runs.set(chatId, loop);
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
  private maybeGenerateTitle(chatId: string, userPrompt: string): void {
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
  private stampTurnSummary(run: TurnRun): void {
    const state = this.chatState.get(run.chatId);
    if (!state) return;
    const reply = lastAssistantMessage(state);
    state.turnSummary =
      reply && reply.seq > run.assistantSeqBefore ? toTurnSummary(reply.content) : null;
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
    this.events.emit({
      type: 'chat.error',
      chatId,
      error: { code: 'held_message_expired', message: heldMessageExpiredText(hostName, text) },
      seq: this.events.nextSeq(chatId),
    });
  }

  /** One quiet system line saying the host was away; a chat this host does not hold gets nothing. */
  recordHostOfflineSpan(chatId: string, hostName: string, from: number, to: number): void {
    if (!this.chatState.get(chatId)) {
      this.opts.logger.warn({ chatId }, 'host offline span for a chat this host does not have');
      return;
    }
    this.events.notice(chatId, '', { hostOffline: { hostName, from, to } });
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
    this.events.emit({
      type: 'host.unauthenticated',
      hostId: this.opts.hostId,
      backendId: traits.backendId,
      reason: rejection.reason(rawMessage),
    });
    this.events.emit({
      type: 'chat.error',
      chatId,
      error: { code: rejection.code, message: rejection.message(this.opts.hostId) },
      seq: this.events.nextSeq(chatId),
      ...(userMessageSeq !== undefined ? { causeSeq: userMessageSeq } : {}),
    });
    this.opts.logger.error(
      { chatId, rawMessage, backendId: traits.backendId },
      "the provider rejected this host's credential; treating as unauthenticated (NO API-key fallback)",
    );
  }

  private handleEnvelope(run: TurnRun, env: SdkEnvelope): void {
    const { chatId } = run;
    // Model output: the provider accepted the turn, so a released chat behind
    // it in the resume line may start (`drainResumeBacklog`).
    if (
      env.type === 'assistant' ||
      env.type === 'assistant_delta' ||
      env.type === 'tool_use' ||
      env.type === 'result'
    ) {
      this.parks.admit(chatId);
    }
    // The harness's own id for this message rides on every history record the
    // envelope produces (`logEmitted`), and only for as long as it is handled.
    const sessionForRef = env.sessionId ?? this.chatState.get(chatId)?.sessionId;
    if (env.nativeId !== undefined && sessionForRef) {
      run.ref = {
        harness: this.harnessOf(chatId),
        sessionId: sessionForRef,
        id: env.nativeId,
      };
    }
    try {
      this.handleEnvelopeInner(run, env);
    } finally {
      run.ref = undefined;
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
  private emitSyntheticNotice(run: TurnRun, text: string, uuid: string | undefined): void {
    const { chatId } = run;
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
    run.events.notice(text, { synthetic: true });
  }

  private handleEnvelopeInner(run: TurnRun, env: SdkEnvelope): void {
    const { chatId } = run;
    if (env.sessionId) {
      const cur = this.chatState.get(chatId);
      if (cur && cur.sessionId !== env.sessionId) {
        // spec/04 § History — the chat moved onto a new harness session. Its
        // first, a fork's own, or one the harness rotated to on its own
        // (/clear, /compact).
        const { fork } = run;
        const previous = cur.sessionId;
        run.events.record(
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
        cur.sessionAccountId = this.accounts.ranOn.get(chatId);
        const sessionFromSeq =
          run.userMessageSeq ?? Math.max(0, this.chatLog.recordedHighWater(chatId));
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
          // `sessionId` mirrors the active branch's session, so one captured here belongs to whichever track is active: without this a fork
          // would never learn its own.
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

    // A `permission` envelope is recognised by its field, whatever `type` says (some callers omit the type), so the path is never skipped.
    if (env.permission) {
      this.permissions.raise(chatId, env.permission);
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
        this.parks.noteScopeReset(chatId, env.rateLimit.scope, env.rateLimit.window.resetsAt);
      }
    }

    // Claude Code landed this turn on `plan` itself (spec/02 § Permission mode's plan-mode exception): recorded as an ordinary mode change
    // rather than refused.
    if (env.permissionModeAutoDowngrade) {
      this.permissionMode.automatic(chatId, env.permissionModeAutoDowngrade.effective);
    }

    // Anything REAL this turn produced — genuine model output or a tool call.
    // Injected notices are neither, which is what makes "nothing real happened"
    // a usable signal about a turn that claims to have succeeded.
    if (env.type === 'tool_use' || isModelOutput(env.raw)) run.didSomething = true;

    // The model's thinking goes to the history log only; nothing renders it.
    if (env.thinking !== undefined) {
      run.events.record(
        { k: 'thinking', text: env.thinking },
        run.ref !== undefined ? { nativeRef: run.ref } : {},
      );
      return;
    }

    switch (env.type) {
      case 'assistant_delta': {
        // Live-only text for an in-flight reply. The first delta reserves the seq the final `chat.message` will carry; deltas go out as
        // transient `chat.message_delta` events (no seq, not replayed). Empty chunks never reserve one.
        if (!env.content || env.content.length === 0) return;
        let pending = run.pendingDelta;
        if (!pending) {
          pending = { seq: run.events.nextSeq(), text: '' };
          run.pendingDelta = pending;
          // The reply's record lands only when it finalises; hold its seq in
          // the history log now, so a restart mid-stream never reuses it.
          run.events.record({ k: 'seq.reserve' }, { seq: pending.seq });
        }
        pending.text += env.content;
        const ev: ChatMessageDeltaEvent = {
          type: 'chat.message_delta',
          chatId,
          messageSeq: pending.seq,
          delta: env.content,
        };
        run.events.emit(ev);
        return;
      }
      case 'assistant':
      case 'user':
      case 'system': {
        if (!env.content || env.content.length === 0) return;
        // A synthetic assistant message (`model: "<synthetic>"`, zero input tokens) is the CLI answering itself, e.g. "No response requested." after a turn
        // died on a usage limit. Shown as the reply, a turn that produced nothing looked like one that answered; it is re-emitted as a `system`
        // message flagged `synthetic` instead. A compaction notice arrives the same way and is exempted explicitly. `env.raw === undefined` is not
        // synthetic: it is a backend that carries no SDK message (the mock one), and dropping on an absent marker would delete every reply it produces.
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
          run.pendingDelta = undefined;
          this.emitSyntheticNotice(run, env.content, rawUuid(env.raw));
          return;
        }
        // A streamed reply finalises at the seq its deltas reserved: a new one would land after them and the surface would render the reply twice.
        const pending = env.type === 'assistant' ? run.pendingDelta : undefined;
        const seq = pending ? pending.seq : run.events.nextSeq();
        if (pending) run.pendingDelta = undefined;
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
        run.events.emit(ev);
        return;
      }
      case 'tool_use': {
        if (!env.tool) return;
        const seq = run.events.nextSeq();
        const ev: ChatToolCallEvent = {
          type: 'chat.tool_call',
          chatId,
          tool: env.tool.name,
          args: env.tool.args,
          callId: env.tool.callId,
          seq,
          startedAt: Date.now(),
        };
        run.events.emit(ev);
        this.goalJudge.noteToolCall(chatId, env.tool.callId, env.tool.args);
        run.toolsInFlight.set(env.tool.callId, this.opts.now());
        this.repeatFailures.onToolUse(chatId, env.tool.callId, env.tool.name, env.tool.args);
        this.hostFacts.emit(chatId);
        this.todos.mirrorWrite(chatId, env.tool.name, env.tool.args);
        // The agent's own `EnterPlanMode` is an immediate SDK mode change, not an approval like `ExitPlanMode`. Unrecorded, the composer would keep
        // showing the configured mode while the SDK gates every tool call. Stash the mode to restore only on a fresh entry.
        if (env.tool.name === 'EnterPlanMode') {
          const configured = this.permissionMode.of(chatId);
          if (configured !== 'plan' && !this.planModeRestore.has(chatId)) {
            this.planModeRestore.set(chatId, configured);
          }
          this.permissionMode.automatic(chatId, 'plan');
        }
        this.files.noteEditToolUse(
          chatId,
          env.tool.name,
          env.tool.callId,
          (env.tool.args ?? {}) as Record<string, unknown>,
        );
        return;
      }
      case 'tool_result': {
        if (!env.toolResult) return;
        // The matching `tool_use` named the path; consumed whether or not the call succeeded, so a failed edit leaves no stale entry. Broadcast only on
        // success: a failed Edit/Write/NotebookEdit never touched disk.
        run.toolsInFlight.delete(env.toolResult.callId);
        this.hostFacts.emit(chatId);
        this.goalJudge.noteToolResult(chatId, env.toolResult);
        this.files.noteEditToolResult(
          chatId,
          env.toolResult.name,
          env.toolResult.callId,
          env.toolResult.isError === true,
        );
        const seq = run.events.nextSeq();
        const ev: ChatToolResultEvent = {
          type: 'chat.tool_result',
          chatId,
          tool: env.toolResult.name,
          callId: env.toolResult.callId,
          // Passed through unflattened: a tool such as `Read` on an image returns content blocks with an inline image, which the web surface
          // detects to render an `<img>` (see `ChatToolResultEvent.result` in `packages/wire/src/events.ts`).
          result: env.toolResult.result,
          ...(env.toolResult.isError !== undefined ? { isError: env.toolResult.isError } : {}),
          seq,
        };
        run.events.emit(ev);
        const loop = this.repeatFailures.onToolResult(
          chatId,
          env.toolResult.callId,
          env.toolResult.isError === true,
        );
        if (loop !== undefined) this.stopRepeatingChat(chatId, loop);
        // The mirror of `EnterPlanMode`, hooked on the result: `ExitPlanMode` waits on the user's approval, so restoring on a denied result would
        // announce a mode change that did not happen. Nothing stashed is a no-op.
        if (env.toolResult.name === 'ExitPlanMode' && env.toolResult.isError !== true) {
          const restore = this.planModeRestore.get(chatId);
          if (restore !== undefined) {
            this.planModeRestore.delete(chatId);
            this.permissionMode.automatic(chatId, restore);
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
          this.emitCredentialRejected(chatId, message, run.userMessageSeq);
          return;
        }
        const seq = run.events.nextSeq();
        const ev: ChatErrorEvent = {
          type: 'chat.error',
          chatId,
          error: { code: 'sdk_error', message },
          seq,
          // Lets the surface attach this failure to the turn's own message
          // (spec/12) instead of a standalone error row.
          ...(run.userMessageSeq !== undefined ? { causeSeq: run.userMessageSeq } : {}),
        };
        run.events.emit(ev);
        return;
      }
      case 'permission':
        // Permission envelopes are routed by the `env.permission` field check
        // above (before this switch). A `type:'permission'` with no permission
        // payload is a no-op.
        return;
      case 'result': {
        // A turn that reports success having produced no model output and no tool call did nothing, whatever the reason; this catches the shape of
        // failures nobody has seen yet. A warn, not a failure: a false positive would kill legitimate work (a turn that only compacted, an older CLI).
        //
        // A WARN, not a failure. A false positive would kill legitimate work — a
        // turn that only compacted, an older CLI that reports no usage — and the
        // job here is to make an unknown failure visible, not to guess at it.
        const usage = resultUsage(env.raw);
        if (usage !== undefined) run.usage = usage;
        const { didSomething } = run;
        run.didSomething = false;
        if (!didSomething) {
          this.opts.logger.warn(
            { chatId, sessionId: env.sessionId ?? null },
            'turn settled having produced no model output and no tool call — it may have failed in a way patch does not recognise',
          );
        }
        return;
      }
      case 'provider_context': {
        // Claude Code's own attachment-shaped context. Collapsing to one row per `providerType` is a surface concern (`chatStore.ts`); the host emits every occurrence.
        if (!env.providerContext) return;
        const seq = run.events.nextSeq();
        const ev: ChatProviderContextEvent = {
          type: 'chat.provider_context',
          chatId,
          providerType: env.providerContext.providerType,
          label: env.providerContext.label,
          text: env.providerContext.text,
          seq,
        };
        run.events.emit(ev);
        return;
      }
    }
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
    const seq = this.events.nextSeq(chatId);
    this.events.emit({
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

  allocErrorSeq(chatId: string): number {
    return this.events.allocErrorSeq(chatId);
  }

  /**
   * Say, in the chat, that its Claude process group could not be reaped, so
   * what the turn started may still be running. Arrives after the turn has
   * ended, from a timer — a chat deleted in the meantime only gets the log.
   */
  private announceReapRefused(chatId: string, message: string): void {
    this.opts.logger.error({ chatId }, message);
    if (!this.chatState.has(chatId)) return;
    this.events.notice(
      chatId,
      `The host could not stop the processes this chat's last turn started ` +
        `(${message}). They may still be running on this host.`,
    );
  }

  flushHistory(): void {
    this.events.flush();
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
  private closeTurnInHistory(run: TurnRun, end: TurnEnd): void {
    const { chatId } = run;
    this.toolRuns.close(chatId);
    run.events.closeTurn(outcomeOfEnd(end.cause), run.error, loggedStoppedBy(end));
    // The chat's state once more, after the end: the last frame of a turn is read
    // against the status the end gave it, never against a turn still held open.
    if (run.policy.broadcast) this.emitState(chatId);
    this.opts.onTurnEnd?.(chatId, this.accounts.ranOn.get(chatId));
    try {
      this.events.mirrorSeq(chatId);
    } catch (err) {
      this.opts.logger.error({ chatId, err }, 'could not mirror seq to meta after a turn');
    }
  }

  /** A turn whose history append failed before its query started: undo what runQuery set up. */
  private abandonTurnOnHistoryFailure(run: TurnRun, err: HistoryWriteError): void {
    const { chatId } = run;
    const end = this.turnControl.settle(chatId, 'failed', run.track);
    this.runningTurn.delete(chatId);
    this.persistPendingTurn(chatId);
    this.reportHistoryFailure(chatId, err, undefined);
    run.error = { code: 'history_write_failed', message: err.message };
    this.closeTurnInHistory(run, end);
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
    this.events.emit(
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
    this.events.emit({
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `Switched from ${from} to ${to} — ${from} is out of credit`,
      seq: this.events.nextSeq(chatId),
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

  private emitState(chatId: string): void {
    if (!this.stopping) {
      this.snooze.observe(chatId);
    }
    this.stateEvent.observe(chatId);
    const ev = this.stateEvent.build(chatId);
    /* v8 ignore next -- defensive only: every caller fetches/mutates the same chat's state synchronously (no `await`) immediately before calling emitState, so chatState can never go missing out from under it via the public API. */
    if (!ev) return;
    // The facts first: whoever reads the chat's status on its state frame finds it current.
    this.hostFacts.emit(chatId);
    this.events.emit(ev);
  }

  /**
   * What a turn appends to the system prompt: the patch-tools guidance, then
   * on the Manager's turns only the Manager prompt, and for a subagent its reply note.
   */
  private appendedPromptFor(chatId: string): { toolsPrompt?: string } {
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

/** The provider session a side branch runs in, when it has one yet. */
function branch0SessionId(
  meta: { branches?: Array<{ branchId: string; sessionId?: string }> } | null | undefined,
  branchId: string,
): string | undefined {
  return meta?.branches?.find((b) => b.branchId === branchId)?.sessionId;
}
