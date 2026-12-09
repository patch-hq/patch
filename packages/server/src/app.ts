// Fastify app factory — exported separately from the listener so tests can
// `await build()` and call `app.inject()` without binding a port.

import { AcpLogins } from './acp-logins.js';
import { multipartByteRanges, parseByteRanges } from './byte-range.js';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve as resolvePath, sep } from 'node:path';
import { existsSync, readFileSync, createReadStream, statSync } from 'node:fs';
import Fastify, { type FastifyInstance, type FastifyError } from 'fastify';
import websocketPlugin from '@fastify/websocket';
import multipartPlugin from '@fastify/multipart';
import staticPlugin from '@fastify/static';
import rateLimitPlugin from '@fastify/rate-limit';
import helmetPlugin from '@fastify/helmet';
import { ulid } from 'ulid';
import type { Logger } from 'pino';
import {
  canonicalizeHostNames,
  DEFAULT_SHARED_SETTINGS,
  HOST_OUTBOX_EVENT_TYPES,
  isOutboxEvent,
  signInQuestion,
  VoiceEndCallRequestEvent,
  type NotifyEvent,
  type HealthzResponse,
  type WireEvent,
  CLOSE_SERVER_RESTARTING,
  restartingReason,
  heldMessageExpiredText,
  OUT_OF_BAND_SEQ,
  SPECIAL_THREAD_IDS,
  DEFAULT_RELAY_URL,
} from '@patch/wire';
import { verifySurfaceCredential, verifyDaemonKey } from '@patch/auth';
import { GIT_SHA, SERVER_SHA, VERSION } from './version.js';
import {
  buildVersionReport,
  desktopBuild,
  releaseRunFor,
  type ReleaseRun,
  readPublishedArtifact,
  readWebLayer,
} from './version-report.js';
import { UpdateControl } from './update-control.js';
import { isNewer } from './self-update.js';
import { readAvailableRelease, readMirrorState, releaseCheckProblem } from './release-mirror.js';
import { processLoopLag } from '@patch/wire/loop-lag';
import { Registry, UNREPORTED_HOST_TTL_MS } from './registry.js';
import { PresenceTracker } from './presence.js';
import { createActivityReader } from './activity.js';
import { ActivityLog } from './activity-log.js';
import { createBrowserUseReader, HostOfflineError } from './browser-use.js';
import { ToolLog } from './tool-log.js';
import { createUsageReader, isUsagePeriod } from './usage-report.js';
import { accountZone, DEFAULT_SETTINGS } from './settings.js';
import { SharedSettingsService } from './shared-settings.js';
import { registerSettingsRoutes } from './settings-routes.js';
import { ComposerDraftStore } from './composer-drafts.js';
import { ViewPositionStore } from './view-position.js';
import { SpeechEngineStore } from './speech-engines.js';
import { NewChatDraftStore } from './new-chat-drafts.js';
import { DraftAttachmentStore } from './draft-attachments.js';
import { ManagerFinishedCollector } from './manager-finished.js';
import { ChatLogStore } from './chat-log-store.js';
import { prepareAccountData } from './account-data.js';
import { HostIngest } from './host-ingest.js';
import type { HostAwayTimers } from './host-away.js';
import { ManagerHome, ManagerHomeError } from './manager-home.js';
import { HostInbox } from './host-inbox.js';
import { registerHostReplaceRoutes } from './host-replace-routes.js';
import { registerHostControlRoutes } from './host-control-routes.js';
import { QueueTracker } from './queue-tracker.js';
import { ServerQueue } from './server-queue.js';
import { registerManagerFinishedRoutes } from './manager-finished-routes.js';
import { ThreadRotator } from './thread-rotation.js';
import { type HostLink, InboundHostLink } from './host-link.js';
import { WsHub } from './ws-hub.js';
import { IngressReader } from './wire-ingress.js';
import { registerAuthRoutes } from './auth-routes.js';
import type { GeoResult } from './ip-geo.js';
import { ensureLocalAdminToken } from './local-admin.js';
import { DirectSlotClaimer, type RelayService } from './relay-service.js';
import { ChatRegistry } from './chat-registry.js';
import { registerCrossHostBridge } from './cross-host.js';
import type { Timer } from '@patch/wire';
import { TimerService } from './timers.js';
import { ScreenService } from './screens.js';
import { TvService } from './tv.js';
import { registerTvRoutes } from './tv-routes.js';
import { registerTimerRoutes } from './timer-routes.js';
import { registerCardRoutes } from './card-routes.js';
import { registerChatRoutes } from './chat-routes.js';
import { BatchStore } from './batch/store.js';
import { registerBatchRoutes } from './batch/routes.js';
import { BatchNotifier } from './notifications/batch.js';
import { FolderRegistry } from './folder-registry.js';
import { registerFolderRoutes, requireAuth } from './folder-routes.js';
import { registerHostFilesRoutes } from './host-files-routes.js';
import { managerFolderProblem } from './manager-folder-check.js';
import { registerMcpAppRoutes } from './mcp-app-routes.js';
import { registerChatContinueRoutes } from './chat-continue-routes.js';
import { registerVoiceprintRoutes } from './voiceprint-routes.js';
import { registerChatSearchRoutes } from './chat-search-routes.js';

/**
 * How often finished chats are checked for a due delivery (spec/06 § Finished
 * chats). Well under the shortest batch interval; the interval decides, this
 * is just the clock resolution.
 */
const MANAGER_FINISHED_TICK_MS = 10_000;
// Minute-granularity (spec/06 § Session rotation compares HH:MM), so a much
// less frequent tick than the watch loop's is enough.
const THREAD_ROTATION_TICK_MS = 30_000;
import { registerLinkPreviewRoutes } from './link-preview-routes.js';
import { registerLinkSummaryRoutes } from './link-summary-routes.js';
import { RELEASE_REPO, readChannel, writeChannel } from './release-channel.js';
import { MobileUpdateNotifier, registerMobileUpdateRoutes } from './mobile-updates.js';
import { registerClientCrashRoutes } from './client-crash-routes.js';
import { IssueFiler, hostTurnFailureReport } from './issue-filer.js';
import { registerIssueFilerRoutes } from './issue-filer-routes.js';
import { RELEASE_REPO as ISSUE_REPO_DEFAULT } from './release-channel.js';
import { SecretsRegistry } from './secrets-registry.js';
import { registerSecretsRoutes } from './secrets-routes.js';
import { registerWebBotAuthRoutes } from './web-bot-auth-routes.js';
import { AccountConflictError } from './registry.js';
import { FilterError } from './jobs/filter.js';
import { InvalidJobIdError } from './jobs/logs.js';
import { JobStore } from './jobs/store.js';
import { JobDispatcher } from './jobs/dispatcher.js';
import { JobChatLinks } from './jobs/chat-links.js';
import { JobLogs } from './jobs/logs.js';
import { JobAlerts, describeFailure } from './jobs/alerts.js';
import { lateFireHandler } from './jobs/late-fire.js';
import { CronScheduler } from './jobs/cron.js';
import { HostWaker } from './jobs/host-wake.js';
import { ChatWatchReaper } from './jobs/chat-watch-reaper.js';
import { RecurrenceScheduler, nextOccurrence } from './jobs/recurrence.js';
import { Cron } from 'croner';
import { registerWebhookRoutes } from './jobs/webhooks.js';
import { registerTodoistRoutes } from './jobs/todoist.js';
import { registerJobRoutes } from './jobs/routes.js';
import { attachJobsRpcBridge } from './jobs/rpc-bridge.js';
import { attachAccountsRpcBridge } from './accounts-rpc-bridge.js';
import { attachApiRpcBridge } from './api-rpc-bridge.js';
import { attachEventsRpcBridge } from './events-rpc-bridge.js';
import type { Job, JobsInterface } from './jobs/types.js';
import { HookStore } from './hooks/store.js';
import { HookRunner } from './hooks/runner.js';
import { registerHookRoutes } from './hooks/routes.js';
import type { HooksInterface } from './hooks/types.js';
import { HostHealthTracker } from './host-health.js';
import { HostUpdateStuckNotifier } from './host-update-stuck.js';
import { NotificationRouter, type PushBackend } from './notifications/router.js';
import { CallOrchestrator } from './notifications/call-orchestrator.js';
import { deliverVoiceResult } from './notifications/voice-result.js';
import { ChatCompletionNotifier } from './notifications/chat-complete.js';
import { AwaitingPermissionNotifier } from './notifications/awaiting-permission.js';
import { registerNotificationRoutes } from './notifications/routes.js';
import { NotificationLog } from './notifications/log.js';
import { registerNotificationLogRoutes } from './notifications/log-routes.js';
import { registerVoiceTokenRoute } from './voice/token.js';
import { AudioSessionRouter, registerAudioRelayRoute } from './audio-relay.js';
import { registerDeviceControlRoute, type DeviceControlHandle } from './device-control.js';
import { registerVoiceNoteRoute } from './voice/note.js';
import { registerAttachmentRoutes } from './attachments.js';
import { registerArtifactRoutes } from './artifacts.js';
import { registerPadRoutes } from './pads/routes.js';
import { CaptureStore, registerCaptureRoutes } from './captures.js';
import { registerBlobRoutes } from './blob-routes.js';
import { registerTtsRoutes } from './tts-routes.js';
import { registerDevDiagRoutes, registerJobsDiagRoutes } from './dev-diag.js';
import { ExpoPushBackend, sendExpoData } from './notifications/expo.js';
import { startHandoverPush } from './view-position-push.js';
import { turnPhase } from './chat-status.js';

/** How long a socket has to answer the going-away notice before a stop cuts it. */
export const WS_CLOSE_GRACE_MS = 2_000;

/** The surface id settings frames to hosts are sent under. */
const SETTINGS_SURFACE = 'shared-settings';

export interface BuildOptions {
  logger?: boolean | object;
  /** Where an address is, for sign-in requests (`ip-geo.ts` when unset). Tests inject. */
  locateIp?: (ip: string) => Promise<GeoResult>;
  webDistDir?: string;
  /** Required for WS auth + pairing — file-backed registry is loaded from this dir. */
  dataDir?: string;
  /** The one auto-update switch (update-control.ts); a held-open default in tests. */
  updateControl?: UpdateControl;
  /** Timings of a host going away and returning (tests shorten them). */
  hostAway?: Partial<HostAwayTimers>;
  /** How long a waiting message may sit with nothing in its way before the queue calls it stuck; and how often it looks (tests shorten both). */
  serverQueueStuck?: { stuckMs: number; sweepMs: number };
  terminalLossWindowMs?: number;
  /** Inject a registry directly (tests); otherwise loaded from dataDir. */
  registry?: Registry;
  /** Inject the host link (tests). Production uses InboundHostLink. */
  hostLink?: HostLink;
  /**
   * The version this server is about to restart into, read when it shuts down
   * and sent to every host and surface in the going-away notice. Null when it
   * is not known (a plain restart).
   */
  restartTarget?: () => string | null;
  /**
   * Shared HMAC secret for voice session tokens (spec/13). Surfaces present
   * the minted token to the host's audio WSS where the same secret verifies.
   * No longer used by the host link (the host authenticates with its
   * EdDSA-JWT daemonKey on /ws — see spec/10).
   */
  internalToken?: string;
  /** The server's reachability through a relay, when it has one (`relay-service.ts`). */
  relay?: RelayService;
  /** Holds pairing-code slots for a public address with no relay (tests supply their own; otherwise the relay's slot directory is used). */
  directSlots?: { claim(slot: string, expiresAt: number): Promise<void> };
  /** Override clock for tests. */
  nowMs?: () => number;
  helloTimeoutMs?: number;
  /** How often a surface's socket is pinged, and how long it may stay silent (tests shorten it). */
  surfaceKeepalive?: { pingIntervalMs: number; silenceTimeoutMs: number };
  /** Test hook: deterministic ULID generator. */
  idGenerator?: () => string;
  /** Override the POST /api/chats spawn-error wait window (default 5000ms). */
  spawnErrorWaitMs?: number;
  /** Override POST /api/jobs/recurrence/translate's daemon-wait window (tests). */
  recurrenceTranslateTimeoutMs?: number;
  /** Wait for the host's voice-note transcript (tests). */
  voiceNoteTimeoutMs?: number;
  /** How long a direct call's cloud speech waits for the chat's host. Tests shorten it. */
  directSpeechTimeoutMs?: number;
  /** How long a host has to answer a step of replacing a host. Tests shorten it. */
  hostReplaceTimeoutMs?: number;
  /** Inject a jobs store (tests); otherwise constructed from dataDir. */
  jobsStore?: JobsInterface;
  /** Inject a composer-draft store (tests); otherwise constructed from dataDir. */
  composerDrafts?: ComposerDraftStore;
  viewPosition?: ViewPositionStore;
  /** Inject a new-chat-draft store (tests); otherwise constructed from dataDir. */
  newChatDrafts?: NewChatDraftStore;
  /** Inject draft-attachment stores (tests); otherwise constructed from dataDir. */
  composerAttachments?: DraftAttachmentStore;
  newChatAttachments?: DraftAttachmentStore;
  /** Disable the chokidar watcher in tests. */
  jobsWatch?: boolean;
  /** Inject a hooks store (tests); otherwise constructed from dataDir. */
  hooksStore?: HooksInterface;
  /** Disable the hooks store's chokidar watcher in tests. */
  hooksWatch?: boolean;
  /** Group 11 — inject mock push backend in tests; production uses Expo's push API. */
  pushBackend?: PushBackend;
  /** Data-only push sender (tests); production posts to Expo. */
  sendPushData?: (tokens: string[], data: Record<string, string>) => Promise<{ failed: string[] }>;
  /** Group 11 — call timeout (default 30000). */
  callTimeoutMs?: number;
  /** Inject a pairing-nonce store (tests); otherwise an in-memory store. */
  pairingNonceStore?: import('@patch/auth').PairingNonceStore;
  /** Inject the Claude token check (tests). */
  validateClaudeToken?: (token: string) => Promise<import('@patch/auth').ClaudeTokenValidation>;
  /** Swaps a claude.ai sign-in code for a token; tests stand in for Anthropic. */
  exchangeClaudeCode?: typeof import('@patch/auth').exchangeClaudeSignInCode;
  listenForClaudeSignIn?: typeof import('@patch/auth').listenForClaudeSignIn;
  chatgptDevice?: import('./settings-routes.js').SettingsRoutesDeps['chatgptDevice'];
  mcpOAuth?: import('./settings-routes.js').SettingsRoutesDeps['mcpOAuth'];
  /** Inject the OpenAI key check (tests). */
  validateOpenAIKey?: import('./shared-settings.js').ValidateOpenAIKey;
  /** Inject the HTTP client for provider-key checks (tests). */
  keyCheckFetch?: import('./provider-key-check.js').FetchLike;
}

export interface BuiltApp {
  app: FastifyInstance;
  registry: Registry;
  presence: PresenceTracker;
  hostLink: HostLink;
  wsHub: WsHub;
  chatRegistry: ChatRegistry;
  serverQueue: ServerQueue;
  composerDrafts: ComposerDraftStore;
  viewPosition: ViewPositionStore;
  newChatDrafts: NewChatDraftStore;
  composerAttachments: DraftAttachmentStore;
  newChatAttachments: DraftAttachmentStore;
  folderRegistry: FolderRegistry;
  jobs: JobsInterface;
  jobDispatcher: JobDispatcher;
  hooks: HooksInterface;
  hookRunner: HookRunner;
  cronScheduler: CronScheduler;
  recurrenceScheduler: RecurrenceScheduler;
  notificationRouter: NotificationRouter;
  notificationLog: NotificationLog;
  callOrchestrator: CallOrchestrator;
  batchStore: BatchStore;
  batchNotifier: BatchNotifier;
  managerFinished: ManagerFinishedCollector;
  /** The server's log of each chat's transcript. */
  chatLogStore: ChatLogStore;
  /** What is owed to each host: messages not yet acknowledged (spec/01 § Host inbox). */
  hostInbox: HostInbox;
  issueFiler: IssueFiler;
  /** Ask every connected voice device to check for new firmware now; resolves with how many took it. */
  checkVoiceFirmware: () => Promise<number>;
  /** Voice calls open right now. */
  audioCalls: { active(): number };
}

export async function build(opts: BuildOptions = {}): Promise<FastifyInstance> {
  const built = await buildAll(opts);
  return built.app;
}

export const PINO_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers["x-patch-internal-token"]',
  'internalToken',
  '*.internalToken',
  'localKey',
  '*.localKey',
  'oauthAccessToken',
  '*.oauthAccessToken',
  'credential',
  'auth',
  'token',
  '*.token',
  // Group 10 polish (security M2): defense-in-depth — never log raw bodies
  // or webhook event data even if a future code path tries to.
  'req.body',
  '*.payload',
  '*.event.data',
  // Group 12 (LOW-1): explicit notification-channel secrets. The generic
  // `*.token` rule already catches the Expo push `token` field; these are
  // future-proofing in case the field is renamed (`pushToken`) or nested
  // alongside an unrelated `token`.
  'pushToken',
  '*.pushToken',
];

/**
 * The display page's own Content-Security-Policy (spec/16 § Screens). Pages an
 * agent puts on a screen run in a sandboxed frame (its own opaque origin, so it
 * cannot reach the display's token) that inherits this policy, so unlike the
 * app it lets a page run its own scripts and show images and fetch data from
 * anywhere on https.
 */
export const SCREEN_PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  'img-src * data: blob:',
  'media-src * data: blob:',
  'font-src * data:',
  "connect-src 'self' ws: wss: https:",
  "frame-src 'self'",
  "base-uri 'self'",
  "form-action 'none'",
  "object-src 'none'",
  "frame-ancestors 'self'",
].join('; ');

export async function buildAll(opts: BuildOptions = {}): Promise<BuiltApp> {
  // Default logger config — when caller passes a boolean true or omits, attach
  // pino redaction so credentials don't escape into log lines.
  // Every error-level line is handed to the issue filer (issue-filer.ts), which
  // keeps only the error's message and stack and does nothing while off. The
  // filer is built after the logger, so the hook reaches it through this slot.
  const errorSink: { current: ((args: unknown[]) => void) | null } = { current: null };
  const issueHooks = {
    logMethod(this: unknown, args: unknown[], method: (...a: unknown[]) => void, level: number) {
      if (level >= 50) errorSink.current?.(args);
      method.apply(this, args);
    },
  };
  const loggerBase = { redact: { paths: PINO_REDACT_PATHS, remove: true }, hooks: issueHooks };
  // A caller's own logMethod hook (tests read log lines this way) still runs.
  const callerHook = (
    opts.logger as { hooks?: { logMethod?: typeof issueHooks.logMethod } } | undefined
  )?.hooks?.logMethod;
  const chainedHooks = {
    logMethod(this: unknown, args: unknown[], method: (...a: unknown[]) => void, level: number) {
      if (!callerHook) return issueHooks.logMethod.call(this, args, method, level);
      return callerHook.call(
        this,
        args,
        (...a: unknown[]) => issueHooks.logMethod.call(this, a, method, level),
        level,
      );
    },
  };
  const loggerOption: BuildOptions['logger'] | typeof loggerBase =
    typeof opts.logger === 'object' && opts.logger !== null
      ? { ...(opts.logger as object), ...loggerBase, hooks: chainedHooks }
      : opts.logger === true
        ? loggerBase
        : (opts.logger ?? false);
  // forceCloseConnections: a restart never waits on a request still open (spec/12 § Server restarts).
  const app = Fastify({ logger: loggerOption, trustProxy: true, forceCloseConnections: true });

  // Host rename, accept-both: a surface or CLI that predates the rename still
  // sends `daemonId` in a JSON body or query string. Rewrite it to `hostId`
  // before validation so every route sees one name. Phase 3b deletes this.
  app.addHook('preValidation', async (req) => {
    const body: unknown = req.body;
    if (
      Array.isArray(body) ||
      (typeof body === 'object' &&
        body !== null &&
        Object.getPrototypeOf(body) === Object.prototype)
    ) {
      req.body = canonicalizeHostNames(body);
    }
    const q = req.query as Record<string, unknown> | undefined;
    if (q && typeof q === 'object' && 'daemonId' in q && !('hostId' in q)) {
      const { daemonId, ...rest } = q;
      req.query = { ...rest, hostId: daemonId };
    }
  });
  // Group 10 MAJOR (DX-M6): unified error envelope.
  // Existing routes already handle their own typed errors with explicit
  // statusCode + structured body. This handler is the safety net for cases
  // where a thrown error escaped without being mapped — it preserves the
  // existing 401/409/400 shapes while preventing internal-state leaks (no
  // stack traces, no full error.toString()) for everything else.
  app.setErrorHandler((err: FastifyError, req, reply) => {
    // Fastify's own validation errors (e.g. body too large, content-type
    // mismatch) carry .statusCode and a sane message — keep them.
    if (err.validation) {
      reply.code(400).send({ error: 'invalid body', issues: err.validation });
      return;
    }
    if (err instanceof AccountConflictError) {
      reply.code(409).send({ error: 'account_conflict', message: err.message });
      return;
    }
    if (err instanceof FilterError) {
      reply.code(400).send({ error: 'filter_error', message: err.message });
      return;
    }
    if (err instanceof InvalidJobIdError) {
      reply.code(400).send({ error: 'invalid jobId' });
      return;
    }
    // Auth-style 401 raised via { statusCode: 401 } → preserve.
    if (typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500) {
      reply.code(err.statusCode).send({ error: err.message ?? 'request error' });
      return;
    }
    req.log.error({ err: err.message, stack: err.stack }, 'unhandled-server-error');
    reply.code(500).send({ error: 'internal' });
  });
  // Group 10 MAJOR (DX-M6): unknown route / wrong-method 404s must use the same
  // unified error envelope (`{ error: "<message>" }`) every mapped route uses.
  // Fastify's default not-found body is `{ message, error: "Not Found",
  // statusCode }`, where `.error` is the generic string "Not Found" — divergent
  // from the descriptive `.error` clients depend on. Map it here.
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: `route not found: ${req.method} ${req.url}` });
  });
  // permessage-deflate, which `ws` leaves OFF unless the server opts in
  // (spec/03 § Transport). A chat transcript is JSON and compresses several
  // times over; without this every replay crossed the link raw. Thresholded
  // so a one-line live frame is not worth a deflate round-trip, and
  // concurrency-limited so a burst cannot pin the event loop. `zlib` contexts
  // are the memory risk here, hence the modest window and the client-side
  // no-context-takeover: this box has 4 GB and runs everything else too.
  // The plugin's own pre-close closes every socket with no code, which a
  // surface cannot tell from a dropped link. This hook is added first so it
  // runs first: sockets already closing ignore the plugin's later close().
  app.addHook('preClose', function (done) {
    const server = (
      this as unknown as {
        websocketServer?: { clients: Set<{ close(c: number, r: string): void }> };
      }
    ).websocketServer;
    const reason = restartingReason(opts.restartTarget?.() ?? null);
    const clients = [...(server?.clients ?? [])] as Array<{
      close(c: number, r: string): void;
      terminate?(): void;
      readyState?: number;
    }>;
    for (const client of clients) client.close(CLOSE_SERVER_RESTARTING, reason);
    // A socket that does not answer the going-away notice (a phone asleep, a
    // half-open link) would hold the restart open until it timed out. Each has
    // had its notice; whatever has not closed after a moment is cut
    // (spec/12 § Server restarts).
    if (clients.length > 0) {
      const cut = setTimeout(() => {
        for (const client of clients) if (client.readyState !== 3) client.terminate?.();
      }, WS_CLOSE_GRACE_MS);
      cut.unref();
    }
    done();
  });
  await app.register(websocketPlugin, {
    options: {
      perMessageDeflate: {
        threshold: 8 * 1024,
        concurrencyLimit: 10,
        zlibDeflateOptions: { level: 6, memLevel: 7, windowBits: 14 },
        clientNoContextTakeover: true,
        serverNoContextTakeover: true,
      },
    },
  });
  // spec/07 § End-to-end voice transport — the mobile voice-note upload
  // (`POST /api/voice/note`) is multipart/form-data (chatId + audio m4a).
  await app.register(multipartPlugin, {
    limits: {
      files: 1,
      // A voice note is short; 25 MB is a generous ceiling (the route also
      // re-checks the assembled clip size). Keeps a runaway upload bounded.
      fileSize: 25 * 1024 * 1024,
    },
  });
  await app.register(rateLimitPlugin, {
    global: false,
    // X-Forwarded-For is honoured because trustProxy is on.
  });

  const log: Logger = app.log as unknown as Logger;

  const registry = opts.registry ?? (opts.dataDir ? Registry.load(opts.dataDir) : null);
  if (!registry) {
    throw new Error('build(): either registry or dataDir is required');
  }
  // spec/01 § Data folder. The server's own files stay at the top of the data
  // folder; everything that belongs to the account lives in the account's
  // folder inside it, and a data folder still in the old flat layout is moved
  // over before anything below opens a file. A test that injects only a
  // registry keeps the account's data beside it.
  const serverDir = opts.dataDir ?? registry.dataDir;
  const accountDir = opts.dataDir
    ? prepareAccountData(opts.dataDir, log.child({ component: 'account-data' }))
    : registry.dataDir;

  const presence = new PresenceTracker({
    sendToPhoneAfter: () => (accountSettings?.current() ?? DEFAULT_SETTINGS).sendToPhoneAfter,
  });
  // spec/01 + spec/05: surfaces heartbeat every 10s, timeout at 30s. Nothing
  // else calls sweep(), so /api/presence would report connected-but-silent
  // surfaces as `online` forever without this server-owned ticker. Sweeping
  // every 5s ages a silent surface to `stale` within 30–35s of its last beat.
  const PRESENCE_SWEEP_INTERVAL_MS = 5_000;
  const presenceSweepTimer = setInterval(() => {
    presence.sweep(opts.nowMs ? opts.nowMs() : Date.now());
  }, PRESENCE_SWEEP_INTERVAL_MS);
  // Don't let the sweeper keep the process (or test runner) alive.
  presenceSweepTimer.unref();
  app.addHook('onClose', async () => {
    clearInterval(presenceSweepTimer);
  });

  const idGenerator = opts.idGenerator ?? ((): string => ulid());

  // Server-only chatId → jobId links (spec/08 § Action, spec/14 § Sidebar —
  // Automations). Same dataDir resolution as the jobs subsystem below; absent
  // there is no dataDir (tests that inject a bare registry), so automations
  // tagging is simply unavailable rather than forced with a fallback path.
  const jobChatLinksDataDir = accountDir;
  const jobChatLinks = jobChatLinksDataDir
    ? new JobChatLinks({
        dataDir: jobChatLinksDataDir,
        logger: log.child({ component: 'job-chat-links' }),
      })
    : undefined;

  const chatRegistry = new ChatRegistry({
    logger: log.child({ component: 'chat-registry' }),
    jobChatLinks,
    // The server owns what it last knew about each chat, so a restart begins
    // from that instead of from an empty index.
    ...(jobChatLinksDataDir
      ? {
          persistPath: join(jobChatLinksDataDir, 'chat-index.jsonl'),
          legacyPath: join(jobChatLinksDataDir, 'chat-registry.json'),
        }
      : {}),
  });
  app.addHook('onClose', async () => chatRegistry.flush());
  // The chat record (spec/01 § Chat record). Built before the link: the link's
  // ingest decides, per host frame, what the record keeps.
  const chatLogStore = new ChatLogStore({
    ...(jobChatLinksDataDir ? { dataDir: jobChatLinksDataDir } : {}),
    logger: log.child({ component: 'chat-log-store' }),
  });
  const hostIngest = new HostIngest({
    chatLogStore,
    chatRegistry,
    logger: log.child({ component: 'host-ingest' }),
    ...(accountDir ? { dataDir: accountDir } : {}),
    managerHostId: () => registry.managerHostId(),
  });
  let wsHubRef: WsHub | undefined;
  // The host connects INTO the server's /ws and authenticates with its
  // EdDSA-JWT daemonKey (spec/10). The InboundHostLink owns each host's socket
  // once the WS hello gate hands it over via `attachHost`; what is owed to a host
  // is in `hostInbox` (spec/01 § Host inbox), on disk.
  let notificationLogRef:
    | { add(entry: { message: string; importance: 'normal'; chatId?: string }): unknown }
    | undefined;
  const hostInbox = new HostInbox({
    ...(accountDir ? { dataDir: accountDir } : {}),
    logger: log.child({ component: 'host-inbox' }),
  });
  const hostLink: HostLink =
    opts.hostLink ??
    new InboundHostLink({
      logger: log.child({ component: 'host-link' }),
      inbox: hostInbox,
      ingest: hostIngest,
      resolveChatHost: (chatId: string) => chatRegistry.get(chatId)?.hostId ?? null,
      // An entry set aside, or a frame that could not be read, is on the bell for the
      // account, not only in the log.
      onRefused: ({ chatId, message }) =>
        notificationLogRef?.add({
          message,
          importance: 'normal',
          ...(chatId !== undefined ? { chatId } : {}),
        }),
      managerHostId: () => registry.managerHostId(),
      registeredHostIds: () => registry.registeredHostIds(),
      hostName: (hostId: string) => registry.hostName(hostId),
    });

  // Tap the host link so every event the host emits keeps our cache fresh.
  // Host frames reach it first through the event gate below; this tap catches
  // the frames the server injects itself.
  hostLink.onEvent((event) => chatRegistry.observe(event));
  const queueTracker = new QueueTracker(chatRegistry);
  hostLink.onEvent((event) => queueTracker.observe(event));

  // The server-run message queue (spec/04 § Message queueing). It only takes a
  // message for a host that reports it can take queued messages from the
  // server, so an older host keeps its own queue.
  // Why a host went offline (spec/03 § Host health), worked out from its heartbeat
  // reports; and whether it is too short of memory to be handed more work.
  const hostHealth = new HostHealthTracker({
    ...(opts.nowMs ? { now: opts.nowMs } : {}),
    onCriticalChange: (hostId) => serverQueue.hostHealthChanged(hostId),
  });
  hostLink.onEvent((event) => hostHealth.observe(event));
  hostLink.onHostStatus((hostId, status) => {
    hostHealth.observe({ type: status === 'online' ? 'host.online' : 'host.offline', hostId });
  });
  const serverQueue: ServerQueue = new ServerQueue({
    chats: chatRegistry,
    sendTo: (hostId, surfaceId, event) =>
      hostLink.sendTo(hostId, surfaceId, event, { direct: true }),
    isOnline: (hostId) => hostLink.isOnline(hostId),
    hostCritical: (hostId) => hostHealth.critical(hostId),
    userWaiting: (chatId) => chatCompletionNotifier.userWaiting(chatId),
    inject: (event) => hostLink.injectHostEvent(event),
    onOwedChange: (chatId) => chatRegistry.recompute(chatId),
    // A message nobody picked up in time is said in its chat now, and in the host's own
    // record when it is back (spec/12 § Host-offline UX): never dropped in silence.
    expired: (chatId, event, heldAt) => {
      const hostId = chatRegistry.get(chatId)?.hostId;
      if (hostId === undefined) return;
      const hostName = registry.hostLabel(hostId);
      hostLink.sendTo(hostId, '_server', {
        type: 'chat.held_input_expired',
        chatId,
        text: event.message,
        heldAt,
        hostName,
      });
      const text = heldMessageExpiredText(hostName, event.message);
      const state = chatRegistry.markHeldExpired(chatId, text);
      if (state) wsHubRef?.broadcastChatState(state);
      hostLink.injectHostEvent({
        type: 'chat.error',
        chatId,
        error: { code: 'held_message_expired', message: text },
        seq: OUT_OF_BAND_SEQ,
      });
    },
    ...(opts.serverQueueStuck
      ? { stuckMs: opts.serverQueueStuck.stuckMs, stallSweepMs: opts.serverQueueStuck.sweepMs }
      : {}),
    ...(jobChatLinksDataDir ? { dataDir: jobChatLinksDataDir } : {}),
    logger: log.child({ component: 'server-queue' }),
  });
  chatRegistry.setOwedWork((chatId) => serverQueue.owes(chatId));
  chatRegistry.onHostFacts((chatId, hostId) => serverQueue.hostSnapshot(chatId, hostId));
  // The server alone decides a chat's status (spec/12 § Chat status): the
  // registry applies each host frame's facts before anything else sees it, so
  // every reader downstream gets the server's status, never a host's.
  hostLink.setEventGate?.((event) => {
    const out = serverQueue.gate(chatRegistry.gate(event));
    chatRegistry.markGated(out);
    return out;
  });
  // Every message for a host goes through the queue, whoever sends it.
  hostLink.setInputRouter?.((surfaceId, event) => serverQueue.enqueue(surfaceId, event));
  hostLink.onHostStatus((hostId, status) => {
    if (status === 'online') {
      // The server decides which host runs the Manager; each host is told as it attaches.
      const manager = registry.managerHostId();
      if (manager !== null) {
        hostLink.sendTo(hostId, '_server', { type: 'host.set_manager', hostId: manager });
      }
      // A change of home made while this host was away is told again; it acts on each once.
      const handover = managerHome.pendingFor(hostId);
      if (handover) hostLink.sendTo(hostId, '_server', handover);
    }
  });
  // A host asks at a tool boundary what is waiting.
  hostLink.onEvent((event, from) => {
    if (event.type !== 'patch.queue_pull.request' || from === null) return;
    hostLink.sendTo(from, '_server', {
      type: 'patch.queue_pull.response',
      requestId: event.requestId,
      items: serverQueue.pull(event.chatId),
    });
  });
  serverQueue.restore();
  app.addHook('onClose', async () => serverQueue.stop());

  // History the record did not keep before it kept everything, sent once per
  // chat by each host (spec/01 § Chat record): taken in, never broadcast.
  // Read like any host frame: the host can be newer than this server.
  const importReader = new IngressReader(log, { from: 'record import' });
  const delegateReader = new IngressReader(log, { from: 'delegate entry' });
  hostLink.onEvent((event, fromHostId) => {
    if (event.type !== 'host.record_import') return;
    // A subagent's record is kept against its parent (spec/02 § Native
    // subagent dispatch), so its transcript reads back through the parent.
    if (event.parentChatId !== undefined) chatLogStore.noteParent(event.chatId, event.parentChatId);
    for (const inner of event.events) {
      let parsed: WireEvent;
      try {
        const read = importReader.read(JSON.stringify(inner));
        if (read === null) continue;
        parsed = read;
      } catch (err) {
        log.warn(
          { chatId: event.chatId, err: (err as Error).message },
          'record import: an event is not a valid frame; skipped',
        );
        continue;
      }
      chatLogStore.observe(parsed);
    }
    if (event.done && fromHostId !== null) {
      hostLink.sendTo(fromHostId, '_server', {
        type: 'host.record_import_ack',
        chatId: event.chatId,
      });
    }
  });

  // A `patch_agent` subagent's entries, through its host's outbox (spec/02 §
  // Native subagent dispatch): kept in the subagent's own record, against its
  // parent, and never broadcast. The subagent is never listed: no index entry,
  // no status, no search.
  hostLink.onEvent((event) => {
    if (event.type !== 'host.delegate_entry') return;
    let inner: WireEvent;
    try {
      const read = delegateReader.read(JSON.stringify(event.event));
      if (read === null) return;
      inner = read;
    } catch (err) {
      log.warn(
        { parentChatId: event.parentChatId, err: (err as Error).message },
        'delegate entry: not a valid frame; skipped',
      );
      return;
    }
    const chatId = (inner as { chatId?: unknown }).chatId;
    if (
      typeof chatId !== 'string' ||
      !isOutboxEvent(inner) ||
      HOST_OUTBOX_EVENT_TYPES.has(inner.type)
    ) {
      log.warn(
        { parentChatId: event.parentChatId, type: inner.type },
        'delegate entry: not an entry of a chat; skipped',
      );
      return;
    }
    chatLogStore.noteParent(chatId, event.parentChatId);
    chatLogStore.observe(inner);
  });

  // The Manager's home host: the user's choice, changed only by them (spec/06 § Changing home).
  const managerHome = new ManagerHome({
    registry,
    log: chatLogStore,
    contextWindow: () => DEFAULT_SHARED_SETTINGS.managerContextWindow,
    sendTo: (hostId, surfaceId, event) => hostLink.sendTo(hostId, surfaceId, event),
    registeredHostIds: () => registry.registeredHostIds(),
    onChanged: () => wsHub.republishAllHosts(),
    rehomeThread: (chatId, hostId) => {
      const row = chatRegistry.get(chatId);
      if (!row) return;
      const state = chatRegistry.rehome(chatId, hostId, row.folder);
      if (state) wsHub.broadcastChatState(state);
    },
    currentFolder: () => (accountSettings?.current() ?? DEFAULT_SETTINGS).managerFolder,
    resetFolder: () => {
      if (!accountSettings) throw new Error('account settings are not configured');
      accountSettings.update({ managerFolder: '' });
    },
  });
  const specialThreadHost = (): string | null => registry.managerHostId();

  // The Manager's home host (spec/06 § Where special threads run, § Changing home).
  app.get('/api/manager/home', async (req, reply) => {
    if (!(await surfaceAuthorised(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    return { hostId: managerHome.current() };
  });
  // The summary shown to the user, to edit or clear, before they change home.
  app.get('/api/manager/home/draft', async (req, reply) => {
    if (!(await surfaceAuthorised(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const hostId = (req.query as { hostId?: unknown } | null)?.hostId;
    if (typeof hostId !== 'string' || hostId === '') {
      return reply.code(400).send({ error: 'hostId is required' });
    }
    try {
      return { message: managerHome.draft(hostId) };
    } catch (e) {
      if (e instanceof ManagerHomeError)
        return reply.code(409).send({ error: e.code, message: e.message });
      throw e;
    }
  });
  app.put('/api/manager/home', async (req, reply) => {
    if (!(await surfaceAuthorised(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const body = req.body as { hostId?: unknown; message?: unknown } | null;
    if (typeof body?.hostId !== 'string' || body.hostId === '') {
      return reply.code(400).send({ error: 'hostId is required' });
    }
    if (typeof body.message !== 'string') {
      return reply.code(400).send({ error: 'message is required (empty to send none)' });
    }
    try {
      managerHome.change(body.hostId, body.message);
    } catch (e) {
      if (e instanceof ManagerHomeError)
        return reply.code(409).send({ error: e.code, message: e.message });
      throw e;
    }
    log.info({ hostId: body.hostId }, 'manager home changed');
    return { hostId: body.hostId };
  });

  // The user's own messages (`patch_activity`, spec/06 § Cross-chat toolset),
  // read from the server's chat record. Chat dwell sessions come from every
  // surface's focus/visibility frames, recorded by the server (ws-hub.ts).
  const activityLog = new ActivityLog(accountDir);
  const activity = createActivityReader({ chatLogStore, chatRegistry, log: activityLog });

  // Settings → Computer use: is an agent driving a host's browser, and Stop.
  const browserUse = createBrowserUseReader({
    hostLink,
    hostName: (id) => registry.hostName(id),
  });
  app.addHook('onClose', async () => browserUse.close());
  // Every cross-chat tool call, account-wide (Settings → Activity): each host
  // sends its calls through its outbox and the server keeps them.
  const toolLog = new ToolLog({
    ...(jobChatLinksDataDir ? { dataDir: jobChatLinksDataDir } : {}),
    logger: log.child({ component: 'tool-log' }),
  });
  hostLink.onEvent((event, fromHostId) => toolLog.observe(event, fromHostId));
  const usageReader = createUsageReader({
    hostLink,
    onRefreshError: (period, err) =>
      log.warn({ period, err: err.message }, 'usage: background re-read failed'),
  });
  app.addHook('onClose', async () => usageReader.close());

  // Server-owned composer drafts (spec/14 § Composer, spec/15 § Composer).
  // Same dataDir resolution as the jobs subsystem: absent one (a bare-registry
  // test), the store still works, in memory only, for the life of the process.
  const composerDrafts =
    opts.composerDrafts ??
    new ComposerDraftStore({
      ...(jobChatLinksDataDir ? { dataDir: jobChatLinksDataDir } : {}),
      logger: log.child({ component: 'composer-drafts' }),
      ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    });

  // Each device's last speech-engine report, for direct calls (spec/05).
  const speechEngines = new SpeechEngineStore({
    ...(jobChatLinksDataDir ? { dataDir: jobChatLinksDataDir } : {}),
    logger: log.child({ component: 'speech-engines' }),
    ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
  });

  // Where the user was last looking, for handover between surfaces (spec/05).
  const viewPosition =
    opts.viewPosition ??
    new ViewPositionStore({
      ...(jobChatLinksDataDir ? { dataDir: jobChatLinksDataDir } : {}),
      logger: log.child({ component: 'view-position' }),
      ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    });

  const newChatDrafts =
    opts.newChatDrafts ??
    new NewChatDraftStore({
      ...(jobChatLinksDataDir ? { dataDir: jobChatLinksDataDir } : {}),
      logger: log.child({ component: 'new-chat-drafts' }),
      ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    });

  // The files attached to unsent drafts (spec/14 & spec/15 § Composer →
  // Attachments): server-owned like the draft text, but a separate axis with
  // its own stores. Serving copies live under `<dataDir>/attachments`
  // (override with PATCH_ATTACHMENTS_DIR); a new-chat draft has no chat to
  // scope under yet, so its files wait under a separate root until `promote`
  // moves them into the real chat's directory. Hoisted here so the chat
  // routes and the WS hub can free still-draft attachments when a chat is
  // deleted or a draft is discarded.
  const composerAttachments =
    opts.composerAttachments ??
    new DraftAttachmentStore({
      fileName: 'composer-draft-attachments.json',
      ...(jobChatLinksDataDir ? { dataDir: jobChatLinksDataDir } : {}),
      logger: log.child({ component: 'composer-draft-attachments' }),
      ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    });
  const newChatAttachments =
    opts.newChatAttachments ??
    new DraftAttachmentStore({
      fileName: 'new-chat-draft-attachments.json',
      ...(jobChatLinksDataDir ? { dataDir: jobChatLinksDataDir } : {}),
      logger: log.child({ component: 'new-chat-draft-attachments' }),
      ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    });
  const attachmentsDir = process.env['PATCH_ATTACHMENTS_DIR'] ?? join(accountDir, 'attachments');
  const newChatDraftAttachmentsDir =
    process.env['PATCH_NEW_CHAT_DRAFT_ATTACHMENTS_DIR'] ??
    join(accountDir, 'new-chat-draft-attachments');

  // ---- an ACP agent's own sign-in on one host (spec/10 § Signing in) ----
  const acpLogins = new AcpLogins({
    sendToHost: (hostId, event) => hostLink.sendTo(hostId, SETTINGS_SURFACE, event),
    isOnline: (hostId) => hostLink.isOnline(hostId),
    hostCanLogin: (hostId) => wsHub.hostAcpLogin(hostId),
    hostName: (hostId) => registry.hostName(hostId),
  });
  hostLink.onEvent((event) => acpLogins.observe(event));

  // ---- shared settings (spec/01 § Settings) + finished chats ----
  // Same dataDir resolution as the jobs subsystem: absent one (a test that
  // injects a bare registry with no disk), there is nowhere to persist
  // settings, so there is no store and the defaults stand.
  let broadcastSettings: (event: WireEvent) => void = () => undefined;
  const accountSettings = jobChatLinksDataDir
    ? new SharedSettingsService({
        dataDir: jobChatLinksDataDir,
        sendToHost: (hostId, event) => hostLink.sendTo(hostId, SETTINGS_SURFACE, event),
        onlineHostIds: () => hostLink.onlineHostIds(),
        broadcast: (event) => broadcastSettings(event),
        hostName: (hostId) => registry.hostLabel(hostId),
        ...(opts.validateClaudeToken ? { validateClaude: opts.validateClaudeToken } : {}),
        ...(opts.validateOpenAIKey ? { validateOpenAIKey: opts.validateOpenAIKey } : {}),
        ...(opts.keyCheckFetch ? { keyCheckFetch: opts.keyCheckFetch } : {}),
        logger: log.child({ component: 'shared-settings' }),
      })
    : undefined;
  // The one switch over server, hosts and app updates (update-control.ts).
  const updateControl = opts.updateControl ?? new UpdateControl({ dataDir: null });
  updateControl.setAutoUpdate(
    () => (accountSettings?.current() ?? DEFAULT_SETTINGS).autoUpdateHosts,
  );
  // A chat stopped on a limit or a sign-in takes its status from the state of
  // the account it ran on (spec/12 § Limits and sign-in).
  chatRegistry.setAccounts({
    state: (accountId) => accountSettings?.accountState(accountId),
  });
  if (accountSettings) {
    accountSettings.onAccountStates(() => chatRegistry.accountStatesChanged());
    accountSettings.startCredentialRefresh();
    app.addHook('onClose', async () => accountSettings.close());
    hostLink.onEvent((event: WireEvent) => accountSettings.handleHostEvent(event));
    hostLink.onHostStatus((hostId, status) => {
      if (status === 'online') accountSettings.hostOnline(hostId);
      else accountSettings.hostOffline(hostId);
    });
    // A host already attached before this subscription (an in-process link in
    // tests) is greeted too.
    for (const hostId of hostLink.onlineHostIds()) accountSettings.hostOnline(hostId);
  }

  const managerFinished = new ManagerFinishedCollector({
    chats: chatRegistry,
    settings: () => accountSettings?.current() ?? DEFAULT_SETTINGS,
    managerHostId: () => {
      const id = specialThreadHost();
      return id && hostLink.onlineHostIds().includes(id) ? id : undefined;
    },
    hostTakesFinished: (hostId) => wsHub.hostManagerFinished(hostId),
    hostName: (hostId) => registry.hostName(hostId),
    deliver: (req) => {
      const id = specialThreadHost();
      if (!id) throw new Error('the Manager has no home host');
      hostLink.sendTo(id, 'manager-finished', { type: 'manager.finished_run', ...req });
    },
    reportFailure: (message) => {
      void notificationRouter
        .route({
          type: 'notify',
          chatId: SPECIAL_THREAD_IDS.manager,
          message,
          priority: 'normal',
          needsYou: true,
        })
        .catch((err: unknown) => {
          log.error({ err }, 'manager-finished: could not tell the user a delivery failed');
        });
    },
    ...(accountDir ? { path: join(accountDir, 'manager-finished.json') } : {}),
    logger: log.child({ component: 'manager-finished' }),
    idGenerator,
    ...(opts.nowMs ? { now: opts.nowMs } : {}),
  });
  // Observe AFTER the chat registry, so a chat read on this event is the
  // state the same event just wrote rather than the previous one.
  hostLink.onEvent((event) => {
    managerFinished.observe(event);
    if (event.type === 'manager.finished_result') managerFinished.onResult(event);
  });
  const managerFinishedTimer = setInterval(() => managerFinished.tick(), MANAGER_FINISHED_TICK_MS);
  managerFinishedTimer.unref();
  registerManagerFinishedRoutes(app, { registry, collector: managerFinished });

  const threadRotator = new ThreadRotator({
    chats: chatRegistry,
    settings: () => accountSettings?.current() ?? DEFAULT_SETTINGS,
    rotate: (chatId) => hostLink.send('thread-rotation', { type: 'chat.rotate_request', chatId }),
    logger: log.child({ component: 'thread-rotation' }),
  });
  const threadRotationTimer = setInterval(() => threadRotator.tick(), THREAD_ROTATION_TICK_MS);
  threadRotationTimer.unref();

  // spec/04 § Folders: mirror the host-owned folder list (published via
  // `folders.list` / `folders.updated`) so `GET /api/folders` can serve
  // cold-start surfaces. Live updates still fan out over the WS unchanged.
  const folderRegistry = new FolderRegistry();
  hostLink.onEvent((event) => folderRegistry.observe(event));
  // Server-side mirror of the host-owned secret store (spec/15 § Secrets).
  const secretsRegistry = new SecretsRegistry();
  hostLink.onEvent((event) => secretsRegistry.observe(event));

  // ---- group 11: notification + call infrastructure ----
  // Push backend: prefer injected (tests). Production always builds an
  // ExpoPushBackend — nothing to configure, nothing that can be missing, so a
  // server with no push set up (there is no such thing any more) still starts.
  const pushBackend: PushBackend = opts.pushBackend ?? new ExpoPushBackend();

  // Handover (spec/05): a real move wakes the phones with a silent push once it
  // has held, so a phone that is put away is already there when it is opened.
  const stopHandoverPush = startHandoverPush({
    viewPosition,
    enabled: () => (accountSettings?.current() ?? DEFAULT_SETTINGS).syncPosition,
    phones: () => {
      const account = registry.getAccount();
      return account ? registry.listPushTokenRecords(account.accountId) : [];
    },
    sendData: opts.sendPushData ?? ((tokens, data) => sendExpoData(tokens, data)),
    logger: log.child({ component: 'view-position' }),
  });
  app.addHook('onClose', async () => stopHandoverPush());

  // DEV/TEST seam: the /internal/diag/* routes. HARD-GATED off in production.
  const devDiagEnabled =
    process.env.NODE_ENV !== 'production' && process.env['PATCH_DEV_DIAG'] === '1';
  if (devDiagEnabled)
    log.warn({}, 'PATCH_DEV_DIAG=1 — dev diagnostic routes enabled (DEV/TEST ONLY)');

  const notificationsDataDir = accountDir;
  // Voice devices (spec/16): the control route is mounted further down, but
  // announcements and audio relay need it from here. Text for a device
  // announcement waits here, by session, until the device joins its session.
  let deviceControl: DeviceControlHandle | undefined;
  const pendingDeviceSpeech = new Map<string, string>();
  const notificationRouter = new NotificationRouter({
    announce: (a) => deviceControl?.announce(a) ?? 0,
    logger: log.child({ component: 'notification-router' }),
    registry,
    presence,
    deviceLevel: (surfaceId) =>
      (accountSettings?.current() ?? DEFAULT_SETTINGS).deviceNotifications[surfaceId],
    wsHub: undefined as unknown as WsHub, // backfilled below
    dataDir: notificationsDataDir,
    pushBackend,
    isChatSnoozed: (chatId) => {
      const until = chatRegistry.get(chatId)?.snoozedUntil ?? null;
      return until !== null && until > (opts.nowMs ? opts.nowMs() : Date.now());
    },
    ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
  });

  // spec/09 § bell — what agents sent, with read state. `wsHub` is backfilled
  // below, so the change broadcast reads it lazily.
  let broadcastNotifications: (unread: number) => void = () => undefined;
  const notificationLog = new NotificationLog({
    ...(notificationsDataDir ? { dataDir: notificationsDataDir } : {}),
    logger: log.child({ component: 'notification-log' }),
    ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    onChange: (snap) => broadcastNotifications(snap.unread),
  });

  notificationLogRef = notificationLog;

  // spec/14 § Batch mode — one account-wide batch, persisted at
  // `<dataDir>/batch.json`. Built here (after the chat registry + notification
  // router, before the chat-completion notifier below, which reads its
  // suppression gate) rather than down with the jobs subsystem: unlike jobs it
  // needs no deployment credential gate, and the completion notifier needs it
  // now, not backfilled.
  const batchDataDir = accountDir;
  const batchStore = new BatchStore({
    ...(batchDataDir ? { dataDir: batchDataDir } : {}),
    logger: log.child({ component: 'batch-store' }),
    ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
  });
  const batchNotifier = new BatchNotifier({
    store: batchStore,
    chats: chatRegistry,
    router: notificationRouter,
    logger: log.child({ component: 'batch-notifier' }),
    ...(opts.nowMs ? { now: opts.nowMs } : {}),
  });
  hostLink.onEvent((event) => batchNotifier.observe(event));
  batchNotifier.start();

  const callOrchestrator = new CallOrchestrator({
    logger: log.child({ component: 'call-orchestrator' }),
    wsHub: undefined as unknown as WsHub, // backfilled below
    router: notificationRouter,
    isChatSnoozed: (chatId) => {
      const until = chatRegistry.get(chatId)?.snoozedUntil ?? null;
      return until !== null && until > (opts.nowMs ? opts.nowMs() : Date.now());
    },
    ...(opts.callTimeoutMs !== undefined ? { timeoutMs: opts.callTimeoutMs } : {}),
    ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    idGenerator,
    reach: () => (accountSettings?.current() ?? DEFAULT_SETTINGS).reach,
    agentCalls: () => {
      const settings = accountSettings?.current() ?? DEFAULT_SETTINGS;
      return { canCall: settings.agentsCanCall, autoAnswer: settings.agentCallAutoAnswer };
    },
    speakTarget: () => {
      const account = registry?.getAccount();
      if (!account) return null;
      return presence.speakTarget(account.accountId, opts.nowMs ? opts.nowMs() : Date.now());
    },
    userAtComputer: () => {
      const account = registry?.getAccount();
      if (!account) return false;
      return presence.isComputerActive(account.accountId, opts.nowMs ? opts.nowMs() : Date.now());
    },
  });

  // Content hash of the served web bundle, filled in once the SPA is mounted
  // below. Sent on auth.ok so surfaces live-reload after a deploy (spec/14 §
  // Live updates). A holder because the SPA is read after WsHub is built.
  let appBundleVersion: string | undefined;
  // Set once the SPA mount exists; re-reads the served index.html from disk.
  let readServedBundleVersion: (() => string | undefined) | undefined;
  // Where the mounted SPA lives, filled at mount time. `GET /api/version` re-reads
  // this dir on every request rather than caching at boot: a web deploy rsyncs
  // into the mounted dir, so a cached-at-boot answer would keep reporting the
  // PREVIOUS bundle — precisely the class of stale reporting this endpoint exists
  // to eliminate.
  let webRootPath: string | null = null;
  // When this process came up. Compared against the SPA's deployedAt to expose a
  // server that was redeployed while the UI was left behind.
  const serverStartedAt = new Date().toISOString();
  // Where the published host artifacts, their manifest and the APKs live —
  // served below, and read by the hub to bring connecting hosts in step.
  const downloadsDir = process.env.PATCH_DOWNLOADS_DIR ?? '/app/downloads';

  const wsHub = (wsHubRef = new WsHub({
    hostOfflineReason: (hostId) => hostHealth.offlineReason(hostId),
    onHostSleep: (hostId, asleep) => hostHealth.noteAsleep(hostId, asleep),
    logger: log.child({ component: 'ws-hub' }),
    onChatLinkLost: (chatId) => chatCompletionNotifier.hostLinkLost(chatId),
    ...(accountSettings ? { sharedSettings: () => accountSettings.changedEvent() } : {}),
    timersSnapshot: () => ({ type: 'timers.changed', timers: timers.list() }),
    cardsSnapshot: () => ({ type: 'cards.changed', cards: screens.allCards() }),
    registry,
    presence,
    hostLink,
    chatRegistry,
    activity: activityLog,
    ...(opts.hostAway !== undefined ? { hostAway: opts.hostAway } : {}),
    ...(opts.terminalLossWindowMs !== undefined
      ? { terminalLossWindowMs: opts.terminalLossWindowMs }
      : {}),
    queueTracker,
    serverQueue,
    chatLogStore,
    ingest: hostIngest,
    composerDrafts,
    viewPosition,
    speechEngines,
    newChatDrafts,
    composerAttachments,
    newChatAttachments,
    idGenerator,
    getAppVersion: () => readServedBundleVersion?.() ?? appBundleVersion,
    serverVersion: VERSION,
    autoUpdateHosts: () => updateControl.mayUpdate(),
    autoContinueInterrupted: () =>
      (accountSettings?.current() ?? DEFAULT_SETTINGS).autoContinueInterrupted,
    // Read per connect, not cached: a deploy publishes the host and restarts
    // this server in one run, but a hand-published host must count too. A
    // missing or unreadable manifest is null — "nothing published", which the
    // hub reports as an error for a host that is behind.
    publishedHost: () => {
      try {
        const manifest = JSON.parse(
          readFileSync(join(downloadsDir, 'host-latest.json'), 'utf8'),
        ) as { version?: unknown; artifacts?: { target?: unknown }[] };
        if (typeof manifest.version !== 'string') return null;
        const targets = (manifest.artifacts ?? [])
          .map((a) => a.target)
          .filter((t): t is string => typeof t === 'string');
        return { version: manifest.version, targets };
      } catch {
        return null;
      }
    },
    // Only an InboundHostLink can accept a live host socket; a stand-in link has
    // none, so host hellos are rejected by the gate (no attachHost wired).
    ...(hostLink instanceof InboundHostLink
      ? { attachHost: (socket, hostId, o) => hostLink.attach(socket, hostId, o) }
      : {}),
    ...(opts.helloTimeoutMs !== undefined ? { helloTimeoutMs: opts.helloTimeoutMs } : {}),
    ...(opts.surfaceKeepalive !== undefined ? { surfaceKeepalive: opts.surfaceKeepalive } : {}),
    onCallResponse: (surfaceId, event) => callOrchestrator.handleResponse(surfaceId, event),
  }));

  broadcastSettings = (event) => void wsHub.sendToAll(event);
  broadcastNotifications = (unread) =>
    void wsHub.sendToAll({ type: 'notifications.changed', unread });
  // Catch the host build being published after this server started — see
  // WsHub.recheckHostVersions. Cheap: one small file read per tick.
  const expireUnreported = () => {
    const gone = registry.expireUnreportedHosts(Date.now(), UNREPORTED_HOST_TTL_MS);
    if (gone.length > 0) log.warn({ hostIds: gone }, 'removed hosts that never reported in');
  };
  expireUnreported();
  const unreportedSweep = setInterval(expireUnreported, 10 * 60_000);
  unreportedSweep.unref();
  const hostRecheck = setInterval(() => wsHub.recheckHostVersions(), 30_000);
  hostRecheck.unref();
  app.addHook('onClose', async () => {
    clearInterval(hostRecheck);
    clearInterval(unreportedSweep);
  });

  // spec/03 § Cross-chat tools: relay an agent's `patch.spawn` to the host
  // it names, answer `patch.list_chats.request` from the account-wide chat
  // mirror and `patch.activity.request` by reading every host's chat logs
  // (only the server sees every host's chats).
  // Voice timers and alarms (spec/16 § Timers and alarms): the server holds the
  // state so a timer outlives the voice session that set it. Devices are told
  // over their control socket, apps and displays over the surface socket.
  const timersDataDir = accountDir;
  const ringPhones = async (t: Timer): Promise<void> => {
    const account = registry.getAccount();
    if (!account) return;
    const tokens = [
      ...new Set(registry.listPushTokenRecords(account.accountId).map((r) => r.token)),
    ];
    if (tokens.length === 0) return;
    try {
      await pushBackend.send(tokens, {
        title: t.kind === 'alarm' ? 'Alarm' : 'Timer',
        body: t.label !== '' ? `${t.label} is done` : 'Time is up',
        data: { kind: 'timer', timerId: t.id },
        urgent: true,
        urgentSound: true,
      });
    } catch (err) {
      log.error({ err, timerId: t.id }, 'timers: could not push the ring to the phones');
    }
  };
  const timers = new TimerService({
    logger: log.child({ component: 'timers' }),
    timeZone: () => accountZone(accountSettings?.current() ?? DEFAULT_SETTINGS),
    ...(timersDataDir ? { file: join(timersDataDir, 'timers.json') } : {}),
    ...(opts.nowMs ? { now: opts.nowMs } : {}),
    onChanged: (all) => {
      deviceControl?.syncTimers(all);
      void wsHub.sendToAll({ type: 'timers.changed', timers: all });
    },
    // A phone that is put away holds no live connection: wake it (spec/16).
    onRing: (t) => void ringPhones(t),
  });
  registerTimerRoutes(app, { registry, timers });
  // Screens (spec/16 § Screens): the server holds what each screen shows.
  const screens = new ScreenService({
    logger: log.child({ component: 'screens' }),
    timeZone: () => accountZone(accountSettings?.current() ?? DEFAULT_SETTINGS),
    ...(timersDataDir ? { file: join(timersDataDir, 'screens.json') } : {}),
    screens: () =>
      registry
        .listSurfaces()
        .filter(
          (s) =>
            (s.surfaceKind === 'screen' || s.surfaceKind === 'tv') &&
            !registry.isRevoked(s.surfaceId),
        )
        .map((s) => ({ id: s.surfaceId, label: s.label })),
    isOnline: (id) => deviceControl?.list().some((d) => d.deviceId === id) ?? false,
    onChanged: (id) => deviceControl?.syncScreen(id),
    onCardsChanged: () => {
      deviceControl?.syncScreens();
      void wsHub.sendToAll({ type: 'cards.changed', cards: screens.allCards() });
    },
    ...(opts.nowMs ? { now: opts.nowMs } : {}),
  });
  registerCardRoutes(app, { registry, screens });
  // The TV (spec/16 § TV): bedtime, PIN, and the commands sent to it.
  const tvs = (): { id: string; label: string }[] =>
    registry
      .listSurfaces()
      .filter((s) => s.surfaceKind === 'tv' && !registry.isRevoked(s.surfaceId))
      .map((s) => ({ id: s.surfaceId, label: s.label }));
  const tv = new TvService({
    logger: log.child({ component: 'tv' }),
    timeZone: () => accountZone(accountSettings?.current() ?? DEFAULT_SETTINGS),
    quietHoursEnd: () => (accountSettings?.current() ?? DEFAULT_SETTINGS).quietHoursEnd,
    ...(timersDataDir ? { file: join(timersDataDir, 'tv.json') } : {}),
    tvs,
    isOnline: (id) => deviceControl?.list().some((d) => d.deviceId === id) ?? false,
    send: (id, frame) => deviceControl?.sendTo(id, frame) ?? false,
    screens,
    ...(opts.nowMs ? { now: opts.nowMs } : {}),
  });
  registerTvRoutes(app, {
    registry,
    tv,
    tvs,
    isOnline: (id) => deviceControl?.list().some((d) => d.deviceId === id) ?? false,
  });
  app.addHook('onClose', async () => {
    timers.close();
    screens.close();
  });
  registerCrossHostBridge({
    logger: log.child({ component: 'cross-host' }),
    timers,
    screens,
    tv,
    hostLink,
    chatRegistry,
    registry,
    activity,
    chatLogStore,
  });

  // Backfill the wsHub references on the router + orchestrator (cycle).
  (notificationRouter as unknown as { deps: { wsHub: WsHub } }).deps.wsHub = wsHub;
  (callOrchestrator as unknown as { deps: { wsHub: WsHub } }).deps.wsHub = wsHub;

  // spec/09 § Chat completion. Subscribed after the chat registry (line ~317),
  // so the mirror it reads the chat's name and status summary from has already
  // applied the very `chat.state` being handled.
  // Backfilled below for the same reason the wsHub references above are: the
  // jobs store is built much later in this function, while this notifier must
  // subscribe to the host link HERE, after the chat registry. Read through a
  // holder rather than captured, so the notifier always consults the live store.
  let jobsForCompletionGate: JobsInterface | undefined;
  const chatCompletionNotifier = new ChatCompletionNotifier({
    chats: chatRegistry,
    router: notificationRouter,
    logger: log.child({ component: 'chat-complete' }),
    // spec/08 § Action — a job's `notifyOnComplete: false` silences the
    // doorbell for the chats that job creates. Both halves are server-only
    // state: the chatId → jobId link the dispatcher records, and the stored
    // job. `jobChatLinks` is the same persisted map the sidebar's Automations
    // group reads, so a chat spawned before the last restart is still linked.
    jobs: {
      jobIdForChat: (chatId: string): string | null => jobChatLinks?.get(chatId) ?? null,
      job: (jobId: string): Job | null => jobsForCompletionGate?.get(jobId) ?? null,
    },
    // spec/09 § Chat completion — a running batch's member is silent (spec/14
    // § Batch mode); the batch's own check-in notification stands in.
    batch: {
      isSuppressedMember: (chatId: string): boolean => batchStore.isSuppressedMember(chatId),
    },
  });
  hostLink.onEvent((event) => chatCompletionNotifier.observe(event));

  // spec/09 § Waiting on you. The other half of the same doorbell: a turn that
  // stops on a permission decision or a question never reaches `idle`, so the
  // completion notifier above never sees it. Same subscription point, same
  // reason — the chat index is already up to date when this runs.
  const awaitingPermissionNotifier = new AwaitingPermissionNotifier({
    chats: chatRegistry,
    router: notificationRouter,
    logger: log.child({ component: 'awaiting-permission' }),
  });
  hostLink.onEvent((event) => awaitingPermissionNotifier.observe(event));

  // Wire the host-link → notification + reply routing.
  // A notification an agent or the host raised: logged on the bell, then routed.
  const routeNotify = (event: NotifyEvent, agentSent: boolean): void => {
    // Snoozed chats are silent everywhere, the bell included (spec/09 §
    // Snoozed chats); the router drops the delivery, this drops the log line.
    // Except what the agent chose to alert the user about (patch_notify,
    // patch_ask_human): they are not watching a snoozed chat, so that is the
    // only way they hear from it.
    const until = chatRegistry.get(event.chatId)?.snoozedUntil ?? null;
    if (!agentSent && until !== null && until > (opts.nowMs ? opts.nowMs() : Date.now())) return;
    // Agent-sent only: a call ring is not a message (spec/09 § bell).
    if (event.kind !== 'call') {
      notificationLog.add({
        chatId: event.chatId,
        message: event.message,
        importance: event.priority ?? 'normal',
        ...(event.deepLink ? { deepLink: event.deepLink } : {}),
      });
    }
    void notificationRouter.route(event, { agentSent }).catch((err: unknown) => {
      log.warn({ err: (err as Error).message }, 'notify route failed');
    });
  };
  // spec/09 § A host's update is stuck: told once, in the bell and as a notification.
  const hostUpdateStuck = new HostUpdateStuckNotifier({
    log: notificationLog,
    notify: (event) =>
      void notificationRouter.route(event).catch((err: unknown) => {
        log.warn({ err: (err as Error).message }, 'host update notify route failed');
      }),
    hostName: (hostId) => registry.hostName(hostId),
  });
  hostLink.onEvent((event) => hostUpdateStuck.observe(event));
  hostLink.onEvent((event) => {
    if (event.type === 'notify') {
      const agentSent =
        event.kind === undefined || event.kind === 'message' || event.kind === 'ask';
      routeNotify(event, agentSent);
      return;
    }
    // spec/07 § Answers after hang-up — an answer a call was owed lands once it
    // has ended; it reaches the user by the same rules as any other interrupt.
    if (event.type === 'voice.result') {
      deliverVoiceResult(event, {
        // A call's answer is not something an agent chose to alert about: a snoozed chat stays silent.
        notify: (notify) => routeNotify(notify, false),
        speak: (speak) =>
          void callOrchestrator.startCall(speak).catch((err: unknown) => {
            log.warn({ err: (err as Error).message }, 'voice result: speaking it failed');
          }),
        reach: () => (accountSettings?.current() ?? DEFAULT_SETTINGS).reach,
      });
      return;
    }
    if (event.type === 'phone.control') {
      // Experimental: relay to every connected phone. No confirmation comes
      // back, so a phone that is not connected is said so in the bell rather
      // than dropped.
      const reached = wsHub.sendToKind('mobile', event);
      if (reached === 0) {
        log.warn(
          { chatId: event.chatId, kind: event.command.kind },
          'phone.control: no phone connected',
        );
        notificationLog.add({
          chatId: event.chatId,
          message: `Could not reach your phone (${event.command.kind}): the app is not connected.`,
          importance: 'normal',
        });
      }
      return;
    }
    if (event.type === 'patch.call') {
      void callOrchestrator.startCall(event).catch((err: unknown) => {
        log.warn({ err: (err as Error).message }, 'patch.call start failed');
      });
      return;
    }
  });

  // Tear everything down on Fastify close so port-0 tests don't leak handles.
  app.addHook('onClose', async () => {
    wsHub.shutdown(opts.restartTarget?.() ?? null);
    await hostLink.close();
  });

  // ---- core endpoints ----

  app.get(
    '/api/healthz',
    {
      // Group 10 polish (DX m3): silence the per-request info log on
      // healthchecks — at 1Hz they overwhelm structured-log search.
      logLevel: 'warn',
    },
    async (): Promise<HealthzResponse> => {
      return { ok: true, version: VERSION, gitSha: GIT_SHA, loopLag: processLoopLag.summary() };
    },
  );

  // Public Android APK download. The phone can't be paired until the app is
  // installed, so this MUST be unauthenticated (like /api/healthz). The APK is
  // published to a mounted downloads dir by the APK build + delivery step; the
  // phone just opens https://<host>/api/download/patch.apk in its browser and
  // installs. NO FALLBACK: 404 (not an empty 200) when nothing is published.
  // Versioned filename in the path (patch-<sha>.apk) so each build is a NEW URL
  // AND a new download filename — otherwise the phone's browser sees the same
  // `patch.apk` and refuses to re-download / install over the cached file.
  // `patch.apk` (unversioned) is an alias for the latest, via android-latest.json. Whitelisted to
  // `patch*.apk` so `:name` can't traverse out of the downloads dir.
  //
  // `android-latest.json` (the APK sidecar, {version,gitSha,builtAt,file}) is
  // also served here — unauthenticated, symmetric with how the desktop feed
  // exposes `desktop-latest.json`. Two reasons: (1) `/api/version` already builds
  // an `/api/download/android-latest.json` link for the published APK, which used
  // to 404 because this route only allowed `patch*.apk`; (2) it gives the delivery
  // step a PUBLIC way to read back what APK the box is actually publishing and
  // assert it equals HEAD — the phone equivalent of the web/desktop drift check,
  // which is the gap that let a stale APK look current.
  app.get<{ Params: { name: string } }>(
    '/api/download/:name',
    { logLevel: 'warn' },
    async (req, reply) => {
      const name = req.params.name;
      const isApk = /^patch[A-Za-z0-9._-]*\.apk$/.test(name);
      const isSidecar = name === 'android-latest.json' || name === 'tv-latest.json';
      if (!isApk && !isSidecar) {
        return reply.code(404).send({ error: 'not found' });
      }
      // The generic `patch.apk` is an alias for the latest release, resolved via
      // the sidecar — never a file on disk (a stray one went stale at 0.1.3).
      let fileName = name;
      // `patch-tv.apk` is the same for the TV app, via tv-latest.json.
      const aliasSidecar =
        name === 'patch.apk'
          ? 'android-latest.json'
          : name === 'patch-tv.apk'
            ? 'tv-latest.json'
            : null;
      if (aliasSidecar !== null) {
        try {
          const sidecar = JSON.parse(readFileSync(join(downloadsDir, aliasSidecar), 'utf8')) as {
            file?: unknown;
          };
          if (
            typeof sidecar.file !== 'string' ||
            !/^patch[A-Za-z0-9._-]*\.apk$/.test(sidecar.file)
          ) {
            throw new Error(`${aliasSidecar} has no valid "file"`);
          }
          fileName = sidecar.file;
        } catch (err) {
          req.log.warn({ err }, `${name} alias: cannot resolve latest release`);
          return reply.code(404).send({ error: 'no such APK published' });
        }
      }
      const artifact = join(downloadsDir, fileName);
      if (!existsSync(artifact)) {
        return reply
          .code(404)
          .send({ error: isApk ? 'no such APK published' : 'no APK published' });
      }
      const reply200 = reply.code(200).header('content-length', String(statSync(artifact).size));
      if (isSidecar) {
        return reply200.header('content-type', 'application/json').send(createReadStream(artifact));
      }
      return reply200
        .header('content-type', 'application/vnd.android.package-archive')
        .header('content-disposition', `attachment; filename="${fileName}"`)
        .send(createReadStream(artifact));
    },
  );

  // Phone updates from the followed release (spec/11 § Mobile updates): the
  // update check, and one notice when a release needs a new APK.
  registerMobileUpdateRoutes(app, {
    downloadsDir,
    logger: log.child({ component: 'mobile-updates' }),
  });
  const announceDataDir = serverDir;
  if (announceDataDir) {
    const stopAnnouncing = new MobileUpdateNotifier({
      downloadsDir,
      dataDir: announceDataDir,
      repo: RELEASE_REPO,
      router: notificationRouter,
      logger: log.child({ component: 'mobile-updates' }),
    }).start();
    app.addHook('onClose', async () => stopAnnouncing());
  }

  // Whether the Mac app for this server's release is still being built; the
  // desktop shell holds its Restart prompt while it is (desktopBuild).
  // Unauthenticated like the feed it describes.
  let runLookup: { at: number; run: Promise<ReleaseRun | null> } | null = null;
  const releaseRun = (): Promise<ReleaseRun | null> => {
    // A shell asks every minute while it waits; GitHub is asked at most that often.
    if (!runLookup || Date.now() - runLookup.at > 60_000) {
      runLookup = { at: Date.now(), run: releaseRunFor(RELEASE_REPO, GIT_SHA) };
    }
    return runLookup.run.catch((err: unknown) => {
      runLookup = null;
      throw err;
    });
  };
  app.get('/api/desktop/status', { logLevel: 'warn' }, async () => {
    const build = await desktopBuild(downloadsDir, VERSION, releaseRun);
    // `pending` is what shells before the `build` answer read.
    return { build, pending: build === 'pending' };
  });

  // Public desktop-shell update feed (spec/11 § Version reporting). This is what
  // electron-updater's `generic` provider polls: it fetches `latest-mac.yml`
  // (`latest-linux.yml` from the Linux AppImage),
  // compares its `version` against the running app's, and if newer pulls the
  // matching `.zip` (using the `.blockmap` for a delta). It MUST be
  // unauthenticated — the updater runs in the Electron main process, before and
  // independently of any surface credential.
  //
  // Whitelisted to the exact artifact shapes electron-builder emits, so `:name`
  // can't traverse out of the downloads dir. NO FALLBACK: 404 when nothing is
  // published, so a misconfigured feed fails visibly instead of looking "current".
  app.get<{ Params: { name: string } }>(
    '/api/desktop/:name',
    { logLevel: 'warn' },
    async (req, reply) => {
      const name = req.params.name;
      const allowed =
        name === 'latest-mac.yml' ||
        name === 'latest-linux.yml' ||
        name === 'desktop-latest.json' ||
        name === 'desktop-linux-latest.json' ||
        /^Patch-[A-Za-z0-9._-]+\.(zip|dmg|AppImage)(\.blockmap)?$/.test(name);
      if (!allowed) {
        return reply.code(404).send({ error: 'not found' });
      }
      const artifact = join(downloadsDir, name);
      if (!existsSync(artifact)) {
        return reply.code(404).send({ error: 'no such desktop artifact published' });
      }
      const contentType = name.endsWith('.yml')
        ? 'text/yaml'
        : name.endsWith('.json')
          ? 'application/json'
          : 'application/octet-stream';
      // electron-updater's differential download asks for byte ranges of the
      // zip (guided by the .blockmap) — all the changed blocks in ONE multi-range
      // request, which it only accepts as 206 multipart/byteranges. Answering
      // with the whole file made every update a full download.
      const size = statSync(artifact).size;
      const ranges = parseByteRanges(req.headers.range, size);
      reply.header('content-type', contentType).header('accept-ranges', 'bytes');
      if (ranges === 'unsatisfiable') {
        return reply.code(416).header('content-range', `bytes */${size}`).send();
      }
      if (ranges && ranges.length > 1) {
        const multi = multipartByteRanges(artifact, ranges, size, contentType);
        return reply
          .code(206)
          .header('content-type', `multipart/byteranges; boundary=${multi.boundary}`)
          .header('content-length', String(multi.length))
          .send(multi.body);
      }
      if (ranges) {
        const range = ranges[0]!;
        return reply
          .code(206)
          .header('content-range', `bytes ${range.start}-${range.end}/${size}`)
          .header('content-length', String(range.end - range.start + 1))
          .send(createReadStream(artifact, { start: range.start, end: range.end }));
      }
      return reply
        .code(200)
        .header('content-length', String(size))
        .send(createReadStream(artifact));
    },
  );

  // Public host install + artifact channel (spec/11 § Deploy guide: "The
  // host artifacts are published to the server, which serves them with a
  // version manifest: that one channel feeds both a new host's install command
  // and every existing host's self-update").
  //
  // Unauthenticated on purpose: install route 1 is a shell command pasted into
  // a host that has nothing on it — no credential, no patch install, often
  // no account of its own yet. The pairing code is what gates joining the
  // account, and that is redeemed later, against an authenticated route.
  //
  // `install.sh` is served with the server's own public URL substituted in, so
  // the pasted one-liner needs no arguments. Everything else is whitelisted to
  // the exact shapes `pnpm build:host` emits, so `:name` cannot traverse out
  // of the downloads dir.
  for (const path of ['/api/daemon/:name', '/api/host/:name'])
    app.get<{ Params: { name: string } }>(path, { logLevel: 'warn' }, async (req, reply) => {
      // Rename phase 3a: published files carry the `host` names. The old
      // `daemon` names are still accepted here (a build or an older client may
      // ask for them) and resolve to the same files; phase 3b drops them.
      const name = req.params.name
        .replace(/^daemon-latest\.json$/, 'host-latest.json')
        .replace(/^patch-daemon-/, 'patch-host-');
      const isScript = name === 'install.sh';
      const isManifest = name === 'host-latest.json';
      const isArtifact = /^patch-(host|voice)-[A-Za-z0-9._-]+\.tar\.gz(\.sig)?$/.test(name);
      if (!isScript && !isManifest && !isArtifact) {
        return reply.code(404).send({ error: 'not found' });
      }
      const artifact = join(downloadsDir, name);
      if (!existsSync(artifact)) {
        return reply.code(404).send({ error: 'no such host artifact published' });
      }
      if (isScript) {
        // NO FALLBACK: without a public URL the pasted one-liner would fetch
        // from a placeholder, so the script keeps the placeholder and refuses
        // itself rather than the server inventing an address.
        const publicUrl = process.env['PATCH_PUBLIC_URL'] ?? process.env['PATCH_SERVER_URL'] ?? '';
        const script = readFileSync(artifact, 'utf8').replace(
          /@@PATCH_SERVER_URL@@/g,
          publicUrl.replace(/\/+$/, ''),
        );
        return reply
          .code(200)
          .header('content-type', 'text/x-shellscript; charset=utf-8')
          .send(script);
      }
      return reply
        .code(200)
        .header('content-type', isManifest ? 'application/json' : 'application/gzip')
        .header('content-length', String(statSync(artifact).size))
        .send(createReadStream(artifact));
    });

  // Public server install channel (spec/11 § Server installation): what
  // `curl <url>/install.sh | sudo sh` fetches — the installer, the release tarball
  // under a stable name, and its checksum. Unauthenticated: the box running it has
  // nothing yet. The release mirror publishes them into downloads/server-release/.
  // Whitelisted to those three names so `:name` cannot leave the directory.
  app.get<{ Params: { name: string } }>(
    '/api/server-release/:name',
    { logLevel: 'warn' },
    async (req, reply) => {
      const name = req.params.name;
      const types: Record<string, string> = {
        'install.sh': 'text/x-shellscript; charset=utf-8',
        'patch-server.tar.gz': 'application/gzip',
        'patch-server.tar.gz.sha256': 'text/plain; charset=utf-8',
      };
      const contentType = Object.hasOwn(types, name) ? types[name] : undefined;
      if (!contentType) return reply.code(404).send({ error: 'not found' });
      const artifact = join(downloadsDir, 'server-release', name);
      if (!existsSync(artifact)) {
        return reply.code(404).send({ error: 'no such server release published' });
      }
      return reply
        .code(200)
        .header('content-type', contentType)
        .header('content-length', String(statSync(artifact).size))
        .send(createReadStream(artifact));
    },
  );

  // Host liveness — after the host↔server link inversion (spec/10) the
  // host connects INTO the server's /ws; the server can no longer dial it.
  // Liveness is therefore read directly from the host WS connection state.
  //
  // Authed (E1-d5): unlike `GET /api/healthz` (public server liveness for the
  // load balancer's own probe), the host-link status is account-internal
  // operational state. We require the same surface Bearer JWT as the sibling
  // `/api/jobs` / `/api/auth/me` routes — no unauthenticated daemon-status
  // leak. NO FALLBACK: missing/invalid/revoked → 401.
  for (const path of ['/api/daemon/healthz', '/api/host/healthz'])
    app.get(
      path,
      {
        // Same as /api/healthz: don't spam structured logs at probe frequency.
        logLevel: 'warn',
      },
      async (req, reply) => {
        const account = registry.getAccount();
        if (!account) {
          return reply.code(401).send({ error: 'unauthenticated' });
        }
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return reply.code(401).send({ error: 'unauthenticated' });
        }
        const jwt = authHeader.slice('Bearer '.length).trim();
        try {
          const claims = await verifySurfaceCredential(jwt, {
            userPublicKey: account.userPublicKey,
          });
          if (registry.isRevoked(claims.surface_id)) {
            return reply.code(401).send({ error: 'unauthenticated' });
          }
        } catch {
          return reply.code(401).send({ error: 'unauthenticated' });
        }
        if (hostLink.status() === 'online') {
          return reply.code(200).send({ ok: true });
        }
        return reply.code(503).send({ ok: false, reason: 'host offline' });
      },
    );

  // The one-line install command for a target OS (spec/11 § Host
  // installation). The SERVER is its single source: a surface renders what it
  // is given and never composes the command from its own idea of the server's
  // address or of how a build is named — otherwise the command a phone shows
  // and the command the desktop shows drift apart, and both can be wrong.
  for (const path of ['/api/daemon/install-command', '/api/host/install-command'])
    app.get<{ Querystring: { os?: string } }>(path, async (req, reply) => {
      const account = registry.getAccount();
      if (!account) return reply.code(401).send({ error: 'unauthenticated' });
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return reply.code(401).send({ error: 'unauthenticated' });
      }
      try {
        const claims = await verifySurfaceCredential(authHeader.slice('Bearer '.length).trim(), {
          userPublicKey: account.userPublicKey,
        });
        if (registry.isRevoked(claims.surface_id)) {
          return reply.code(401).send({ error: 'unauthenticated' });
        }
      } catch {
        return reply.code(401).send({ error: 'unauthenticated' });
      }

      const os = req.query.os;
      if (os !== 'macos' && os !== 'linux') {
        return reply.code(400).send({
          error: 'unknown_os',
          message: `os must be "macos" or "linux" (got: ${os ?? 'none'})`,
        });
      }
      // Read the manifest the artifacts are actually served from — the same one
      // feeding a self-update — so the command can never name a build that isn't
      // published.
      const manifestPath = join(downloadsDir, 'host-latest.json');
      if (!existsSync(manifestPath)) {
        return reply.code(409).send({
          error: 'nothing_published',
          message: 'no host build has been published yet, so there is no install command to give',
        });
      }
      let manifest: { version: string; artifacts: { target: string }[] };
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as typeof manifest;
      } catch {
        return reply.code(409).send({
          error: 'manifest_unreadable',
          message: 'the published manifest could not be read',
        });
      }
      const wanted = os === 'macos' ? 'darwin-' : 'linux-';
      const targets = (manifest.artifacts ?? []).filter((a) => a.target.startsWith(wanted));
      if (targets.length === 0) {
        return reply.code(409).send({
          error: 'no_build_for_os',
          message: `the published build ${manifest.version} has no artifact for ${os}`,
        });
      }
      const publicUrl = (
        process.env['PATCH_PUBLIC_URL'] ??
        process.env['PATCH_SERVER_URL'] ??
        ''
      ).replace(/\/+$/, '');
      if (publicUrl.length === 0) {
        // NO FALLBACK: a command pointing at a placeholder would fail on the
        // host being added, with nothing to say why.
        return reply.code(409).send({
          error: 'no_public_url',
          message:
            'this server has no public URL configured, so it cannot state where a new host should fetch from',
        });
      }
      return {
        os,
        version: manifest.version,
        targets: targets.map((t) => t.target),
        command: `curl -fsSL ${publicUrl}/api/daemon/install.sh | sh`,
      };
    });

  // The host registry (spec/01 § Endpoints): every registered host with its
  // presence and what the server knows about it — the SAME roster the `auth.ok`
  // greeting carries, so REST and the wire can never disagree about which
  // hosts exist.
  //
  // Authed by a daemonKey AS WELL AS a surface credential, because a host
  // reads this to answer `patch_list_hosts` for its own chats (spec/06
  // § Cross-chat toolset) and has no surface credential to present.
  // Accepts EITHER a surface credential (a surface reading for itself) OR a
  // daemonKey (a host reading on behalf of a tool call that has no surface
  // credential to present — `patch_list_hosts`/`patch_activity`).
  const authSurfaceOrHost = async (authHeader: string | undefined): Promise<boolean> => {
    const account = registry.getAccount();
    if (!account) return false;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
    const credential = authHeader.slice('Bearer '.length).trim();
    try {
      const claims = await verifySurfaceCredential(credential, {
        userPublicKey: account.userPublicKey,
      });
      return !registry.isRevoked(claims.surface_id);
    } catch {
      // Not a surface credential — try the host's own key before refusing.
      try {
        const claims = await verifyDaemonKey(credential, {
          userPublicKey: account.userPublicKey,
        });
        // A revoked host's key must not read either.
        return (
          registry.registeredHostIds().includes(claims.daemon_id) &&
          !registry.isDaemonKeySuperseded(claims.daemon_id, claims.iat)
        );
      } catch {
        return false;
      }
    }
  };

  app.get('/api/hosts', async (req, reply) => {
    if (!(await authSurfaceOrHost(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    return {
      hosts: wsHub.hosts().map((h) => ({
        hostId: h.hostId,
        // A host that has never spoken has no self-description; report what
        // is known and do not invent a name for it.
        hostName: h.host?.hostName ?? null,
        online: h.online,
        ...(h.host?.defaultModel !== undefined ? { defaultModel: h.host.defaultModel } : {}),
        ...(h.host?.autoJobUsage !== undefined ? { autoJobUsage: h.host.autoJobUsage } : {}),
      })),
    };
  });

  // The user's own messages (`patch_activity`, spec/06 § Cross-chat toolset) —
  // the REST counterpart surfaces and the CLI call directly; a host asks the
  // same way for the ACCOUNT-WIDE case (no chat-specific routing, so no
  // cross-host relay needed). Dual-authed like `/api/hosts` above.
  app.get('/api/browser-use', async (req, reply) => {
    if (!(await authSurfaceOrHost(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    return { hosts: await browserUse.statusAll() };
  });

  app.post('/api/browser-use/:hostId/stop', async (req, reply) => {
    if (!(await authSurfaceOrHost(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const { hostId } = req.params as { hostId: string };
    try {
      return await browserUse.stop(hostId);
    } catch (err) {
      if (err instanceof HostOfflineError) {
        return reply.code(409).send({ error: 'host_offline', message: err.message });
      }
      return reply.code(502).send({
        error: 'browser_use_unavailable',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/activity', async (req, reply) => {
    if (!(await authSurfaceOrHost(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const q = req.query as Record<string, string | undefined>;
    const now = Date.now();
    const until = q.until !== undefined ? Number(q.until) : now;
    const since = q.since !== undefined ? Number(q.since) : until - 24 * 60 * 60 * 1000;
    const messagesCursor = q.messagesCursor !== undefined ? Number(q.messagesCursor) : undefined;
    const sessionsCursor = q.sessionsCursor !== undefined ? Number(q.sessionsCursor) : undefined;
    const includeSessions = q.includeSessions === '1' || q.includeSessions === 'true';
    const limit = q.limit !== undefined ? Number(q.limit) : undefined;
    if (
      !Number.isFinite(since) ||
      !Number.isFinite(until) ||
      (messagesCursor !== undefined && !Number.isFinite(messagesCursor)) ||
      (sessionsCursor !== undefined && !Number.isFinite(sessionsCursor)) ||
      (limit !== undefined && !Number.isFinite(limit))
    ) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: 'since/until/messagesCursor/sessionsCursor/limit must be numbers',
      });
    }
    try {
      return await activity.query({
        since,
        until,
        ...(messagesCursor !== undefined ? { messagesCursor } : {}),
        ...(includeSessions ? { includeSessions } : {}),
        ...(sessionsCursor !== undefined ? { sessionsCursor } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
    } catch (err) {
      return reply.code(502).send({
        error: 'activity_unavailable',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Every cross-chat tool call, account-wide (Settings → Activity — "things
  // agents did"), from the log the server keeps. Paged like `/api/activity`.
  app.get('/api/tool-log', async (req, reply) => {
    if (!(await authSurfaceOrHost(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const q = req.query as Record<string, string | undefined>;
    const now = Date.now();
    const until = q.until !== undefined ? Number(q.until) : now;
    const since = q.since !== undefined ? Number(q.since) : until - 24 * 60 * 60 * 1000;
    const cursor = q.cursor !== undefined ? Number(q.cursor) : undefined;
    const limit = q.limit !== undefined ? Number(q.limit) : undefined;
    if (
      !Number.isFinite(since) ||
      !Number.isFinite(until) ||
      (cursor !== undefined && !Number.isFinite(cursor)) ||
      (limit !== undefined && !Number.isFinite(limit))
    ) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: 'since/until/cursor/limit must be numbers',
      });
    }
    return toolLog.query({
      since,
      until,
      ...(cursor !== undefined ? { cursor } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
  });

  // Settings → Usage: account limit history (for the burndown) and per-chat
  // token totals, read through every online host and merged. A named
  // `period` (day/week/month) comes from the server's cache, so the page
  // draws at once; `since`/`until` is a live read.
  app.get('/api/usage-report', async (req, reply) => {
    if (!(await authSurfaceOrHost(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const q = req.query as Record<string, string | undefined>;
    if (q.period !== undefined) {
      if (!isUsagePeriod(q.period)) {
        return reply
          .code(400)
          .send({ error: 'invalid_input', message: 'period must be day, week or month' });
      }
      try {
        return await usageReader.cached(q.period);
      } catch (err) {
        return reply.code(502).send({
          error: 'usage_unavailable',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const now = Date.now();
    const until = q.until !== undefined ? Number(q.until) : now;
    const since = q.since !== undefined ? Number(q.since) : until - 7 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(since) || !Number.isFinite(until)) {
      return reply
        .code(400)
        .send({ error: 'invalid_input', message: 'since/until must be numbers' });
    }
    try {
      return await usageReader.query({ since, until });
    } catch (err) {
      return reply.code(502).send({
        error: 'usage_unavailable',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  /** Revoke a host and forget it everywhere (removing it, or replacing it). */
  const removeHostFromAccount = (hostId: string, by: string): void => {
    registry.removeHost(hostId);
    const linkClosed = wsHub.disconnectHostNow(hostId, () => hostLink.forget(hostId));
    // What the server held for it will never be delivered (spec/12 § Chat status).
    serverQueue.dropHost(hostId);
    const told = wsHub.removeHost(hostId);
    log.info(
      { hostId, removedBy: by, linkClosed, surfacesTold: told },
      'host removed from the account',
    );
  };

  // Remove a host from the account (Settings → Hosts → "Remove this host").
  //
  //   DELETE /api/hosts/:hostId   → 200 {ok, hosts}   | 404 unknown_host
  //
  // Surface-authenticated like the other host routes. In order: the registry
  // revokes the host's credential (so its next hello is answered
  // `auth.revoked` and it wipes its key), its live link is closed and its
  // buffered frames dropped, the hub forgets every cached report about it and
  // tells every surface `host.removed {hostId}`. The Manager's home is refused
  // with 409 `manager_home` while another host remains: the Manager never
  // moves by itself, so the user chooses the new home first (spec/06 § Changing
  // home). Chats that ran on it are left as they are: their history is the
  // account's, not the host's.
  // A closing page ends its call (spec/07 § Ending a call): the browser lets a
  // `keepalive` request outlive the page, which a socket frame does not. The same
  // request the surface would have sent on its socket, recorded the same way.
  app.post('/api/voice/end', async (req, reply) => {
    let auth;
    try {
      auth = await requireAuth(req, registry);
    } catch (e) {
      return reply
        .code((e as Error & { statusCode?: number }).statusCode ?? 401)
        .send({ error: (e as Error).message });
    }
    const body = VoiceEndCallRequestEvent.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
    wsHub.recordCallEnd(auth.surfaceId, body.data);
    return reply.code(200).send({ ok: true });
  });

  app.delete<{ Params: { hostId: string } }>('/api/hosts/:hostId', async (req, reply) => {
    let auth;
    try {
      auth = await requireAuth(req, registry);
    } catch (e) {
      return reply
        .code((e as Error & { statusCode?: number }).statusCode ?? 401)
        .send({ error: (e as Error).message });
    }
    const { hostId } = req.params;
    if (!registry.isRegisteredHost(hostId)) {
      return reply.code(404).send({
        error: 'unknown_host',
        message: `no host registered with hostId: ${hostId}`,
        hostId,
        knownHosts: registry.registeredHostIds(),
      });
    }
    try {
      removeHostFromAccount(hostId, auth.surfaceId);
    } catch (e) {
      if (e instanceof ManagerHomeError && e.code === 'is_home') {
        return reply.code(409).send({ error: 'manager_home', message: e.message, hostId });
      }
      throw e;
    }
    return { ok: true, hosts: wsHub.hosts() };
  });

  registerHostControlRoutes(app, {
    logger: log.child({ component: 'host-control-routes' }),
    registry,
    hostLink,
    claudeSettings: (hostId) => wsHub.claudeSettingsFor(hostId),
    offeredComponents: (hostId) => wsHub.offeredComponents(hostId),
  });

  registerHostReplaceRoutes(app, {
    logger: log.child({ component: 'host-replace-routes' }),
    registry,
    hostLink,
    chatRegistry,
    chatMoved: (chatId, hostId) => serverQueue.hostFactsChanged(chatId, hostId),
    chatLogStore,
    idGenerator,
    broadcastChatState: (state) => wsHub.broadcastChatState(state),
    removeHost: removeHostFromAccount,
    hosts: () => wsHub.hosts(),
    jobs: () => jobs,
    ...(opts.hostReplaceTimeoutMs !== undefined ? { timeoutMs: opts.hostReplaceTimeoutMs } : {}),
  });

  // Apply a host's available update (`patch hosts update --host`).
  //
  //   POST /api/hosts/update  {hostId, force?}  → 202 {ok, hostId}
  //                                              | 400 hostId_required | 404 unknown_host | 503 host_offline
  //
  // The CLI called this path and the server never had it, so naming another
  // host failed with route-not-found. It relays the same `host.update` frame a
  // surface's "Update now" sends; the host installs the newest published build.
  app.post<{ Body: { hostId?: string; force?: boolean } | undefined }>(
    '/api/hosts/update',
    async (req, reply) => {
      let auth;
      try {
        auth = await requireAuth(req, registry);
      } catch (e) {
        return reply
          .code((e as Error & { statusCode?: number }).statusCode ?? 401)
          .send({ error: (e as Error).message });
      }
      const hostId = req.body?.hostId;
      if (typeof hostId !== 'string' || hostId.length === 0) {
        return reply
          .code(400)
          .send({ error: 'hostId_required', message: 'name the host this applies to' });
      }
      if (!registry.isRegisteredHost(hostId)) {
        return reply.code(404).send({
          error: 'unknown_host',
          message: `no host registered with hostId: ${hostId}`,
          hostId,
          knownHosts: registry.registeredHostIds(),
        });
      }
      if (!hostLink.isOnline(hostId)) {
        return reply
          .code(503)
          .send({ error: 'host_offline', message: `${hostId} is offline`, hostId });
      }
      const force = req.body?.force === true;
      hostLink.sendTo(hostId, auth.surfaceId, {
        type: 'host.update',
        hostId,
        ...(force ? { force: true } : {}),
      });
      log.info({ hostId, requestedBy: auth.surfaceId, force }, 'host update requested');
      return reply.code(202).send({ ok: true, hostId });
    },
  );

  // Renaming a host is SERVER-owned, even when the CLI naming it runs on
  // that very host (spec/17 § Hosts and the CLI). The registry holds the
  // name, so it must be written here and pushed to every surface — a
  // daemon-local write would leave other surfaces stale.
  for (const route of ['/api/hosts/rename']) {
    app.post<{ Body: { hostId?: string; hostName?: string } }>(route, async (req, reply) => {
      const account = registry.getAccount();
      if (!account) return reply.code(401).send({ error: 'unauthenticated' });
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return reply.code(401).send({ error: 'unauthenticated' });
      }
      try {
        const claims = await verifySurfaceCredential(authHeader.slice('Bearer '.length).trim(), {
          userPublicKey: account.userPublicKey,
        });
        if (registry.isRevoked(claims.surface_id)) {
          return reply.code(401).send({ error: 'unauthenticated' });
        }
      } catch {
        return reply.code(401).send({ error: 'unauthenticated' });
      }

      const hostId = req.body?.hostId;
      if (typeof hostId !== 'string' || hostId.length === 0) {
        return reply
          .code(400)
          .send({ error: 'hostId_required', message: 'name the host this applies to' });
      }
      if (!registry.registeredHostIds().includes(hostId)) {
        // Named, not swallowed — acting on an unregistered host is the
        // failure the host-addressing gate exists to prevent.
        return reply.code(404).send({
          error: 'unknown_host',
          message: `no host registered with hostId: ${hostId}`,
          hostId,
          knownHosts: registry.registeredHostIds(),
        });
      }

      const hostName = req.body?.hostName;
      if (typeof hostName !== 'string' || hostName.trim().length === 0) {
        // A host must always have a name; an empty rename is refused.
        return reply
          .code(400)
          .send({ error: 'invalid_name', message: 'a host name cannot be empty' });
      }
      registry.setHostName(hostId, hostName.trim());
      // The host keeps its own self-description in step (and persists the
      // rename so a restart does not revert it); every surface is told too.
      hostLink.sendTo(hostId, 'server', {
        type: 'host.rename',
        hostId,
        hostName: hostName.trim(),
      });
      wsHub.sendToAll({ type: 'host.rename', hostId, hostName: hostName.trim() });
      return { ok: true, hosts: wsHub.hosts() };
    });
  }

  // Authed: what every layer of Patch is running, and where they disagree
  // (spec/11 § Version reporting). Backs the desktop/web "Version & updates"
  // panel. Authed rather than public because it enumerates the account's linked
  // devices and the builds they're on — `/api/healthz` stays the public probe.
  //
  // Deliberately re-reads the mounted web-dist and the downloads dir on EVERY
  // request, so the panel's "Check now" reflects the box as it is right now.
  const surfaceAuthorised = async (authHeader: string | undefined): Promise<boolean> => {
    const account = registry.getAccount();
    if (!account || !authHeader || !authHeader.startsWith('Bearer ')) return false;
    try {
      const claims = await verifySurfaceCredential(authHeader.slice('Bearer '.length).trim(), {
        userPublicKey: account.userPublicKey,
      });
      return !registry.isRevoked(claims.surface_id);
    } catch {
      return false;
    }
  };

  // "Update everything": the server, then every host, move to the newest
  // release, whatever the switch says. The hold returns once all are on it.
  app.post('/api/update-all', async (req, reply) => {
    if (!(await surfaceAuthorised(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    log.info({ running: VERSION }, 'update everything requested');
    updateControl.requestUpdateAll();
    return reply.code(202).send({ ok: true });
  });

  // Which release channel this server follows: stable (default) or dev, which
  // includes prereleases. `off` stays an operator choice (`patch-server channel off`);
  // this route only moves between the two a user may pick, and refuses to touch off.
  app.put('/api/release-channel', async (req, reply) => {
    if (!(await surfaceAuthorised(req.headers.authorization))) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const wanted = (req.body as { channel?: unknown } | null)?.channel;
    if (wanted !== 'stable' && wanted !== 'dev') {
      return reply.code(400).send({ error: 'channel must be "stable" or "dev"' });
    }
    const dir = serverDir;
    if (readChannel(dir) === 'off') {
      return reply.code(409).send({
        error: 'this server has updates turned off by its operator (patch-server channel)',
      });
    }
    writeChannel(dir, wanted);
    log.info({ channel: wanted }, 'release channel changed');
    return reply.send({ channel: wanted });
  });

  const updateAllDone = setInterval(() => {
    if (!updateControl.updateAllPending()) return;
    const available = readAvailableRelease(downloadsDir)?.version ?? null;
    if (available && isNewer(available, VERSION)) return;
    const behind = wsHub
      .hosts()
      .filter((h) => h.online && h.host?.hostVersion && h.host.hostVersion !== VERSION);
    if (behind.length > 0) return;
    log.info({ version: VERSION }, 'update everything finished: server and hosts are in step');
    updateControl.clearUpdateAll();
  }, 30_000);
  updateAllDone.unref();
  app.addHook('onClose', async () => clearInterval(updateAllDone));

  app.get('/api/version', async (req, reply) => {
    const account = registry.getAccount();
    if (!account) return reply.code(401).send({ error: 'unauthenticated' });
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    try {
      const claims = await verifySurfaceCredential(authHeader.slice('Bearer '.length).trim(), {
        userPublicKey: account.userPublicKey,
      });
      if (registry.isRevoked(claims.surface_id)) {
        return reply.code(401).send({ error: 'unauthenticated' });
      }
    } catch {
      return reply.code(401).send({ error: 'unauthenticated' });
    }

    const hostBuild = wsHub.getHostBuild();
    const report = buildVersionReport({
      now: new Date(),
      server: {
        version: VERSION,
        gitSha: GIT_SHA,
        // The server image is stamped at build time by the Docker build; when it
        // isn't (dev), report null rather than inventing an instant.
        builtAt: process.env['PATCH_BUILT_AT'] ?? null,
        startedAt: serverStartedAt,
        serverSha: SERVER_SHA,
      },
      web: webRootPath ? readWebLayer(webRootPath) : null,
      daemon: hostBuild
        ? {
            version: hostBuild.version,
            gitSha: hostBuild.gitSha ?? null,
            builtAt: hostBuild.builtAt ?? null,
            online: hostLink.status() === 'online',
          }
        : null,
      // Per host, from each one's own `host.host` report — so drift
      // BETWEEN hosts is visible instead of collapsing into one number.
      hosts: wsHub.hosts().map((h) => ({
        hostId: h.hostId,
        hostName: h.host?.hostName ?? null,
        online: h.online,
        version: h.host?.hostVersion ?? null,
        gitSha: h.host?.gitSha ?? null,
        builtAt: h.host?.builtAt ?? null,
      })),
      release: {
        available: readAvailableRelease(downloadsDir)?.version ?? null,
        channel: readChannel(serverDir),
        autoUpdate: updateControl.isAutoUpdate(),
        updating: updateControl.updateAllPending(),
      },
      desktop: readPublishedArtifact(
        downloadsDir,
        'desktop-latest.json',
        (file) => `/api/desktop/${file}`,
      ),
      android: readPublishedArtifact(
        downloadsDir,
        'android-latest.json',
        (file) => `/api/download/${file}`,
      ),
      clients: presence.snapshot().map((p) => ({
        surfaceId: p.surfaceId,
        surfaceKind: p.surfaceKind,
        online: p.online,
        lastSeenAt: new Date(p.lastHeartbeat).toISOString(),
        version: p.build?.version ?? 'unknown',
        gitSha: p.build?.gitSha ?? null,
        builtAt: p.build?.builtAt ?? null,
      })),
    });
    return reply.code(200).send(report);
  });

  // ---- WebSocket hub ----
  wsHub.register(app);

  // ---- cross-host audio relay (spec/07 § Voice is a per-host capability) ----
  // `/audio/:sessionId` used to be reverse-proxied straight past the server to
  // the co-located host's own port — fine for a single host, but a chat on
  // any OTHER registered host was unreachable through it (its host only
  // dials out; it is never the target of an inbound connection). Every
  // session now routes through here, resolved by whichever host the token
  // mint recorded it for.
  const audioSessionRouter = new AudioSessionRouter();
  app.addHook('onClose', async () => {
    audioSessionRouter.clear();
  });
  const audioCalls = registerAudioRelayRoute(app, {
    logger: log.child({ component: 'audio-relay' }),
    router: audioSessionRouter,
    hostLink,
    audioRelayHostFor: (hostId) => wsHub.audioRelayHost(hostId),
    takeSpeech: (sessionId) => {
      const text = pendingDeviceSpeech.get(sessionId);
      pendingDeviceSpeech.delete(sessionId);
      return text;
    },
  });

  // ---- chat REST routes ----
  registerChatRoutes(app, {
    artifactsDir: process.env['PATCH_ARTIFACTS_DIR'] ?? join(accountDir, 'artifacts'),
    continueChat: (chatId, surfaceId) => wsHub.forwardContinue(chatId, surfaceId),
    logger: log.child({ component: 'chat-routes' }),
    registry,
    hostLink,
    chatRegistry,
    composerDrafts,
    composerAttachments,
    attachmentsDir,
    chatLogStore,
    idGenerator,
    accountReport: (hostId, backendId) => wsHub.accountReport(hostId, backendId),
    hostTakesClear: (hostId) => wsHub.hostManagerClear(hostId),
    broadcastChatState: (event) => wsHub.broadcastChatState(event),
    // The account's default model, applied to any spawn that names none. Read
    // per request so a change in Settings reaches the next spawn.
    ...(accountSettings
      ? {
          defaultModel: (): string =>
            accountSettings.current().defaultModel ?? DEFAULT_SETTINGS.defaultModel,
        }
      : {}),
    ...(opts.spawnErrorWaitMs !== undefined ? { spawnErrorWaitMs: opts.spawnErrorWaitMs } : {}),
  });

  // ---- batch REST routes (spec/14 § Batch mode) ----
  registerBatchRoutes(app, { registry, store: batchStore, notifier: batchNotifier });

  // ---- folder registry REST route (spec/04 § Folders) ----
  registerFolderRoutes(app, {
    logger: log.child({ component: 'folder-routes' }),
    registry,
    folderRegistry,
    hostLink,
    idGenerator,
  });

  // ---- chat search REST (spec/03 § Chat search) ----
  registerChatSearchRoutes(app, {
    logger: log.child({ component: 'chat-search-routes' }),
    registry,
    hostLink,
    chatRegistry,
    chatLogStore,
  });

  // ---- host files REST (spec/03 § Host files) ----
  const hostFiles = registerHostFilesRoutes(app, {
    logger: log.child({ component: 'host-files-routes' }),
    registry,
    hostLink,
    idGenerator,
  });

  // ---- MCP Apps REST (SEP-1865) ----
  registerMcpAppRoutes(app, {
    logger: log.child({ component: 'mcp-app-routes' }),
    registry,
    hostLink,
    idGenerator,
  });

  // ---- voiceprints for enrolment (spec/16 § Who is speaking) ----
  registerVoiceprintRoutes(app, {
    logger: log.child({ component: 'voiceprint-routes' }),
    registry,
    hostLink,
    idGenerator,
    homeHostId: () => managerHome.current(),
  });

  // ---- one blob's bytes (spec/04 § History — blobs) ----
  // The other half of replay sending references instead of tool-output
  // bodies: where a body comes from once a reader opens that row.
  registerBlobRoutes(app, {
    logger: log.child({ component: 'blob-routes' }),
    chatRegistry,
    hostLink,
    chatLogStore,
    idGenerator,
  });

  // ---- read aloud: a message spoken by the owning host's AI voice ----
  registerTtsRoutes(app, {
    logger: log.child({ component: 'tts-routes' }),
    registry,
    chatRegistry,
    hostLink,
    idGenerator,
  });

  // ---- linked chats: provider switch, move, a session that is gone (spec/04 § Provider switches) ----
  registerChatContinueRoutes(app, {
    logger: log.child({ component: 'chat-continue-routes' }),
    accountDir,
    registry,
    hostLink,
    chatRegistry,
    chatLogStore,
    newChatDrafts,
    idGenerator,
  });

  // ---- provider keys REST, shared across every host (spec/02 § Provider keys) ----
  if (accountSettings)
    registerSettingsRoutes(app, {
      registry,
      shared: accountSettings,
      acpLogins,
      ...(opts.exchangeClaudeCode ? { exchangeClaudeCode: opts.exchangeClaudeCode } : {}),
      ...(opts.listenForClaudeSignIn ? { listenForClaudeSignIn: opts.listenForClaudeSignIn } : {}),
      ...(opts.chatgptDevice ? { chatgptDevice: opts.chatgptDevice } : {}),
      ...(opts.mcpOAuth ? { mcpOAuth: opts.mcpOAuth } : {}),
      ...(opts.nowMs ? { now: opts.nowMs } : {}),
    });

  // ---- link preview REST route (spec/14 § Message links) ----
  registerLinkPreviewRoutes(app, {
    logger: log.child({ component: 'link-preview-routes' }),
    registry,
  });

  // ---- link summary REST route (spec/14 § Message links — Summarise) ----
  registerLinkSummaryRoutes(app, {
    logger: log.child({ component: 'link-summary-routes' }),
    registry,
    hostLink,
    idGenerator,
    settings: () => accountSettings?.current() ?? DEFAULT_SETTINGS,
  });

  // ---- client crash reports (phone error boundary / native crash) ----
  const issueFiler = new IssueFiler({
    dataDir: serverDir,
    logger: log.child({ component: 'issue-filer' }),
    repo: process.env.PATCH_ISSUE_REPO ?? ISSUE_REPO_DEFAULT,
    token: process.env.PATCH_ISSUE_GITHUB_TOKEN,
    version: VERSION,
  });
  errorSink.current = (args) => {
    const first = args[0];
    const err =
      first instanceof Error
        ? first
        : typeof first === 'object' && first !== null
          ? ((first as { err?: unknown }).err ?? (first as { error?: unknown }).error)
          : undefined;
    const msg = args.find((a): a is string => typeof a === 'string');
    const message = err instanceof Error ? err.message : (msg ?? '');
    if (message === '') return;
    // A phone crash is filed by its route as a `client-crash` report with its own
    // message and stack; its error log line would otherwise file a second issue.
    if (typeof first === 'object' && first !== null && 'clientCrash' in first) return;
    issueFiler.reportAuto({
      kind: 'server-error',
      message: msg && err instanceof Error ? `${msg}: ${err.message}` : message,
      stack: err instanceof Error ? err.stack : undefined,
      surface: 'server',
    });
  };
  // A turn that fails on the host is logged on the host, not here, so file it
  // from the event the host sends the surfaces.
  hostLink.onEvent((event, from) => {
    const report = hostTurnFailureReport(event, from);
    if (report) issueFiler.reportAuto(report);
  });
  app.addHook('onReady', async () => {
    // Anything queued when the last process died (an uncaught exception) files now.
    void issueFiler.flush().catch(() => undefined);
  });
  registerIssueFilerRoutes(app, { filer: issueFiler, registry });
  registerClientCrashRoutes(app, {
    logger: log.child({ component: 'client-crash-routes' }),
    registry,
    dataDir: serverDir,
    issueFiler,
  });

  // ---- secrets REST routes (spec/15 § Secrets) ----
  registerWebBotAuthRoutes(app, {
    hostLink,
    registry,
    settings: () => accountSettings?.current() ?? DEFAULT_SETTINGS,
    keyB64: () => {
      if (!accountSettings) throw new Error('Web Bot Auth identity store is unavailable');
      return accountSettings.webBotAuthKey();
    },
  });
  registerSecretsRoutes(app, {
    logger: log.child({ component: 'secrets-routes' }),
    registry,
    secretsRegistry,
    hostLink,
    idGenerator,
  });

  registerNotificationLogRoutes(app, { registry, log: notificationLog });

  // ---- group 11 notification REST + webhook routes ----
  registerNotificationRoutes(app, {
    logger: log.child({ component: 'notification-routes' }),
    registry,
    hostLink,
    presence,
    wsHub,
    ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    idGenerator,
  });

  // ---- DEV/TEST diagnostic seams for TD1 (special threads) ----
  // HARD-GATED: only mounted off-production AND when a dev seam was enabled
  // (PATCH_DEV_DIAG=1). Each route also requires the internalToken header.
  // Never reachable in a production deployment.
  if (
    process.env.NODE_ENV !== 'production' &&
    devDiagEnabled &&
    opts.internalToken &&
    opts.internalToken.length >= 16
  ) {
    registerDevDiagRoutes(app, {
      logger: log.child({ component: 'dev-diag' }),
      hostLink,
      internalToken: opts.internalToken,
      idGenerator,
      callOrchestrator,
      wsHub,
    });
  }

  // ---- voice session token mint (group 13) ----
  // The internalToken is used as the HMAC secret; surfaces present the
  // returned token to the host's audio WSS where the same secret verifies.
  if (opts.internalToken && opts.internalToken.length >= 16) {
    registerVoiceTokenRoute(app, {
      logger: log.child({ component: 'voice-token' }),
      registry,
      chatRegistry,
      internalToken: opts.internalToken,
      isHostOnline: (hostId) => hostLink.isOnline(hostId),
      recordSessionHost: (sessionId, hostId) => audioSessionRouter.record(sessionId, hostId),
      ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    });
    // Voice devices connect here, not to a host (spec/16 § Connection model).
    deviceControl = registerDeviceControlRoute(app, {
      logger: log.child({ component: 'device-control' }),
      timers,
      screens,
      tv,
      queueSpeech: (sessionId, text) => {
        pendingDeviceSpeech.set(sessionId, text);
        // A device that never joins must not leave its text behind.
        setTimeout(() => pendingDeviceSpeech.delete(sessionId), 5 * 60_000).unref();
      },
      registry,
      chatRegistry,
      internalToken: opts.internalToken,
      isHostOnline: (hostId) => hostLink.isOnline(hostId),
      recordSessionHost: (sessionId, hostId) => audioSessionRouter.record(sessionId, hostId),
      ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    });
  }

  // ---- voice-note upload (spec/07 § End-to-end voice transport) ----
  // Unlike the token mint above, the note route needs no HMAC secret — it
  // round-trips the clip to the host (Whisper owner) and injects the
  // transcript as a chat.input. Always mounted.
  registerVoiceNoteRoute(app, {
    logger: log.child({ component: 'voice-note' }),
    registry,
    chatRegistry,
    hostLink,
    idGenerator,
    ...(opts.voiceNoteTimeoutMs !== undefined
      ? { transcribeTimeoutMs: opts.voiceNoteTimeoutMs }
      : {}),
    ...(opts.directSpeechTimeoutMs !== undefined
      ? { directSpeechTimeoutMs: opts.directSpeechTimeoutMs }
      : {}),
  });

  // ---- composer attachments (spec/14 & spec/15 § Composer) ----
  // Upload (multipart) → server stores a serving-copy + round-trips the bytes to
  // the host for Claude to read by path; GET serves the stored copy back for
  // inline rendering. Attachments live under `<dataDir>/attachments` (override
  // with PATCH_ATTACHMENTS_DIR), mirroring the jobs/registry dataDir ownership.
  registerAttachmentRoutes(app, {
    logger: log.child({ component: 'attachments' }),
    registry,
    chatRegistry,
    hostLink,
    idGenerator,
    attachmentsDir,
    newChatDraftAttachmentsDir,
    composerAttachments,
    newChatAttachments,
  });

  // ---- artifacts (spec/14 § Artifacts) ----
  // The host publishes a page over the link; the server stores it and serves
  // it from an unguessable URL in an opaque origin. Artifacts live under
  // `<dataDir>/artifacts` (override with PATCH_ARTIFACTS_DIR).
  registerArtifactRoutes(app, {
    logger: log.child({ component: 'artifacts' }),
    hostLink,
    registry,
    artifactsDir: process.env['PATCH_ARTIFACTS_DIR'] ?? join(accountDir, 'artifacts'),
  });

  // ---- pads (spec/14 § Pads) ----
  // Design spaces the agents start and the user edits; `<dataDir>/pads` (override
  // with PATCH_PADS_DIR). Signed links share the artifacts' secret.
  const captureStore = new CaptureStore(join(accountDir, 'captures'));
  registerCaptureRoutes(app, { registry, store: captureStore });
  registerPadRoutes(app, {
    captures: captureStore,
    logger: log.child({ component: 'pads' }),
    hostLink,
    registry,
    chatRegistry,
    idGenerator,
    publicUrl: () => process.env['PATCH_PUBLIC_URL'] ?? process.env['PATCH_SERVER_URL'] ?? '',
    padsDir: process.env['PATCH_PADS_DIR'] ?? join(accountDir, 'pads'),
    secretDir: process.env['PATCH_ARTIFACTS_DIR'] ?? join(accountDir, 'artifacts'),
  });

  // ---- auth + presence REST routes ----
  registerAuthRoutes(app, {
    logger: log.child({ component: 'auth-routes' }),
    ...(opts.locateIp ? { locateIp: opts.locateIp } : {}),
    registry,
    isDeviceOnline: (id) => deviceControl?.list().some((d) => d.deviceId === id) ?? false,
    deviceFirmware: (id) => deviceControl?.list().find((d) => d.deviceId === id)?.fwVersion,
    checkManagerFolder: (path) =>
      managerFolderProblem(
        {
          managerHostId: specialThreadHost,
          hostName: (id) => registry.hostName(id),
          isOnline: (id) => hostLink.isOnline(id),
          hostFiles,
        },
        path,
      ),
    ...(opts.dataDir ? { localAdminToken: ensureLocalAdminToken(serverDir) } : {}),
    presence,
    speechEngines,
    ...(opts.internalToken ? { internalToken: opts.internalToken } : {}),
    ...(opts.relay ? { relay: opts.relay } : {}),
    ...(opts.relay
      ? {}
      : {
          directSlots:
            opts.directSlots ??
            new DirectSlotClaimer(
              serverDir,
              process.env['PATCH_RELAY_URL'] ?? DEFAULT_RELAY_URL,
              () => process.env['PATCH_PUBLIC_URL'] ?? process.env['PATCH_SERVER_URL'] ?? '',
            ),
        }),
    joinHost: {
      publicUrl: () => process.env['PATCH_PUBLIC_URL'] ?? process.env['PATCH_SERVER_URL'] ?? '',
      // The same manifest the artifacts are served from, so a command can never
      // name a build that is not published.
      hostVersion: () => {
        const path = join(downloadsDir, 'host-latest.json');
        if (!existsSync(path)) return null;
        const v = (JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }).version;
        return typeof v === 'string' && v.length > 0 ? v : null;
      },
      // The release those files were mirrored from: its tag names where the
      // installer for a relay-only command is published, dev and stable alike.
      releaseTag: () => readMirrorState(downloadsDir)?.tag ?? null,
      // Why the server could not check for releases, when it could not.
      releaseProblem: () => releaseCheckProblem(),
    },
    hostLink,
    ...(accountSettings ? { accountSettings } : {}),
    // A changed default model reaches every host that is up; one that is down
    // is corrected by the `host.host` reconcile when it comes back.
    terminateSurface: (surfaceId: string) => wsHub.terminateSurface(surfaceId),
    broadcast: (event) => wsHub.sendToAll(event),
    pushSignInRequest: ({ label, place }) =>
      notificationRouter.route({
        type: 'notify',
        chatId: 'signin-request',
        kind: 'signin-request',
        channel: 'push',
        message: `${signInQuestion(label)}${place === null ? '' : ` Near ${place}.`} Open Patch to answer.`,
        priority: 'urgent',
      }),
    ...(hostLink instanceof InboundHostLink
      ? {
          terminateHost: (hostId: string): boolean =>
            wsHub.disconnectHostNow(hostId, () => hostLink.terminateHostSocket(hostId)),
        }
      : {}),
    ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    ...(opts.pairingNonceStore ? { nonceStore: opts.pairingNonceStore } : {}),
  });

  // ---- relay status (spec/10 § Relay) ----
  // What Settings shows under remote access: whether devices can reach this
  // server through the relay right now, and what a new one would be told.
  app.get('/api/relay', async (req, reply) => {
    try {
      await requireAuth(req, registry);
    } catch (e) {
      return reply
        .code((e as Error & { statusCode?: number }).statusCode ?? 401)
        .send({ error: (e as Error).message });
    }
    if (!opts.relay) return reply.code(200).send({ enabled: false });
    return reply.code(200).send({ enabled: true, ...opts.relay.info(), ...opts.relay.status() });
  });

  // ---- jobs system (group 9 task B) ----
  // Jobs DATA lives on the server (persisted at <dataDir>/jobs/*.json).
  // The cross-chat tools on the host (`patch_job_*`) hop through the
  // host-link to this same JobsInterface — see packages/server/README.md.
  let jobs: JobsInterface;
  let cronScheduler: CronScheduler;
  let recurrenceScheduler: RecurrenceScheduler;
  let jobDispatcher: JobDispatcher;
  // Jobs always use the same dataDir as the registry; if the caller
  // injects a registry directly (tests), we read it back from there.
  const jobsDataDir = accountDir;
  if (!jobsDataDir) {
    throw new Error('build(): dataDir required for jobs (NO FALLBACKS)');
  }
  if (opts.jobsStore) {
    jobs = opts.jobsStore;
  } else {
    // Default: watch the jobs dir in production (when caller passes
    // dataDir explicitly). Tests pass a registry directly and don't need
    // the chokidar watcher; they'd accumulate fs handles otherwise.
    const watchDefault = opts.dataDir !== undefined;
    jobs = new JobStore({
      dataDir: jobsDataDir,
      logger: log.child({ component: 'job-store' }),
      watch: opts.jobsWatch ?? watchDefault,
    });
  }
  // The completion notifier's job gate (wired above, before the host-link
  // subscription order mattered) reads the store through here.
  jobsForCompletionGate = jobs;

  const jobAlerts = new JobAlerts(
    jobsDataDir,
    (jobId) => jobs.get(jobId)?.name ?? null,
    log.child({ component: 'job-alerts' }),
  );
  const jobLogs = new JobLogs(jobsDataDir, {
    onRun: (entry) => {
      if (jobAlerts.onRun(entry)) {
        // The sidebar banner is also a bell entry, linking the job and the run.
        const status = entry.status === 'gate-error' ? 'gate-error' : 'dispatch-error';
        const name = jobs.get(entry.jobId)?.name ?? entry.jobId;
        notificationLog.add({
          message: `${name}: ${describeFailure(status, entry.error ?? '').reason}`,
          importance: 'normal',
          jobId: entry.jobId,
          runTs: entry.ts,
        });
      }
    },
  });
  jobDispatcher = new JobDispatcher({
    dataDir: jobsDataDir,
    hostLink,
    logger: log.child({ component: 'job-dispatcher' }),
    // The dispatcher writes every fire's run entry, from the outcome the host
    // reports back (spec/08 ## Execution model step 6).
    logs: jobLogs,
    // A fire waiting on a host that is down or asleep is announced once it is
    // 10 minutes late, naming the host and how long it has been due.
    onLate: lateFireHandler(notificationLog),
    timeZone: () => accountZone(accountSettings?.current() ?? DEFAULT_SETTINGS),
    // `ensure` (upsert) actions key on whether their persistent chat already
    // exists in the registry mirror to decide spawn-vs-message.
    chatExists: (chatId) => chatRegistry.get(chatId) !== undefined,
    // A `message` action's host is the host its target chat lives on — that is
    // the host whose reachability decides send-vs-buffer.
    chatHost: (chatId) => chatRegistry.get(chatId)?.hostId ?? null,
    chatModel: (chatId) => chatRegistry.get(chatId)?.model ?? null,
    // After a restart the mirror is empty until each host re-announces its
    // chats, so an `ensure` miss before that is "unknown", not "missing".
    hostReported: (hostId) => chatRegistry.hasSynced(hostId),
    // Script and gate fires carry their trigger event to hosts that take it.
    hostTakesPayload: (hostId) => wsHub.takesScriptPayload(hostId),
    // The concurrency gate holds a slot until its chat stops working, and
    // reconciles slots that outlived a restart against this same mirror
    // (spec/08 ## Concurrency).
    chatPhase: (chatId) => turnPhase(chatRegistry.get(chatId)?.chatStatus) ?? null,
    // Records the chatId→jobId link at the exact moment a `spawn` action
    // allocates a fresh chatId, so the sidebar's Automations group
    // (spec/14 § Sidebar) can tag it before the host even confirms.
    chatLinks: jobChatLinks,
    // The account's job default model (`jobDefaultModel`), used unless the job names its own. Read
    // per fire, not captured once, so a change in Settings reaches the next
    // fire rather than waiting for a server restart. Only the settings store's
    // absence (a test with no dataDir) leaves it unset.
    ...(accountSettings
      ? {
          defaultModel: (): string =>
            accountSettings.current().jobDefaultModel ?? DEFAULT_SETTINGS.jobDefaultModel,
          // The autonomy prompt every fire carries unless its job overrides it
          // (spec/08 § Autonomy prompt). Per fire, for the same reason.
          autonomyPrompt: (): string => accountSettings.current().jobAutonomyPrompt,
        }
      : {}),
    // Retires a one-off job once one of its fires settles ok (spec/08
    // § One-off jobs). The dispatcher is where the host's own outcome lands,
    // and the store is the only writer of `expiredAt`.
    jobs,
  });
  cronScheduler = new CronScheduler({
    jobs,
    dispatcher: jobDispatcher,
    logs: jobLogs,
    logger: log.child({ component: 'cron-scheduler' }),
  });
  cronScheduler.start();
  // spec/08 § Wake host — jobs with `wakeHost` get their macOS host woken
  // ahead of each fire; a host that cannot is reported, not assumed.
  const hostWaker = new HostWaker({
    jobs,
    hostLink,
    logger: log.child({ component: 'host-waker' }),
    nextRun: (jobId) => cronScheduler.nextRun(jobId),
    hostFor: (job) =>
      job.action.type === 'message'
        ? (chatRegistry.get(job.action.chatId)?.hostId ?? null)
        : job.action.hostId,
    onFailure: ({ job, hostId, error }) => {
      void notificationRouter
        .route({
          type: 'notify',
          chatId: `job_${job.id}`,
          message: `${job.name}: host ${hostId ?? 'unknown'} could not schedule its wake — ${error}`,
          priority: 'normal',
        })
        .catch((err: unknown) => {
          log.warn({ err: (err as Error).message }, 'wake-failure notify failed');
        });
    },
  });
  hostWaker.start();
  // spec/08 § Chat watches — a watch goes with its chat and at its expiry.
  const chatWatchReaper = new ChatWatchReaper({
    jobs,
    chatStatus: (chatId) => chatRegistry.get(chatId)?.status,
    logger: log.child({ component: 'chat-watch-reaper' }),
  });
  chatWatchReaper.start();
  recurrenceScheduler = new RecurrenceScheduler({
    jobs,
    dispatcher: jobDispatcher,
    logs: jobLogs,
    logger: log.child({ component: 'recurrence-scheduler' }),
  });
  recurrenceScheduler.start();

  // ---- DEV/TEST diagnostic seam for TD2 (triggers & jobs) ----
  // HARD-GATED: only mounted off-production AND when PATCH_JOBS_DIAG=1, with a
  // valid internalToken. Lets the TD2 e2e fire a cron job's action synchronously
  // (no minute-long wall-clock wait) through the real scheduler path. Webhooks
  // and offline buffering have their own real seams; this is the only one cron
  // needs. Never reachable in a production deployment.
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env['PATCH_JOBS_DIAG'] === '1' &&
    opts.internalToken &&
    opts.internalToken.length >= 16
  ) {
    registerJobsDiagRoutes(app, {
      logger: log.child({ component: 'jobs-diag' }),
      cronScheduler,
      internalToken: opts.internalToken,
    });
  }

  // Bridge the host's RemoteJobsStore RPC over the host-link.
  const detachJobsBridge = attachJobsRpcBridge({
    link: hostLink,
    jobs,
    logs: jobLogs,
    logger: log.child({ component: 'jobs-rpc-bridge' }),
  });

  // A host's own CLI and agents list/reorder the shared accounts over the link.
  const detachAccountsBridge = accountSettings
    ? attachAccountsRpcBridge({
        link: hostLink,
        shared: accountSettings,
        logger: log.child({ component: 'accounts-rpc-bridge' }),
      })
    : undefined;

  // A host's own CLI manages patch through the link, with no paired credential.
  const detachApiBridge = attachApiRpcBridge({
    link: hostLink,
    app,
    registry,
    logger: log.child({ component: 'api-rpc-bridge' }),
  });

  // ...and tails the account's events the same way (`patch logs`).
  const detachEventsBridge = attachEventsRpcBridge({
    link: hostLink,
    onBroadcast: (tap) => wsHub.onBroadcast(tap),
    logger: log.child({ component: 'events-rpc-bridge' }),
  });

  registerJobRoutes(app, {
    logger: log.child({ component: 'jobs-routes' }),
    registry,
    jobs,
    chatRegistry,
    jobLogs,
    jobAlerts,
    jobCounts: (jobId) => jobDispatcher.counts(jobId),
    nextFires: (job) => {
      const t = job.trigger;
      if (t.type === 'cron') {
        const next = cronScheduler.nextRun(job.id);
        if (!next) return [null, null];
        const after = new Cron(t.expression, {
          timezone: t.timezone ?? 'UTC',
          domAndDow: true,
        }).nextRuns(1, next)[0];
        return [next, after ?? null];
      }
      if (t.type === 'recurrence') {
        const next = nextOccurrence(t.rrule, t.timezone, new Date());
        return [next, next ? nextOccurrence(t.rrule, t.timezone, next) : null];
      }
      return [null, null];
    },
    dispatcher: jobDispatcher,
    hostLink,
    idGenerator,
    ...(opts.recurrenceTranslateTimeoutMs !== undefined
      ? { recurrenceTranslateTimeoutMs: opts.recurrenceTranslateTimeoutMs }
      : {}),
  });
  registerWebhookRoutes(app, {
    jobs,
    dispatcher: jobDispatcher,
    logs: jobLogs,
    logger: log.child({ component: 'webhooks' }),
  });
  registerTodoistRoutes(app, {
    jobs,
    dispatcher: jobDispatcher,
    logs: jobLogs,
    logger: log.child({ component: 'todoist' }),
  });

  // ---- message hooks (spec/20-hooks.md) ----
  // Same dataDir split as jobs: data lives on the server, `/data/hooks/*.json`.
  let hooks: HooksInterface;
  if (opts.hooksStore) {
    hooks = opts.hooksStore;
  } else {
    hooks = new HookStore({
      dataDir: jobsDataDir,
      logger: log.child({ component: 'hook-store' }),
      watch: opts.hooksWatch ?? opts.dataDir !== undefined,
    });
  }
  const hookRunner = new HookRunner({
    hooks,
    hostLink,
    logger: log.child({ component: 'hook-runner' }),
    idGenerator,
  });
  registerHookRoutes(app, {
    logger: log.child({ component: 'hooks-routes' }),
    registry,
    hooks,
    chatRegistry,
    runner: hookRunner,
  });

  // Tear down on close.
  app.addHook('onClose', async () => {
    hostWaker.stop();
    chatWatchReaper.stop();
    cronScheduler.stop();
    recurrenceScheduler.stop();
    jobDispatcher.close();
    detachJobsBridge();
    detachAccountsBridge?.();
    detachApiBridge();
    detachEventsBridge();
    if (jobs instanceof JobStore) await jobs.close();
    if (hooks instanceof HookStore) await hooks.close();
  });

  // ---- /app SPA mount ----
  const here = dirname(fileURLToPath(import.meta.url));
  // A configured SPA that is not there is a broken install, never "no SPA": the
  // /app routes would silently not exist and every surface would get a JSON
  // "route not found" (2026-09-30, while /api/healthz reported ok).
  const configuredWeb = process.env.PATCH_WEB_DIST;
  if (configuredWeb && !existsSync(join(configuredWeb, 'index.html'))) {
    throw new Error(
      `PATCH_WEB_DIST=${configuredWeb} has no index.html — refusing to start without the SPA`,
    );
  }
  const candidates = [
    opts.webDistDir,
    process.env.PATCH_WEB_DIST,
    join(here, '..', '..', 'web', 'dist'),
    join(here, '..', '..', '..', 'web', 'dist'),
    '/app/web/dist',
  ].filter((p): p is string => Boolean(p));
  const webRoot = candidates.find((p) => existsSync(p));
  if (webRoot) {
    webRootPath = webRoot;
    const webRootAbs = resolvePath(webRoot);
    const indexHtmlPath = join(webRoot, 'index.html');
    // Read PER REQUEST, never once at boot. `deploy/web-dist` is a live
    // bind-mount: `pnpm ship web` rsyncs a new build under a running server, so
    // a shell cached here would keep pointing surfaces at the previous build's
    // bundle — which the new dist no longer contains.
    const readIndexHtml = (): string => {
      const html = readFileSync(indexHtmlPath, 'utf8');
      // The served bundle hash — surfaces compare it on auth.ok and live-reload
      // when a deploy changed it (spec/14 § Live updates).
      appBundleVersion = /assets\/index-[A-Za-z0-9_-]+\.js/.exec(html)?.[0];
      return html;
    };
    readIndexHtml();
    // The hash told to surfaces on auth.ok must come from disk at that moment.
    // `/app/` and `/app/index.html` are served by the static plugin, not by
    // readIndexHtml, so after a `ship web` rsync under a running server the
    // cached hash stayed on the old bundle: every reload booted the new one,
    // saw a "different" hash from the server, and offered Update Patch again.
    readServedBundleVersion = () => {
      readIndexHtml();
      return appBundleVersion;
    };
    // Helmet + static plugin scoped to /app/* via a Fastify child context.
    // Helmet on /api/* would CSP-block legitimate JSON tooling — we keep
    // it tightly scoped here.
    await app.register(async (scope) => {
      await scope.register(helmetPlugin, {
        contentSecurityPolicy: {
          directives: {
            defaultSrc: [`'self'`],
            scriptSrc: [`'self'`],
            styleSrc: [`'self'`, `'unsafe-inline'`],
            fontSrc: [`'self'`, 'data:'],
            // A call the page runs with OpenAI itself posts its WebRTC offer to OpenAI
            // (spec/07 § Direct provider sessions). The page never sees an account key.
            connectSrc: [`'self'`, 'wss:', 'https://api.openai.com'],
            // `blob:` is REQUIRED for composer attachment previews: a picked /
            // pasted / screenshot-captured image is shown from a
            // URL.createObjectURL(blob) before upload. Without it the CSP blocks
            // the <img> and the thumbnail renders broken (the sent image works
            // because it's served same-origin from /api/chats/:id/attachment).
            imgSrc: [`'self'`, 'data:', 'blob:'],
          },
        },
        xContentTypeOptions: true,
        // Same-origin framing only: Pads photograph a screen by loading it in an
        // off-screen frame of the app itself (spec/14 § Pads).
        frameguard: { action: 'sameorigin' },
        referrerPolicy: { policy: 'no-referrer' },
        // Don't enable COEP — would break Monaco editor (group 19).
        crossOriginEmbedderPolicy: false,
      });
      await scope.register(staticPlugin, {
        root: webRoot,
        prefix: '/app/',
        // `sendFile` on the reply is what the wildcard handler below uses to
        // serve files that appeared AFTER this plugin snapshotted its routes.
        decorateReply: true,
        wildcard: false,
        // Cache policy that makes a new deploy land on an ordinary reload
        // (spec/11 § SPA cache headers): the content-hashed build assets are
        // immutable (their name changes on rebuild, so cache them forever);
        // index.html is NEVER cached, so every load fetches the current
        // document and with it the current bundle.
        cacheControl: false,
        setHeaders: (res, servedPath) => {
          if (servedPath.endsWith('.html')) {
            res.setHeader('cache-control', 'no-store');
            if (servedPath.endsWith('screen.html')) {
              res.setHeader('content-security-policy', SCREEN_PAGE_CSP);
            }
          } else if (servedPath.includes('/assets/')) {
            res.setHeader('cache-control', 'public, max-age=31536000, immutable');
          }
        },
      });
      scope.get('/app', async (_req, reply) => {
        return reply
          .code(200)
          .header('cache-control', 'no-store')
          .type('text/html; charset=utf-8')
          .send(readIndexHtml());
      });
      scope.get('/app/*', async (req, reply) => {
        // Unreachable: String#split always returns a non-empty array, so
        // `[0]` is never undefined for any input (including '').
        /* v8 ignore next */
        const url = req.url.split('?')[0] ?? '';
        const rel = decodeURIComponent(url.replace(/^\/app\//, ''));
        // @fastify/static runs with `wildcard: false`, so it registered one
        // route per file that existed at BOOT. A `ship web` rsync into the live
        // mount adds new content-hashed files under a running server, and those
        // reach this handler instead. Resolve against disk per request so they
        // are served, rather than being reported as a client route.
        const candidate = resolvePath(webRootAbs, rel);
        const insideRoot = candidate === webRootAbs || candidate.startsWith(webRootAbs + sep);
        if (rel && insideRoot && existsSync(candidate) && statSync(candidate).isFile()) {
          return reply.sendFile(rel);
        }
        // A build asset that is NOT on disk means a broken or half-finished
        // deploy — never a client route (the SPA router owns no path under
        // /app/assets/). Serving the shell here answers a <script> request with
        // 200 text/html: the browser silently renders nothing, and prod looks
        // healthy while the app is a blank window. Fail loudly instead.
        if (rel.startsWith('assets/') || rel.startsWith('models/')) {
          return reply
            .code(404)
            .header('cache-control', 'no-store')
            .type('text/plain; charset=utf-8')
            .send(`patch: ${rel} is not present in the deployed build\n`);
        }
        // SPA fallback → the (never-cached) index.html for any client route.
        return reply
          .code(200)
          .header('cache-control', 'no-store')
          .type('text/html; charset=utf-8')
          .send(readIndexHtml());
      });
    });
  }

  app.get('/', async (_req, reply) => {
    return reply.code(302).header('location', '/app/').send();
  });

  app.addHook('onClose', async () => {
    callOrchestrator.shutdown();
  });

  return {
    app,
    registry,
    presence,
    hostLink,
    wsHub,
    chatRegistry,
    serverQueue,
    composerDrafts,
    viewPosition,
    newChatDrafts,
    composerAttachments,
    newChatAttachments,
    folderRegistry,
    jobs,
    jobDispatcher,
    hooks,
    hookRunner,
    cronScheduler,
    recurrenceScheduler,
    notificationRouter,
    notificationLog,
    callOrchestrator,
    batchStore,
    batchNotifier,
    managerFinished,
    chatLogStore,
    hostInbox,
    issueFiler,
    checkVoiceFirmware: async () => (await deviceControl?.checkFirmware()) ?? 0,
    audioCalls,
  };
}
