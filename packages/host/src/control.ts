// Loopback HTTP control plane for the host.
//
// Listens on a Unix-domain socket at ~/.patch/daemon.sock. Two cohabiting
// surfaces:
//
//   1. Local CLI (`/chats/*`) — auth-gated by PATCH_DAEMON_LOCAL_KEY.
//   2. Cross-chat tool MCP child (`/internal/*`) — NO AUTH (per
//      spec/02-host.md: "Daemon, MCP child, and `claude` query all run as
//      the same user on the same host, on a loopback socket"). The UDS is
//      chmod 0600 and the only writers in the process tree are the host
//      and its own MCP children.
//
// `/internal/*` exposes the per-tool primitives the patch-tools MCP server
// dials into. Each tool has a thin Fastify route with a zod-validated body.

import { expandHome } from './expandHome.js';
import { accountTimeZone } from './accountTime.js';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readdirSync, readFileSync, statSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, resolve, join, sep } from 'node:path';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import { z } from 'zod';
import { imageSize } from './imageSize.js';
import {
  BACKEND_IDS,
  MeetingAgentNotesEdit,
  PhoneCommand,
  ReminderEvery,
  isReservedSpecialThread,
  TimersRequestEvent,
  ScreensRequestEvent,
  withSpokenTimes,
  spokenTime,
} from '@patch/wire';
import type {
  HostAccountEvent,
  TimerRequest,
  ScreenRequest,
  ClaudeMemoryEntry,
  HostInfoEvent,
  HealthzResponse,
  HostBackend,
  WireEvent,
} from '@patch/wire';
import { processLoopLag } from '@patch/wire/loop-lag';
import { FolderNotFoundError } from './chat/errors.js';
import type { Daemon } from './chatRunner.js';
import { type SpawnChatOptions } from './sendOptions.js';
import { ChatNotFoundError, NoModelCatalogueError } from './chat/errors.js';
import { ChatStateMap } from './chatState.js';
import { createChatCommands } from './link/chatCommands.js';
import {
  JobNotFoundError,
  JobCreate as JobCreateSchema,
  JobUpdate as JobUpdateSchema,
  JobsLinkOfflineError,
  type AsyncJobsInterface,
  type JobCreateBody,
} from './jobs-interface.js';
import { parseDelayMs } from '@patch/wire';
import {
  ArtifactInputError,
  MAX_ARTIFACT_BYTES,
  MAX_VIEW_IMAGE_BYTES,
  MAX_VIEW_PDF_BYTES,
  MAX_VIEW_VIDEO_BYTES,
  MAX_VIEW_FILE_BYTES,
  artifactIdFor,
  resolveArtifactPath,
  resolveViewFilePath,
  toDocument,
  type PublishArtifact,
  type ViewFileKind,
} from './artifacts.js';
import { buildPreviewHtml, previewable } from './viewFilePreview.js';
import type { ServerEventsClient } from './serverEventsClient.js';
import { PadInputError, bundleDir, saveCapture, type PadRequest } from './pads.js';
import {
  AccountRefError,
  resolveAccountRef,
  type AccountsRpc,
  type ServerApiRpc,
} from './accountsClient.js';
import {
  BrowserNotInstalledError,
  RefNotFoundError,
  BrowserStoppedError,
  TabNotFoundError,
  type BrowserManager,
  type BrowserProfile,
  TabInHandoffError,
  AppBrowserUnavailableError,
  UserDrivingError,
  UserHandedBackError,
} from './browser.js';
import type { BrowserService } from './browserService.js';
import { RateLimiter } from './rate-limit.js';
import { GIT_SHA, VERSION } from './version.js';
import { RemoteRelayError } from './remote-relay.js';
import { createChatDelivery } from './chatDelivery.js';
import {
  Refusal,
  chatFailure,
  createRouteKit,
  errorMessage,
  linkFailure,
  parse,
  parseCli,
  refuse,
  relayFailure,
  replyRefusal,
} from './controlRoute.js';
import { probeFolderAccess } from './folderAccess.js';
import { OPEN_CHATS_PAGE, filterOpen, pageOpenChats } from './audio/chatLookup.js';

/** A stop refused because the chat's provider does not declare interrupt (spec/02 § Provider adapters). */
type DocOutcome<V> = { ok: true; value: V } | { ok: false; code: string; message: string };
const ChatIdBody = z.object({ chatId: z.string().min(1) }).strict();
const PathBody = z.object({ path: z.string().min(1) }).strict();
const ComponentBody = z.object({ componentId: z.string().min(1) }).strict();

const INTERRUPT_UNSUPPORTED = {
  error: 'capability_unsupported',
  message: "interrupting a turn is not supported by this chat's provider",
} as const;

/**
 * A cross-host `patch_spawn` the NAMED host refused (or never answered).
 * Carries that host's own error code so the tool call fails with the real
 * reason instead of reporting a chat that was never created.
 */
export class RemoteSpawnError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RemoteSpawnError';
  }
}

/**
 * Validate the `?limit=` query for the jobs runs/webhooks tail routes.
 * Defense-in-depth alongside the CLI's client-side `parseLimit`: a malformed
 * value (e.g. `abc`) must NOT slip through as `NaN` and reach the downstream
 * jobs store, where it previously caused an unhandled 500. NO FALLBACK — a bad
 * limit is a 400 with an actionable message, never a silent default.
 */
function parseRunsLimit(
  raw: string | undefined,
): { ok: true; value: number } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, value: 50 };
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    return { ok: false, message: `--limit must be a positive integer (got ${raw})` };
  }
  return { ok: true, value: Math.min(5000, n) };
}

export interface BuildOptions {
  logger?: boolean;
  /** When provided, exposes the host action interface; otherwise endpoints 503. */
  daemon?: Daemon;
  /**
   * The bearer key gating EVERY route on this socket except `/healthz`
   * (spec/02 § Control IPC). Minted by the host on each start and written to
   * `~/.patch/local.key`; the CLI reads that file and the MCP child is handed
   * the value in its environment. Absent → every gated route 401s, which is
   * the safe direction: the socket carries the tool endpoints that spawn
   * chats, fire notifications and edit jobs, all with the host user's
   * authority.
   */
  localKey?: string;
  /**
   * The user's edits of Patch tools' descriptions (spec/06 § Tool prompts),
   * read on each request so the tools process a turn starts sees the current set.
   */
  toolPromptOverrides?: () => Record<string, string>;
  /** Jobs store backing patch_job_*. Production: RemoteJobsStore. Tests: MemoryJobsStore. */
  jobs?: AsyncJobsInterface;
  /** Optional upstream emit hook — used to surface cross-chat tool events for audit. */
  emitWire?: (event: WireEvent) => void;
  /** Whether Settings → Experimental features is on (gates patch_phone). */
  experimentalPhoneControl?: () => boolean;
  /**
   * Is another host linked right now (spec/03 § Cross-chat tools: "A call
   * naming an offline host returns an error to the calling agent, naming the
   * host, within the turn")? Production wires the roster the server pushes;
   * when unset, cross-host calls are refused as unsupported rather than
   * silently landing on this host.
   */
  isHostOnline?: (hostId: string) => boolean;
  /**
   * Spawn a chat on ANOTHER host: emits the `patch.spawn` frame and resolves
   * with that host's own `patch.spawn.response` (spec/03 § Cross-chat
   * tools). Rejects with a `RemoteSpawnError` when the target refused or never
   * answered — the tool call is part of a turn in progress, so it must resolve
   * to a real outcome. When unset the endpoint 503s: a cross-host spawn with
   * nothing to carry the answer back would be a silent success.
   */
  spawnOnRemoteHost?: (req: {
    host: string;
    sourceChatId: string;
    folder: string;
    model?: string;
    prompt?: string;
    preferredAccountId?: string;
  }) => Promise<{ chatId?: string }>;
  /**
   * The shared accounts, over the server link: list, and change order or
   * strategy. Backs `patch_list_accounts` and the CLI's `accounts` commands on
   * this host. Unset, those endpoints 503.
   */
  accountsRpc?: AccountsRpc;
  /**
   * One REST call to the server over the link, for the host's own CLI
   * (`/server-api`). Unset, that endpoint 503s.
   */
  serverApi?: ServerApiRpc;
  /**
   * The account's event stream over the link, for the host's own CLI
   * (`/server-events`, newline-delimited JSON). Unset, that endpoint 503s.
   */
  serverEvents?: Pick<ServerEventsClient, 'subscribe'>;
  /**
   * The accounts this host holds for the backend a model runs on (Claude
   * when no model is named), so `account` on a spawn can be a label.
   */
  heldAccounts?: (model: string | undefined) => Array<{ id: string; label: string }>;
  /**
   * The account-wide chat list, each entry naming the host it lives on
   * (spec/03 § Cross-chat tools). Only the server sees every host's chats,
   * so production wires an RPC to it.
   */
  listAccountChats?: (
    sourceChatId: string,
    scope?: 'archived' | 'all' | 'open',
  ) => Promise<Array<{ chatId: string; hostId: string } & Record<string, unknown>>>;
  /**
   * `patch_set_timer` and friends: the server-held timer store, the same one the
   * voice reaches. Resolves with the sentence to return; rejects with a refusal.
   */
  timers?: (req: TimerRequest) => Promise<string>;
  /**
   * `patch_show_on_screen` and friends: what the server holds for each screen.
   * Resolves with the sentence to return; rejects with a refusal.
   */
  screens?: (req: ScreenRequest) => Promise<string>;
  /**
   * `patch_search_chats`: search every chat on the account, answered by the
   * server from its chat index and record.
   */
  searchAccountChats?: (
    sourceChatId: string,
    query: string,
    limit?: number,
  ) => Promise<{
    results: unknown[];
    truncated: boolean;
    chatsWithoutLog: number;
  }>;
  /**
   * `patch_activity` (spec/06 § Cross-chat toolset): the user's own messages
   * for `[since, until]`, gathered server-side from every host's chat logs
   * — there is no per-chat host to resolve (unlike peek/history/send_to).
   */
  getActivity?: (
    sourceChatId: string,
    since: number,
    until: number,
    messagesCursor?: number,
    limit?: number,
    includeSessions?: boolean,
    sessionsCursor?: number,
  ) => Promise<{
    messages: unknown[];
    messagesTruncated: boolean;
    nextMessagesCursor?: number;
    /** Present only when sessions were asked for. */
    chatSessions?: unknown[];
    sessionsTruncated?: boolean;
    nextSessionsCursor?: number;
  }>;
  /**
   * Whether this host runs the Manager. When it does not, a local copy of a
   * reserved special thread is stale (the Manager moved), so patch_send_to /
   * patch_stop addressed to one skip it and relay to the host that does run
   * it. Unset means "do not special-case".
   */
  runsManager?: () => boolean;
  /**
   * `patch_peek` (spec/03 § Cross-chat tools): the server's answer from its own
   * record and chat status, for a chat on any host, online or not. Rejects
   * with a `RemoteRelayError` when the server does not know the chat or
   * cannot be reached. Unset, the tool answers 503.
   */
  peekFromServer?: (req: {
    sourceChatId: string;
    targetChatId: string;
    limit?: number;
  }) => Promise<{ chat_state: unknown; events: unknown[]; truncated: boolean }>;
  /** `patch_history`'s sibling to `peekFromServer`, same contract. */
  historyFromServer?: (req: {
    sourceChatId: string;
    targetChatId: string;
    fromSeq?: number;
    limit?: number;
  }) => Promise<{ events: WireEvent[]; nextFromSeq?: number }>;
  /**
   * `patch_send_to`'s cross-host sibling. Resolves once the OWNING host has
   * acknowledged the message was queued into its chat — same NO FALLBACK
   * contract as the other two: a host that no longer has the chat, or
   * never did, answers with a real error rather than a queued-nowhere ok.
   */
  sendToRemoteChat?: (req: {
    sourceChatId: string;
    targetChatId: string;
    message: string;
    /** The id the message is delivered under, so its reply can be found by it. */
    localId: string;
    voicePrefix?: string;
    /** A visible caller brings the recipient into view; hidden automation does not. */
    revealTarget: boolean;
  }) => Promise<{ hostName: string } | undefined>;
  /**
   * `patch_stop`'s cross-host sibling: resolves once the OWNING host has
   * stopped the chat, rejects with its real error otherwise.
   */
  stopRemoteChat?: (req: { sourceChatId: string; targetChatId: string }) => Promise<void>;
  /**
   * Backs `patch_artifact` (spec/14 § Artifacts): hands the page to the server,
   * which owns the public origin, and resolves with the URL it is served from.
   * Production wires `ArtifactPublisher.publish`; when unset the endpoint 503s.
   * NO FALLBACK — an unwired publisher is a config error, never a pretend URL.
   */
  publishArtifact?: PublishArtifact;
  /**
   * Backs `patch_pad_*` (spec/14 § Pads): create/update/reply/list over the
   * server link. Production wires `PadClient.request`; unset, the endpoint 503s.
   */
  padRequest?: PadRequest;
  /** Backs `patch_meeting_notes`: the chat agent changing its meeting's notes. Returns the chip label. Unset, the endpoint 503s. */
  meetingAgentEdit?: (chatId: string, edit: MeetingAgentNotesEdit) => string;
  /** Test hook for the rate limiter. */
  rateLimiter?: RateLimiter;
  /** Structured logger for tool-call accounting. */
  toolLogger?: (entry: {
    tool: string;
    callerChatId?: string;
    targetChatId?: string;
    durationMs: number;
    ok: boolean;
    err?: string;
  }) => void;
  /**
   * Invoked by POST /stop (spec/02-host.md Control IPC). Shuts the host
   * process down. When unset the endpoint 503s — the in-process test harness
   * has nothing to stop.
   */
  onShutdown?: () => void;
  /**
   * The host-scoped controls this host owns (spec/02 § Control IPC). The CLI's
   * default host is the host it runs on, so every host control must work
   * over this socket without a round trip through the server — the same
   * operations the `host.*` wire frames drive, reachable locally. Unwired →
   * those routes 503 rather than pretending the control does not exist.
   *
   * The four host controls the SERVER owns (mint a registration code, rename,
   * revoke) are deliberately absent: they are HTTP even when the CLI
   * runs on the host itself.
   */
  host?: {
    /** Same content as this host's `host.host` report. */
    describe: () => HostInfoEvent;
    folders: {
      snapshot: () => { roots: string[]; recent: string[] };
      add: (path: string) => void;
      remove: (path: string) => boolean;
    };
    backends: {
      list: () => HostBackend[];
      /** The shared accounts as this host sees them, with the usage it last read. */
      accounts: () => HostAccountEvent['accounts'];
    };
    /** This host's catalogue across its backends, with per-backend errors. */
    models: () => Promise<{
      models: { id: string; label: string; backend: string }[];
      errors?: { backend: string; message: string }[];
    }>;
    components: {
      install: (componentId: string) => void;
      remove: (componentId: string) => void;
    };
    /** This host's Claude Code settings.json and memory entries (spec/02 § Claude Code settings). */
    claudeSettings: {
      snapshot: () => { settingsJson: string; memories: ClaudeMemoryEntry[] };
      /** Replace settings.json. Throws InvalidSettingsJsonError, named. */
      set: (text: string) => void;
      /** Throws InvalidMemoryRefError / MemoryNotFoundError, named. */
      deleteMemory: (project: string, file: string) => void;
    };
    /** Apply an available host update (spec/02 § Self-update). */
    update: () => Promise<{ applied: boolean; message: string; deferred?: boolean }>;
  };
  /**
   * Live host→server link diagnostics + the spec/12 link-drop control
   * (spec/12 ## Host → server disconnect, ## Observability). Exposes
   * `/internal/diag/link` (GET status + offline-buffer occupancy) and
   * `/internal/diag/drop-link` (POST: drop the upstream socket while the host
   * stays alive, so outbound events buffer and reconnect fires). Wired to the
   * real `ServerLink` in production (index.ts); unset in the in-process control
   * smoke tests, where the routes 503. NOT a fallback — reports/acts on real
   * link state only.
   */
  serverLink?: {
    diagnostics: () => { online: boolean; bufferSize: number; bufferMaxPerChat: number };
    dropLink: () => boolean;
    /**
     * Push `count` synthetic outbound events for `chatId` into the offline
     * buffer via the real EventBuffer, exercising the spec/12 bounded-buffer
     * cap/drop/warn on the running host. Backs `/internal/diag/flood-buffer`
     * so D3-5 is observable live (an organic, rate-limited flood is infeasible
     * against the running app). Returns the post-push total buffer size.
     */
    floodBuffer: (chatId: string, count: number) => number;
  };
  /**
   * Speak a `patch_call` message into an app voice call that is already open,
   * returning false when none is (spec/07 § Agent-initiated voice). Unset in
   * the in-process control smoke tests, which run no audio server; production
   * always wires it.
   */
  interruptOpenCall?: (text: string) => boolean;
  /** Backs `patch_end_call`: hang up the open app call on a chat. Unset in smoke tests. */
  endOpenCall?: (chatId: string, goodbye?: string) => Promise<boolean>;
  /**
   * Agents can call you (Settings → Voice calls), from the last settings
   * snapshot. Off: `patch_call` rings nothing and says so. Unset reads as on.
   */
  agentsCanCall?: () => boolean;
}

const SendToBody = z
  .object({
    chatId: z.string().min(1),
    message: z.string().min(1),
    voicePrefix: z.string().optional(),
    /** Goal to arm on the recipient chat (spec/04 § Goals). Local recipients only. */
    goal: z.string().min(1).optional(),
    /** The sender has been told the target is archived and still wants to wake it. */
    confirmArchived: z.boolean().optional(),
    // Required, not optional: the MCP child always bakes this from its own
    // PATCH_CHAT_ID (packages/host/src/mcp.ts) — it is not an agent-supplied
    // tool argument, so an agent can't omit it, and nothing else in this
    // codebase calls this no-auth UDS endpoint. A request arriving without
    // one is a caller bypassing the MCP wrapper entirely; reject it loudly
    // (NO FALLBACK) instead of defaulting to an untraceable reveal.
    callerChatId: z.string().min(1),
    /**
     * Idempotency key — host dedupes on `(chatId, localId)`. When omitted
     * we synthesise via `crypto.randomUUID()` so retries from the MCP child
     * don't double-deliver. See group 10 BLOCKER B2.
     */
    localId: z.string().min(1).max(128).optional(),
  })
  .strict();

const EndCallBody = z
  .object({
    /** When omitted, the calling chat's call is ended. */
    chatId: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// spec/04 § Send back. The MCP child bakes both ids from PATCH_CHAT_ID /
// PATCH_BRANCH_ID — `patch_send_back` always self-targets the calling branch.
const SendBackBody = z
  .object({
    chatId: z.string().min(1),
    branchId: z.string().min(1),
  })
  .strict();

// spec/14 § Document editor, step 2 of 3. `path` is relative to the calling
// chat's own folder — the MCP child bakes `chatId` from PATCH_CHAT_ID, so
// these three always act on the calling chat, never another one.
const DocSuggestBody = z
  .object({
    chatId: z.string().min(1),
    path: z.string().min(1),
    find: z.string().min(1),
    replace: z.string(),
  })
  .strict();
const DocCommentBody = z
  .object({
    chatId: z.string().min(1),
    path: z.string().min(1),
    anchor: z.string(),
    text: z.string().min(1),
  })
  .strict();
const DocReplyBody = z
  .object({
    chatId: z.string().min(1),
    path: z.string().min(1),
    threadId: z.string().min(1),
    text: z.string().min(1),
  })
  .strict();

// Word import/export (spec/14 § Document editor, step 3 of 3).
const DocConvertBody = z.object({ chatId: z.string().min(1), path: z.string().min(1) }).strict();
const DocExportBody = z
  .object({
    chatId: z.string().min(1),
    path: z.string().min(1),
    format: z.enum(['docx', 'pdf', 'md']),
  })
  .strict();

function wakeSummary(rec: {
  fireAt: number;
  every?: number | undefined;
  notAfter?: number | undefined;
  message: string;
}) {
  return {
    fireAt: rec.fireAt,
    fireAtSpoken: spokenTime(rec.fireAt, Date.now(), accountTimeZone()),
    ...(rec.every !== undefined ? { everyMs: rec.every } : {}),
    ...(rec.notAfter !== undefined
      ? { notAfterSpoken: spokenTime(rec.notAfter, Date.now(), accountTimeZone()) }
      : {}),
    message: rec.message,
  };
}

// spec/02 § Self-wake. The MCP child bakes `chatId` from PATCH_CHAT_ID, so a
// wake always self-targets the calling chat. `patch_loop` posts here too —
// same primitive, `every` is the one extra field that turns it into a loop
// (`02-host.md` § Self-wake) — there is no separate internal route for it.
const WakeBody = z
  .object({
    chatId: z.string().min(1),
    message: z.string().min(1),
    /** Relative delay ("10m", "1h30m", "90s", "PT10M", or seconds). */
    in: z.union([z.string(), z.number()]).optional(),
    /** Absolute fire time (ISO 8601). Exactly one of `in`/`at`/`every`-alone. */
    at: z.string().optional(),
    /**
     * Recurring interval (same duration grammar as `in`). Present = a loop:
     * the host re-arms on every fire instead of clearing (`patch_loop`).
     */
    every: z.union([z.string(), z.number()]).optional(),
    /** Optional validity cutoff (ISO 8601) — drop the wake if it fires past this. */
    notAfter: z.string().optional(),
  })
  .strict();

const WakeCancelBody = z.object({ chatId: z.string().min(1) }).strict();

// patch_watch_webhook / _list / _cancel (spec/08 § Chat watches). `chatId` is
// baked in by the MCP child, so a watch only ever belongs to the calling chat.
const WebhookWatchBody = z
  .object({
    chatId: z.string().min(1),
    /** An existing webhook job to tap; omitted creates a new hook for this watch. */
    jobId: z.string().min(1).optional(),
    /** JSONata over `{ payload, now }`; omitted delivers everything. */
    filter: z.string().min(1).optional(),
    /** What the delivered turn says before the payload. */
    message: z.string().min(1).optional(),
    /** Stop watching at this time (ISO 8601). At most one of `until` / `for`. */
    until: z.string().optional(),
    /** Stop watching after this long ("2h", "90m", or seconds). */
    for: z.union([z.string(), z.number()]).optional(),
  })
  .strict();
const WebhookWatchListQuery = z.object({ chatId: z.string().min(1) }).strict();
const WebhookWatchCancelBody = z
  .object({ chatId: z.string().min(1), id: z.string().min(1) })
  .strict();

// patch_goal_set / patch_goal_clear (spec/04 § Goals, spec/06 § Tools). The
// MCP child bakes `chatId` from PATCH_CHAT_ID, same as wake/watch — a tool
// call only ever sets its OWN chat's goal. `goal: null` clears it, mirroring
// `/goal`'s own bare-command-clears convention.
const GoalSetBody = z
  .object({
    chatId: z.string().min(1),
    goal: z.string().min(1).nullable(),
    then: z.array(z.string().min(1)).max(50).optional(),
    remindEvery: ReminderEvery.nullable().optional(),
    checkInEvery: ReminderEvery.nullable().optional(),
  })
  .strict();

// patch_goal_clear: the agent's claim for the goal judge to test, never a bare clear.
const GoalFinishBody = z
  .object({
    chatId: z.string().min(1),
    verdict: z.enum(['met', 'impossible']),
    reason: z.string().min(1),
  })
  .strict();

// patch_goal_appeal: the agent disputes the latest goal ruling; the judge checks the evidence and answers.
const GoalAppealBody = z
  .object({
    chatId: z.string().min(1),
    verdict: z.enum(['met', 'blocked', 'waiting', 'impossible']),
    argument: z.string().min(1),
    evidence: z
      .array(
        z
          .object({
            kind: z.enum(['skill_step', 'user_message', 'file', 'tool_result']),
            where: z.string().min(1),
            quote: z.string().min(1).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

// patch_watch. The MCP child bakes `chatId` from PATCH_CHAT_ID, same as wake —
// a watch always belongs to the chat that started it.
const WatchStartBody = z
  .object({
    chatId: z.string().min(1),
    command: z.string().min(1),
    description: z.string().min(1),
    timeoutSec: z.number().int().positive(),
    checkInSec: z.number().int().positive().optional(),
    wakeOnMatch: z.string().min(1).optional(),
    rerunOnReboot: z.boolean().optional(),
    cwd: z.string().min(1).optional(),
  })
  .strict();

const WatchStopBody = z.object({ chatId: z.string().min(1) }).strict();

// patch_browser_* (spec/02 § Browser, spec/06 § Browser tools). `chatId` is
// baked from PATCH_CHAT_ID like watch/wake — carried through to the tab for a
// future "Browsing <site>" status row, not enforced against an existing chat
// (a browser tab isn't scoped to one chat's folder the way a watch is).
const BrowserOpenBody = z
  .object({
    chatId: z.string().min(1),
    url: z.string().min(1),
    profile: z.enum(['logged-in', 'logged-out']).optional(),
  })
  .strict();

const BrowserHandoffBody = z
  .object({
    chatId: z.string().min(1),
    branchId: z.string().min(1).optional(),
    tabId: z.string().min(1),
    reason: z.string().min(1),
    callbackPort: z.number().int().min(1).max(65535).optional(),
    timeoutSeconds: z.number().int().min(10).max(3600).optional(),
    share: z.boolean().optional(),
  })
  .strict();

const BrowserTabIdBody = z.object({ tabId: z.string().min(1) }).strict();

const BrowserMouseBody = z
  .object({
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    action: z.enum(['click', 'double_click', 'right_click', 'move', 'drag', 'scroll']),
    x: z.number().optional(),
    y: z.number().optional(),
    toX: z.number().optional(),
    toY: z.number().optional(),
    scrollX: z.number().optional(),
    scrollY: z.number().optional(),
  })
  .strict();

const BrowserKeyBody = z
  .object({
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    keys: z.array(z.string().min(1)).min(1),
  })
  .strict();

const BrowserClickBody = z.object({ tabId: z.string().min(1), ref: z.string().min(1) }).strict();

const BrowserTypeBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1),
    text: z.string(),
    submit: z.boolean().optional(),
  })
  .strict();

const BrowserFillFormBody = z
  .object({
    tabId: z.string().min(1),
    fields: z.array(z.object({ ref: z.string().min(1), value: z.string() })).min(1),
  })
  .strict();

const BrowserSelectBody = z
  .object({ tabId: z.string().min(1), ref: z.string().min(1), value: z.string() })
  .strict();

const BrowserUploadBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1).optional(),
    filePaths: z.array(z.string().min(1)).min(1),
  })
  .strict();

const BrowserReadBody = z
  .object({
    tabId: z.string().min(1),
    mode: z.enum(['snapshot', 'text', 'structured', 'accessibility']).optional(),
    ref: z.string().min(1).optional(),
    maxChars: z.number().int().min(100).max(500_000).optional(),
  })
  .strict();

const BrowserScreenshotBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1).optional(),
    fullPage: z.boolean().optional(),
  })
  .strict();

const BrowserNavigateBody = z
  .object({
    tabId: z.string().min(1),
    action: z.enum(['goto', 'back', 'forward', 'reload']),
    url: z.string().min(1).optional(),
  })
  .strict();

const BrowserWaitBody = z
  .object({
    tabId: z.string().min(1),
    text: z.string().min(1).optional(),
    textGone: z.string().min(1).optional(),
    selector: z.string().min(1).optional(),
    state: z.enum(['visible', 'hidden', 'attached', 'detached']).optional(),
    ref: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    networkIdle: z.boolean().optional(),
    ms: z.number().int().min(0).max(30_000).optional(),
    timeoutMs: z.number().int().min(100).max(120_000).optional(),
  })
  .strict();

const BrowserTarget = {
  tabId: z.string().min(1),
  ref: z.string().min(1).optional(),
  selector: z.string().min(1).optional(),
};
const BrowserInteractBody = z.discriminatedUnion('action', [
  z.object({ ...BrowserTarget, action: z.literal('hover') }).strict(),
  z.object({ ...BrowserTarget, action: z.literal('scroll_to') }).strict(),
  z
    .object({
      ...BrowserTarget,
      action: z.literal('drag'),
      toRef: z.string().min(1).optional(),
      toSelector: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...BrowserTarget,
      action: z.literal('press'),
      keys: z.array(z.string().min(1)).min(1),
    })
    .strict(),
  z
    .object({
      ...BrowserTarget,
      action: z.literal('select_text'),
      text: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ tabId: z.string().min(1), action: z.literal('copy') }).strict(),
  z.object({ tabId: z.string().min(1), action: z.literal('paste') }).strict(),
  z.object({ tabId: z.string().min(1), action: z.literal('clipboard_read') }).strict(),
  z
    .object({ tabId: z.string().min(1), action: z.literal('clipboard_write'), text: z.string() })
    .strict(),
]);

const BrowserDialogBody = z
  .object({
    tabId: z.string().min(1),
    accept: z.boolean().optional(),
    promptText: z.string().optional(),
  })
  .strict();

const BrowserDownloadsBody = z
  .object({
    tabId: z.string().min(1).optional(),
    waitSeconds: z.number().int().min(0).max(120).optional(),
  })
  .strict();

const BrowserCookie = z.record(z.unknown());
const BrowserOrigins = z.array(
  z
    .object({
      origin: z.string().min(1),
      localStorage: z.array(z.object({ name: z.string(), value: z.string() }).strict()),
    })
    .strict(),
);
const BrowserStateBody = z.discriminatedUnion('action', [
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('get'),
      domain: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('set'),
      cookies: z.array(BrowserCookie).optional(),
      origins: BrowserOrigins.optional(),
      localStorage: z.record(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('save'),
      path: z.string().min(1),
      domain: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({ tabId: z.string().min(1), action: z.literal('load'), path: z.string().min(1) })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('clear'),
      cookies: z.boolean().optional(),
      localStorage: z.boolean().optional(),
    })
    .strict(),
]);

const BrowserEvalBody = z
  .object({
    tabId: z.string().min(1),
    expression: z.string().min(1),
    frameUrl: z.string().min(1).optional(),
  })
  .strict();

const BrowserConsoleBody = z
  .object({
    tabId: z.string().min(1),
    level: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    clear: z.boolean().optional(),
  })
  .strict();

const BrowserNetworkBody = z
  .object({
    tabId: z.string().min(1),
    urlContains: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    clear: z.boolean().optional(),
    bodyOf: z.number().int().min(1).optional(),
  })
  .strict();

const BrowserViewportBody = z
  .object({
    tabId: z.string().min(1),
    width: z.number().int().optional(),
    height: z.number().int().optional(),
    device: z.string().min(1).optional(),
    reset: z.boolean().optional(),
  })
  .strict();

/** The one error shape every `/internal/browser/*` route maps the same way. */
function browserFailure(err: unknown): Refusal {
  if (err instanceof BrowserNotInstalledError || err instanceof AppBrowserUnavailableError) {
    return refuse(503, err.code, err);
  }
  if (err instanceof TabNotFoundError || err instanceof RefNotFoundError) {
    return refuse(404, err.code, err);
  }
  if (
    err instanceof TabInHandoffError ||
    err instanceof UserDrivingError ||
    err instanceof UserHandedBackError ||
    err instanceof BrowserStoppedError
  ) {
    return refuse(409, err.code, err);
  }
  return refuse(400, 'browser_error', err);
}

// patch_delegate. `chatId` (baked from PATCH_CHAT_ID, same as watch/wake) is
// the parent — the delegate is always created under the chat that asked.
const DelegateStartBody = z
  .object({
    chatId: z.string().min(1),
    prompt: z.string().min(1),
    title: z.string().min(1).max(60).optional(),
    model: z.string().min(1).optional(),
    folder: z.string().min(1).optional(),
    account: z.string().min(1).optional(),
    disallowedTools: z.array(z.string().min(1)).optional(),
    wait: z.boolean().optional(),
    callId: z.string().min(1).optional(),
  })
  .strict();

const DelegateSendBody = z
  .object({
    chatId: z.string().min(1),
    id: z.string().min(1),
    message: z.string().min(1),
    wait: z.boolean().optional(),
  })
  .strict();

const DelegateListQuery = z.object({ chatId: z.string().min(1) }).strict();

const DelegateStopBody = z.object({ chatId: z.string().min(1), id: z.string().min(1) }).strict();

const SpawnBody = z
  .object({
    folder: z.string().min(1),
    /**
     * The host to create the chat on (spec/03 § Cross-chat tools). Omitted
     * means THIS host. Naming another host relays the spawn to it through
     * the server.
     */
    host: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    /** Goal to arm on the new chat (spec/04 § Goals). Same-host spawns only. */
    goal: z.string().min(1).optional(),
    callerChatId: z.string().min(1).optional(),
    /** The stored account the chat starts on: its id or its label. Refused if not held. */
    account: z.string().min(1).optional(),
    /** Spawn into Hidden (spec/04 § Hidden) — CLI `--hidden`. Same-machine spawns only. */
    hidden: z.boolean().optional(),
    /** SDK model override (CLI `--model` pass-through; spec/13). */
    model: z.string().min(1).optional(),
    /** SDK permission mode (CLI `--dangerously-skip-permissions`; spec/13). */
    permissionMode: z
      .enum(['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan'])
      .optional(),
  })
  .strict();

const StopParams = z.object({ id: z.string().min(1) }).strict();

const ServerApiBody = z
  .object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().min(1),
    body: z.unknown().optional(),
  })
  .strict();
const AccountsBackendParams = z.object({ backendId: z.enum(BACKEND_IDS) }).strict();
const AccountsOrderBody = z.object({ accountIds: z.array(z.string().min(1)).min(1) }).strict();
const AccountsStrategyBody = z
  .object({ strategy: z.enum(['priority', 'round-robin', 'soonest-reset', 'least-used']) })
  .strict();

const TimerRequestBody = TimersRequestEvent.omit({ type: true, requestId: true, deviceId: true });
const ScreenRequestBody = ScreensRequestEvent.omit({ type: true, requestId: true });

const ListChatsQuery = z
  .object({
    scope: z.enum(['archived', 'all', 'open']).optional(),
    /** For scope 'open': where the page starts and how many chats it holds. */
    offset: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().optional(),
    hidden: z.enum(['true', 'false']).optional(),
    jobs: z.enum(['true', 'false']).optional(),
    /** The calling chat, when there is one (the CLI in a terminal has none). */
    callerChatId: z.string().min(1).optional(),
  })
  .strict();

const SearchChatsQuery = z
  .object({
    query: z.string().min(1),
    limit: z.coerce.number().int().positive().max(100).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// patch_activity: since/until are required — the window is always explicit,
// never a silent "whatever the server feels like". The server clamps the
// span and page size (cross-host.ts); this schema only validates shape.
const ActivityQuery = z
  .object({
    since: z.coerce.number().int().nonnegative(),
    until: z.coerce.number().int().nonnegative(),
    messagesCursor: z.coerce.number().int().nonnegative().optional(),
    /** Also return chat dwell sessions; a `sessionsCursor` implies it. */
    includeSessions: z
      .enum(['true', 'false', '1', '0'])
      .transform((v) => v === 'true' || v === '1')
      .optional(),
    sessionsCursor: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().optional(),
    /** The calling chat — correlates the account-wide activity RPC to the server. */
    callerChatId: z.string().min(1),
  })
  .strict();

// The notify fanout is fire-and-forget (the host emits the wire event and
// returns before the server attempts delivery), so an over-length message
// would otherwise be silently dropped server-side with only an
// undelivered.jsonl trace the caller never sees (C3-d2). Enforce a cap
// UP-FRONT here so the caller gets an actionable 4xx instead — desktop/push
// notification bodies this long are never useful anyway.
const NOTIFY_MESSAGE_MAX = 4096;
/** A quick-reply button's text — short enough to read on a notification. */
const NOTIFY_QUICK_REPLY_MAX = 40;

const AskHumanDoneBody = z.object({ callerChatId: z.string().min(1) }).strict();

const AskHumanBody = z
  .object({
    task: z.string().min(1),
    why: z.string().min(1).optional(),
    resumeAt: z.number().int().positive().optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

const SurfaceBody = z
  .object({
    summary: z.string().min(1).max(200),
    callerChatId: z.string().min(1),
  })
  .strict();

const PhoneBody = z.object({ callerChatId: z.string().min(1), command: PhoneCommand }).strict();

const NotifyBody = z
  .object({
    // Absent for an ordinary notify: the agent says what and how much, and the
    // server routes it by where the user actually is. Still accepted from
    // `patch_speak` and the special threads, which are naming an act ("say this
    // out loud") rather than choosing a delivery.
    channel: z.enum(['push', 'desktop', 'speakers']).optional(),
    message: z
      .string()
      .min(1)
      .max(
        NOTIFY_MESSAGE_MAX,
        `message exceeds the ${NOTIFY_MESSAGE_MAX}-character limit; split or shorten it`,
      ),
    priority: z.enum(['silent', 'normal', 'urgent']).optional(),
    deviceId: z.string().min(1).optional(),
    deepLink: z.string().min(1).max(2048).optional(),
    /**
     * spec/09 § Notification actions, spec/06 § `patch_notify` — up to 2 short
     * strings, each rendered as a button on the notification that sends that
     * text as the user's reply when tapped.
     */
    quickReplies: z.array(z.string().min(1).max(NOTIFY_QUICK_REPLY_MAX)).max(2).optional(),
    /** Short line read aloud with an urgent notification; refused at any other priority. */
    spoken: z.string().min(1).max(200).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

const CallBody = z
  .object({
    /** When omitted, the calling chat is the call target. */
    chatId: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    /** Accepted for older callers; voice devices are not rung for calls. */
    deviceId: z.string().min(1).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// patch_artifact (spec/14 § Artifacts). `path` is chat-folder-relative; the
// resolver rejects escapes and non-HTML files.
const PadBody = z
  .object({
    op: z.enum(['create', 'update', 'reply', 'list', 'collect', 'capture']),
    surface: z.enum(['web', 'phone']).optional(),
    callerChatId: z.string().min(1),
    /** Chat-folder-relative folder holding the Pad's screens (create/update). */
    dir: z.string().min(1).optional(),
    padId: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    app: z.string().min(1).optional(),
    device: z.enum(['desktop', 'phone']).optional(),
    text: z.string().min(1).optional(),
  })
  .strict();

const ArtifactBody = z
  .object({
    path: z.string().min(1),
    title: z.string().min(1).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// patch_artifact_list / patch_artifact_archive: the caller's own chat only.
const ArtifactListBody = z
  .object({ archived: z.boolean().optional(), callerChatId: z.string().min(1) })
  .strict();
const ArtifactArchiveBody = z
  .object({
    artifactIds: z.array(z.string().min(1)).min(1).max(1000),
    restore: z.boolean().optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// view_file (spec/14 § Tool calls). `file_path` may be absolute or
// chat-folder-relative; the resolver rejects anything outside the chat folder
// and the chat's own config dir.
const ViewFileBody = z
  .object({
    file_path: z.string().min(1),
    callerChatId: z.string().min(1),
  })
  .strict();

// link_file: a pointer to a file anywhere on this host's disk. Unlike view_file
// nothing is read or published, so there is no chat-folder boundary: the card
// only offers to open it on the machine the host runs on.
const LinkFileBody = z
  .object({
    file_path: z.string().min(1),
    callerChatId: z.string().min(1),
  })
  .strict();

// patch_history: the 200 hard cap is a CLAMP, not a rejection (mirrors the
// job-runs route). A caller asking for limit:5000 must get the first 200
// events, not a 400.
const HistoryQuery = z
  .object({
    fromSeq: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().optional(),
    /** The calling chat, named on the request the server answers. */
    callerChatId: z.string().min(1).optional(),
  })
  .strict();

/**
 * The single 4xx/5xx envelope every host control-surface error uses
 * (spec/02-host.md Control IPC): always `{ error, message }` — a stable
 * machine-readable `error` code plus a human `message`. NO divergent shapes:
 * zod failures, fastify body-parse failures, rate-limit, and not-found all
 * funnel through this so callers can parse one shape.
 */
interface ErrorEnvelope {
  error: string;
  message: string;
}

/**
 * Returned to an agent that alerts the user from a snoozed chat. The alert WAS
 * delivered; this is how the chat learns it is snoozed, so it keeps alerting for
 * anything the user needs to see rather than assuming they are reading along.
 */
const DELIVERED_WHILE_SNOOZED = {
  ok: true,
  snoozed: true,
  note: 'This chat is snoozed: the user is not watching its output until it is unsnoozed. Alert them with patch_notify for anything they need to see.',
} as const;

function isSnoozedNow(state: { snoozedUntil: number | null } | undefined): boolean {
  return state?.snoozedUntil != null && state.snoozedUntil > Date.now();
}

export async function buildControl(opts: BuildOptions = {}): Promise<FastifyInstance> {
  // What a cross-chat tool answers an agent: each moment also told in the account's zone.
  const spoken = <T>(payload: T): T => withSpokenTimes(payload, Date.now(), accountTimeZone());
  const isForeignSpecialThread = (chatId: string): boolean =>
    opts.runsManager !== undefined && !opts.runsManager() && isReservedSpecialThread(chatId);
  // patch_send_to's delivery: the one shared with the Manager call's send_to_chat.
  const deliverToChat =
    opts.daemon &&
    createChatDelivery({
      daemon: opts.daemon,
      ...(opts.runsManager ? { runsManager: opts.runsManager } : {}),
      ...(opts.sendToRemoteChat ? { sendToRemoteChat: opts.sendToRemoteChat } : {}),
      ...(opts.emitWire ? { emitWire: opts.emitWire } : {}),
    });
  // forceCloseConnections: the host's own MCP servers and the CLI keep
  // connections open, some on requests that wait for the user. `close()` must
  // end them, not wait for them (spec/02 § Restarting the host).
  const app = Fastify({ logger: opts.logger ?? false, forceCloseConnections: true });

  // Normalize fastify's OWN errors (e.g. a malformed/empty JSON body, which
  // fastify otherwise emits as {statusCode,code,error,message}) into the single
  // {error, message} envelope. Without this, body-parse 400s would be a
  // divergent shape from our zod/rate-limit/not-found 400s.
  app.setErrorHandler((err: FastifyError, _req, reply) => {
    if (replyRefusal(err, reply)) return;
    const statusCode = err.statusCode ?? 500;
    // Map fastify's host code to our snake_case `error` slug; fall back to a
    // generic slug derived from the status class.
    let slug: string;
    if (
      err.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
      err.code === 'FST_ERR_CTP_EMPTY_JSON_BODY'
    ) {
      slug = 'invalid_json';
    } else if (statusCode >= 500) {
      slug = 'internal_error';
    } else {
      slug = 'bad_request';
    }
    const body: ErrorEnvelope = { error: slug, message: err.message };
    reply.code(statusCode).send(body);
  });

  // Unknown route → the same envelope (was fastify's default {statusCode,...}).
  app.setNotFoundHandler((req, reply) => {
    const body: ErrorEnvelope = {
      error: 'not_found',
      message: `route not found: ${req.method} ${req.url}`,
    };
    reply.code(404).send(body);
  });
  // Backwards-compatible decoration: if no host, expose an empty map so
  // legacy callers (early-boot smoke tests) don't crash.
  const stateMap = opts.daemon?.chatState ?? new ChatStateMap();
  app.decorate('chatState', stateMap);

  // 60 calls per minute per caller — applied to mutating cross-chat tools
  // (send_to / spawn / stop). Read-only tools (peek/history/list/job_list)
  // skip this gate.
  const limiter = opts.rateLimiter ?? new RateLimiter({ windowMs: 60_000, max: 60 });
  // patch_send_to with no caller-supplied localId gets a fresh random one per
  // call, so a retried tool call (client timeout, transport replay) was
  // delivered to the recipient again and again. Remember what each caller just
  // sent each target and answer an identical repeat inside the window without
  // delivering it a second time.
  const SEND_TO_DEDUPE_MS = 30_000;
  const recentSendTos = new Map<string, number>();
  // A send whose outcome the caller never learned (the relay timed out, or the link
  // dropped while it waited): the server may well have taken it. The retry reuses its
  // localId, so whoever already holds the message dedupes it instead of delivering a
  // second copy; a refusal is definite and leaves nothing here.
  const unsettledSendTos = new Map<string, { localId: string; at: number }>();
  const toolLog = opts.toolLogger ?? ((): void => undefined);

  const { gate, logged, limit } = createRouteKit({
    ready: () => opts.daemon !== undefined,
    toolLog,
    limiter,
  });
  // Only read in routes behind `needsDaemon`.
  const daemon = opts.daemon!;
  const needsDaemon = { preHandler: gate() };
  const needsHost = {
    preHandler: gate(() => opts.host !== undefined, 'host controls not wired'),
  };

  app.get('/healthz', async (): Promise<HealthzResponse> => {
    return { ok: true, version: VERSION, gitSha: GIT_SHA, loopLag: processLoopLag.summary() };
  });

  function checkAuth(req: FastifyRequest): { ok: true } | { ok: false; reason: string } {
    if (!opts.localKey) return { ok: false, reason: 'local-key not configured' };
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return { ok: false, reason: 'missing bearer' };
    }
    const provided = header.slice('Bearer '.length).trim();
    const a = createHash('sha256').update(provided).digest();
    const b = createHash('sha256').update(opts.localKey).digest();
    return timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'bad key' };
  }

  /**
   * Gate the whole socket, not just the CLI half.
   *
   * `/internal/*` is the MCP child's surface — `patch_spawn`, `patch_notify`,
   * `patch_job_create`, `patch_wake_me` — and those cause turns and side
   * effects with the host user's full authority (spec/10 § The authority of a
   * turn). They were reachable by any local process that could open the
   * socket, while the read-only `/chats` listing next to them was gated. Auth
   * is the same for every caller of the socket (spec/02 § Control IPC), so it
   * is applied in one place here rather than route by route, where the next
   * route added would be the next one forgotten.
   *
   * `/healthz` stays open: it carries no authority and is what a service
   * manager probes.
   */
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/healthz' || req.url.startsWith('/healthz?')) return;
    const auth = checkAuth(req);
    if (!auth.ok) {
      // An audit line for every refusal, with the reason — a rejected call
      // must be readable back, not silent.
      req.log.warn(
        { url: req.url, method: req.method, reason: auth.reason },
        'control-ipc: refused unauthenticated call',
      );
      return reply.code(401).send({ error: auth.reason });
    }
  });

  // --- Local CLI endpoints ---------------------------------------------------

  // GET /chats/unreadable — chats this host could not load at all (their
  // meta.json failed to read or parse), for `patch doctor`. Only this host can
  // know, so it is answered here. It is NOT a chat listing: every list of chats
  // and their status comes from the server (`/internal/chats`, spec/12 § Chat
  // status), never from this host's own view.
  app.get('/chats/unreadable', needsDaemon, async () => {
    return { unreadable: daemon.unreadableChats() };
  });

  // GET /chats/folders?path=<partial> — host-mediated folder discovery for
  // the CLI's interactive picker and `--folder` tab-completion (spec/13: "Lists
  // recent folders on the host machine"; "Tab-completion for --folder is
  // host-mediated — the CLI asks the host what's there"). The listing is
  // sourced from THIS (host) box's filesystem, independent of where the CLI
  // runs. Returns:
  //   recents     — distinct folders of the host's known chats (most-recent
  //                 first), the picker's default list.
  //   completions — when `path` is given, the immediate subdirectories of the
  //                 host-side directory that start with the partial leaf, as
  //                 absolute paths (the candidate set for shell completion).
  app.get<{ Querystring: { path?: string } }>('/chats/folders', needsDaemon, async (req) => {
    // Recent folders from the host's chat roster, most-recent first, deduped.
    // Excludes patch_delegate subagents (spec/02 § Native subagent dispatch).
    const chats = daemon.listAll().filter((c) => !c.subagent) as Array<{
      folder?: string;
      lastUpdated?: number;
    }>;
    const seen = new Set<string>();
    const recents: string[] = [];
    for (const c of [...chats].sort((a, b) => (b.lastUpdated ?? 0) - (a.lastUpdated ?? 0))) {
      if (c.folder && !seen.has(c.folder)) {
        seen.add(c.folder);
        recents.push(c.folder);
      }
    }

    let completions: string[] = [];
    const partial = req.query?.path;
    if (partial !== undefined && partial.length > 0) {
      // Split into the parent directory to scan and the leaf prefix to match.
      const abs = resolve(expandHome(partial));
      const endsWithSep = partial.endsWith('/');
      const dirToScan = endsWithSep ? abs : resolve(abs, '..');
      const leaf = endsWithSep ? '' : abs.slice(abs.lastIndexOf(sep) + 1);
      try {
        completions = readdirSync(dirToScan, { withFileTypes: true })
          .filter((d) => d.isDirectory() && d.name.startsWith(leaf))
          .map((d) => join(dirToScan, d.name));
      } catch {
        // Non-existent parent dir → no candidates (NOT an error; the user may
        // still be typing). The folder-existence guard lives on spawn.
        completions = [];
      }
    }

    return { recents, completions };
  });

  // `:id` accepts the full chatId or a unique prefix of one (spec/17-cli.md:
  // "`<id>` accepts the full ULID or a unique prefix") — resolved via
  // `chatState.resolve` before use on every route below.
  // `patch chats get`: the chat's entry and status as the server holds them
  // (read like patch_peek, only the chat_state kept), for a chat on any host.
  // A prefix of one of this host's own chats is resolved here first.
  app.get<{ Params: { id: string } }>('/chats/:id', needsDaemon, async (req) => {
    if (!opts.peekFromServer) {
      throw refuse(503, 'unavailable', 'patch chats get: no Patch server to read from');
    }
    const chatId = daemon.chatState.resolve(req.params.id)?.chatId ?? req.params.id;
    try {
      const remote = await opts.peekFromServer({
        sourceChatId: 'cli',
        targetChatId: chatId,
        limit: 1,
      });
      return remote.chat_state;
    } catch (err) {
      throw relayFailure(err);
    }
  });

  // Chat commands are the same ones the server link runs; this layer owns auth,
  // body defaults, forwarding to the owning host, and the status mapping.
  const chats = opts.daemon ? createChatCommands(opts.daemon, app.log) : undefined;

  /** The command on an initialised host; an unknown chat is a 404. */
  const chatRoute = <B>(
    path: string,
    run: (
      c: NonNullable<typeof chats>,
      id: string,
      body: B,
      reply: FastifyReply,
    ) => Promise<unknown>,
  ): void => {
    app.post<{ Params: { id: string }; Body: B }>(
      `/chats/:id/${path}`,
      { preHandler: gate(() => chats !== undefined) },
      async (req, reply) => {
        try {
          return await run(chats!, req.params.id, req.body as B, reply);
        } catch (err) {
          if (err instanceof ChatNotFoundError) throw refuse(404, 'not found');
          throw err;
        }
      },
    );
  };

  chatRoute<undefined>('stop', async (c, id) => {
    if (c.find(id) === undefined) {
      // Not on this host: the owning one may be elsewhere. A full id only —
      // a prefix cannot be resolved without the owner's chat list.
      if (!opts.stopRemoteChat) throw refuse(404, 'not found');
      try {
        await opts.stopRemoteChat({ sourceChatId: 'cli', targetChatId: id });
        return { ok: true };
      } catch (err) {
        const failure = relayFailure(err);
        throw failure.status === 404 ? refuse(404, 'not found', err) : failure;
      }
    }
    if (!(await c.stop(id, { by: 'other' }))) throw new Refusal(409, INTERRUPT_UNSUPPORTED);
    return { ok: true };
  });

  // `resumed: false` means nothing was parked, so the caller can say so.
  chatRoute<undefined>('resume-now', async (c, id) => ({ ok: true, resumed: c.resumeNow(id) }));

  // `continued: false` means the chat was not interrupted or failed.
  chatRoute<undefined>('continue-turn', async (c, id) => ({
    ok: true,
    continued: await c.continueTurn(id),
  }));

  // Body `{archived?: boolean}`, default true.
  chatRoute<{ archived?: boolean } | undefined>('archive', async (c, id, body, reply) => {
    const archived = body?.archived ?? true;
    if (c.find(id) === undefined && opts.serverApi) {
      // Not on this machine: the server knows the owner and forwards. A full id only.
      try {
        const ans = await opts.serverApi({
          method: 'POST',
          path: `/api/chats/${encodeURIComponent(id)}/archive`,
          body: { archived },
        });
        return reply.code(ans.status).send(ans.body ?? '');
      } catch (err) {
        throw linkFailure(err, 500);
      }
    }
    await c.archive(id, archived);
    return { ok: true };
  });

  // Body `{model: string}`. A refused change (unknown model, no catalogue) is a
  // 400 with the host's code and leaves the chat on the model it had.
  chatRoute<{ model?: unknown } | undefined>('model', async (c, id, body) => {
    const model = body?.model;
    if (typeof model !== 'string' || model.length === 0) throw refuse(400, 'model is required');
    try {
      await c.setModel(id, model);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'unknown_model' || code === 'no_model_catalogue') throw refuse(400, code, err);
      throw err;
    }
    return { ok: true, chatId: c.find(id), model };
  });

  // Body `{disabled?: boolean}`, default true.
  chatRoute<{ disabled?: boolean } | undefined>('disable', async (c, id, body) => {
    await c.disable(id, body?.disabled ?? true);
    return { ok: true };
  });

  // Body `{snoozedUntil: number | null}`: an absolute ms epoch, or null to
  // unsnooze. A past timestamp is a 400; the caller is never given "now".
  chatRoute<{ snoozedUntil?: number | null } | undefined>('snooze', async (c, id, body) => {
    const snoozedUntil = body?.snoozedUntil;
    if (snoozedUntil === undefined) {
      throw refuse(400, 'snoozedUntil is required (number ms epoch or null)');
    }
    try {
      await c.snooze(id, snoozedUntil);
    } catch (err) {
      if (err instanceof ChatNotFoundError) throw err;
      throw refuse(400, (err as Error).message);
    }
    return { ok: true };
  });

  // --- Spec/02-host.md Control IPC table ----------------------------------
  // The canonical local-CLI control surface (`patch <subcommand>` on the
  // host box). Same auth gate as /chats/*. These are the spec-named
  // endpoints; /chats/* above is the richer convenience shape the TUI uses.

  // GET /list — active chats.
  app.get('/list', needsDaemon, async () => {
    return { chats: daemon.listAll().filter((c) => !c.subagent) };
  });

  // POST /spawn-chat — spawn a new chat in a folder.
  app.post('/spawn-chat', needsDaemon, async (req) => {
    const body = parseCli(SpawnBody, req.body);
    let preferredAccountId: string | undefined;
    if (body.account !== undefined) {
      try {
        preferredAccountId = resolveSpawnAccount(body.account, body.model);
      } catch (err) {
        throw refuse(400, 'account_not_found', err);
      }
    }
    const spawnReq: SpawnChatOptions = {
      folder: body.folder,
      ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.prompt !== undefined ? { prompt: body.prompt } : {}),
      ...(body.model !== undefined ? { model: body.model } : {}),
      ...(body.permissionMode !== undefined ? { permissionMode: body.permissionMode } : {}),
    };
    try {
      const chatId = await daemon.spawner.spawn(spawnReq);
      return { chatId };
    } catch (err) {
      if (err instanceof FolderNotFoundError) throw refuse(400, 'folder_not_found', err);
      // spec/04 § Spawn — this host has never read a model catalogue, so a
      // spawn naming no model has nothing to take. Said out loud with the code
      // the wire contract names; NEVER a 500, and never a guessed model id.
      if (err instanceof NoModelCatalogueError) throw refuse(409, err.code, err);
      throw err;
    }
  });

  // POST /stop-chat — stop a tracked chat ({chatId} body).
  app.post('/stop-chat', { preHandler: gate(() => chats !== undefined) }, async (req) => {
    const { chatId } = parseCli(ChatIdBody, req.body);
    try {
      if (!(await chats!.stop(chatId, { by: 'other' }))) {
        throw new Refusal(409, INTERRUPT_UNSUPPORTED);
      }
      return { ok: true };
    } catch (err) {
      if (err instanceof ChatNotFoundError) throw refuse(404, 'chat_not_found', err);
      throw err;
    }
  });

  // POST /clean — remove meta.json entries for chats Claude Code has lost
  // (spec/02-host.md ## CLI: `patch host clean`). Auth-gated like the
  // other local-CLI control endpoints. Returns { removed: chatId[] }.
  app.post('/clean', needsDaemon, async () => {
    return daemon.cleanup.cleanStaleChats();
  });

  // --- Host-scoped controls (spec/02 § Control IPC) -------------------------
  // One endpoint per host-scoped wire frame this host owns, so `patch` run on
  // the host itself drives them without a round trip through the server.

  /** An `account` as typed (id or label) → the stored account id on this host. */
  const resolveSpawnAccount = (account: string, model: string | undefined): string => {
    if (!opts.heldAccounts) {
      throw new AccountRefError('this host has no account store, so it cannot pick an account');
    }
    return resolveAccountRef(account, opts.heldAccounts(model));
  };

  // GET /host — this host's self-description.
  app.get('/folder-access', async () => probeFolderAccess());

  app.get('/host', needsHost, async () => {
    const host = opts.host!;
    return host.describe();
  });

  // GET /folders — this host's folder registry.
  app.get('/folders', needsHost, async () => {
    const host = opts.host!;
    return host.folders.snapshot();
  });

  // POST /folders/add — designate a project root.
  app.post('/folders/add', needsHost, async (req) => {
    const host = opts.host!;
    const { path } = parseCli(PathBody, req.body);
    try {
      host.folders.add(path);
    } catch (err) {
      // A root that is not a directory on THIS host would publish a picker
      // entry whose every spawn fails. Refused with the offending value named.
      throw refuse(400, 'folder_invalid', err);
    }
    return { ok: true, ...host.folders.snapshot() };
  });

  // POST /folders/remove — drop a designated project root.
  app.post('/folders/remove', needsHost, async (req) => {
    const host = opts.host!;
    const { path } = parseCli(PathBody, req.body);
    if (!host.folders.remove(path)) {
      throw refuse(404, 'folder_not_registered', `not a project root: ${path}`);
    }
    return { ok: true, ...host.folders.snapshot() };
  });

  // GET /claude-settings — this host's Claude Code settings.json + memory entries.
  app.get('/claude-settings', needsHost, async () => opts.host!.claudeSettings.snapshot());

  // POST /claude-settings — replace this host's settings.json (spec/02 §
  // Claude Code settings). Text that is not a JSON object is refused.
  app.post('/claude-settings', needsHost, async (req) => {
    const host = opts.host!;
    const { text } = parseCli(z.object({ text: z.string() }).strict(), req.body);
    try {
      host.claudeSettings.set(text);
    } catch (err) {
      throw refuse(400, 'claude_settings_invalid', err);
    }
    return { ok: true, ...host.claudeSettings.snapshot() };
  });

  // POST /claude-settings/memory/delete — remove one memory entry.
  app.post('/claude-settings/memory/delete', needsHost, async (req) => {
    const host = opts.host!;
    const { project, file } = parseCli(
      z.object({ project: z.string().min(1), file: z.string().min(1) }).strict(),
      req.body,
    );
    try {
      host.claudeSettings.deleteMemory(project, file);
    } catch (err) {
      throw refuse(400, 'claude_settings_invalid', err);
    }
    return { ok: true, ...host.claudeSettings.snapshot() };
  });

  // ---- shared accounts (over the server link) ----------------------------
  // `/accounts*` is the host's own CLI (local key); `/internal/accounts` is
  // the MCP child (`patch_list_accounts`). All go to the server, which owns the
  // order and strategy, so none needs a separate login.
  const accountsCall = async (req: Parameters<AccountsRpc>[0]): Promise<unknown> => {
    if (!opts.accountsRpc) {
      throw refuse(503, 'accounts_unavailable', 'accounts are not wired on this host');
    }
    try {
      return await opts.accountsRpc(req);
    } catch (err) {
      throw linkFailure(err, 400);
    }
  };
  // The CLI's way to the server from this host: relayed over the link, so
  // it needs no credential of its own. The server decides what is relayable.
  app.post('/server-api', async (req, reply) => {
    if (!opts.serverApi) {
      throw refuse(503, 'server_api_unavailable', 'the server link is not wired on this host');
    }
    const body = parse(ServerApiBody, req.body);
    try {
      const ans = await opts.serverApi(body);
      return reply.code(ans.status).send(ans.body ?? '');
    } catch (err) {
      throw linkFailure(err, 500);
    }
  });
  // `patch logs` on this host: the account's events, relayed over the link.
  app.get('/server-events', async (req, reply) => {
    if (!opts.serverEvents) {
      throw refuse(503, 'server_events_unavailable', 'the server link is not wired on this host');
    }
    const raw = reply.raw;
    let stop: (() => void) | null = null;
    let ended = false;
    const finish = (): void => {
      if (ended) return;
      ended = true;
      stop?.();
      raw.end();
    };
    try {
      stop = opts.serverEvents.subscribe({
        onEvent: (event) => {
          if (!ended) raw.write(JSON.stringify(event) + '\n');
        },
        onEnd: (reason) => {
          if (!ended) raw.write(JSON.stringify({ type: 'stream.error', message: reason }) + '\n');
          stop = null;
          finish();
        },
      });
    } catch (err) {
      throw linkFailure(err, 500, 500);
    }
    reply.hijack();
    raw.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    // Headers out now so the CLI knows the subscription is live.
    raw.write('');
    req.raw.on('close', finish);
  });
  app.get('/accounts', async () => accountsCall({ op: 'list' }));
  app.get('/internal/tool-prompts', async () => {
    if (!opts.toolPromptOverrides) {
      throw refuse(503, 'tool prompts not wired on this host');
    }
    return opts.toolPromptOverrides();
  });
  app.get('/internal/accounts', async () => accountsCall({ op: 'list' }));
  app.put('/accounts/:backendId/order', async (req) => {
    const { backendId } = parse(AccountsBackendParams, req.params);
    const { accountIds } = parse(AccountsOrderBody, req.body);
    return accountsCall({ op: 'order', backendId, accountIds });
  });
  app.put('/accounts/:backendId/strategy', async (req) => {
    const { backendId } = parse(AccountsBackendParams, req.params);
    const { strategy } = parse(AccountsStrategyBody, req.body);
    return accountsCall({ op: 'strategy', backendId, strategy });
  });

  // GET /backends — each backend's version and this host's view of the shared accounts.
  app.get('/backends', needsHost, async () => ({
    backends: opts.host!.backends.list(),
    accounts: opts.host!.backends.accounts(),
  }));

  // GET /models — this host's catalogue across its backends. A backend that
  // failed to answer is reported in `errors` ALONGSIDE the models that did
  // resolve — never silently dropped.
  app.get('/models', needsHost, async () => opts.host!.models());

  // POST /components/install, /components/remove — an optional component.
  for (const action of ['install', 'remove'] as const) {
    app.post(`/components/${action}`, needsHost, async (req) => {
      const host = opts.host!;
      const { componentId } = parseCli(ComponentBody, req.body);
      try {
        host.components[action](componentId);
      } catch (err) {
        throw refuse(400, 'component_not_offered', err);
      }
      return { ok: true, components: host.describe().components };
    });
  }

  // POST /update — apply an available host update. A host that knows of no
  // newer build says so rather than reporting a no-op as an applied update.
  app.post('/update', needsHost, async (_req, reply) => {
    const result = await opts.host!.update();
    // Accepted, but held until this host's running turns finish.
    if (result.deferred)
      return reply.code(202).send({ ok: true, deferred: true, message: result.message });
    if (!result.applied) throw refuse(409, 'no_update_available', result.message);
    return { ok: true, message: result.message };
  });

  // POST /stop — shut the host down.
  app.post('/stop', async () => {
    if (!opts.onShutdown) throw refuse(503, 'shutdown not wired');
    // Reply first, then trigger shutdown on the next tick so the client gets
    // a clean 200 before the process tears down.
    setImmediate(() => opts.onShutdown!());
    return { ok: true };
  });

  // --- Internal endpoints (cross-chat tools, no auth) -----------------------

  // --- Link/offline diagnostics (spec/12 ## Observability) ------------------
  // These back `patch doctor` and the offline/reconnect e2e checks against the
  // RUNNING host. They report/act on the real ServerLink; when the link isn't
  // wired (in-process control smoke tests) they 503.

  // GET /internal/diag/link — host→server link status + offline-buffer size.
  const needsLink = {
    preHandler: gate(() => opts.serverLink !== undefined, 'server link not wired'),
  };
  app.get('/internal/diag/link', needsLink, async () => opts.serverLink!.diagnostics());

  // POST /internal/diag/drop-link — sever the upstream socket while the host
  // stays alive (spec/12 "Host → server disconnect"). Outbound events buffer;
  // backoff reconnect fires. Returns { dropped: boolean }.
  app.post('/internal/diag/drop-link', needsLink, async () => ({
    dropped: opts.serverLink!.dropLink(),
  }));

  // POST /internal/diag/flood-buffer — push N synthetic outbound events for a
  // single chat into the offline buffer (spec/12 "max 10k events per chat; drop
  // oldest with a warning"). Drives the bounded-buffer cap/drop/warn on the
  // RUNNING host, where an organic event flood is infeasible (the cross-chat
  // send-to path is rate-limited to 60/min). Sever the link first
  // (/internal/diag/drop-link) so events buffer rather than going to the wire,
  // then flood, then read /internal/diag/link to observe the cap. Returns
  // { bufferSize } — the real post-push buffer occupancy, which the cap clamps.
  const FloodBufferBody = z
    .object({
      chatId: z.string().min(1),
      count: z.number().int().positive().max(1_000_000),
    })
    .strict();
  app.post('/internal/diag/flood-buffer', needsLink, async (req) => {
    const { chatId, count } = parse(FloodBufferBody, req.body);
    return { bufferSize: opts.serverLink!.floodBuffer(chatId, count) };
  });

  // GET /internal/diag/resume/:id — the resume argument handed to the SDK on
  // the chat's most-recent query (spec/02 ## Host restart behaviour). Lets
  // the restart-resume guarantee (D3-6) be OBSERVED on the running app.
  app.get<{ Params: { id: string } }>('/internal/diag/resume/:id', needsDaemon, async (req) => {
    const diag = daemon.lastQuery.get(req.params.id);
    if (!diag) throw refuse(404, 'no_query_run', 'no query has run for this chat');
    return { resumeSessionId: diag.resumeSessionId ?? null, at: diag.at };
  });

  // patch_peek — spec/06: returns { chat_state, events, truncated }, built by
  // the server from its record and chat status (spec/03 § Cross-chat tools):
  //   chat_state — the chat's list entry and server status, with its host and
  //                whether that host is online.
  //   events     — the most-recent slice of the chat's record
  //                (default limit 50, configurable via ?limit up to 200).
  //   truncated  — true when older entries exist beyond the returned slice; the
  //                calling agent should call patch_history to paginate.
  // No LLM summary pass, and no host is asked: a chat on an offline host
  // reads like any other.
  app.get<{ Params: { id: string }; Querystring: { limit?: string; callerChatId?: string } }>(
    '/internal/peek/:id',
    needsDaemon,
    async (req) => {
      let limit = 50;
      if (req.query.limit !== undefined) {
        const parsed = Math.floor(Number(req.query.limit));
        // Floored first: 0.5 is "positive" but would ask for zero events.
        if (!Number.isFinite(parsed) || parsed < 1) {
          throw refuse(400, 'invalid_input', 'limit must be a positive number');
        }
        limit = Math.min(200, parsed);
      }
      if (!opts.peekFromServer) {
        throw refuse(503, 'unavailable', 'patch_peek: no Patch server to read from');
      }
      const { callerChatId } = req.query;
      return logged({ tool: 'patch_peek', callerChatId, targetChatId: req.params.id }, async () => {
        try {
          return spoken(
            await opts.peekFromServer!({
              sourceChatId: callerChatId ?? 'cli',
              targetChatId: req.params.id,
              limit,
            }),
          );
        } catch (err) {
          throw relayFailure(err);
        }
      });
    },
  );

  // patch_send_to.
  app.post('/internal/send-to', needsDaemon, async (req) => {
    const body = parse(SendToBody, req.body);
    const { chatId, message, voicePrefix, callerChatId, goal } = body;
    return logged({ tool: 'patch_send_to', callerChatId, targetChatId: chatId }, async () => {
      // Archiving is the user saying "finished", and a message wakes the chat, so
      // the sender is stopped before anything is sent, goal set or dedupe claimed
      // and must ask the user (spec/04 § Lifecycle). Local targets only: the
      // archive state of a chat on another host is not known here.
      if (daemon.chatState.get(chatId)?.status === 'archived' && !body.confirmArchived) {
        throw refuse(
          409,
          'target_archived',
          `patch_send_to: chat ${chatId} was archived, which the user does this on purpose, and a message would start it running again. Nothing was sent. Ask the user whether to wake it; if they say yes, resend with confirmArchived: true.`,
        );
      }
      // A hidden automation often delegates work and receives the result through
      // patch_send_to. Treating that host-to-host return as though a visible
      // agent had deliberately surfaced the recipient leaked every hidden job into
      // the main sidebar. Only a caller the user can already see reveals its target.
      // callerChatId is always present (required above); an unknown/stale id
      // still reveals, same safe default as before.
      const revealTarget = daemon.chatState.get(callerChatId)?.hidden !== true;
      const dedupeKey = JSON.stringify([
        callerChatId,
        chatId,
        voicePrefix ?? '',
        message,
        goal ?? '',
      ]);
      // Prune on every call, including ones that carry a localId, so the map
      // cannot grow unbounded when callers always pass one.
      const now = Date.now();
      for (const [k, at] of recentSendTos) {
        if (now - at >= SEND_TO_DEDUPE_MS) recentSendTos.delete(k);
      }
      for (const [k, u] of unsettledSendTos) {
        if (now - u.at >= SEND_TO_DEDUPE_MS) unsettledSendTos.delete(k);
      }
      const localId = body.localId ?? unsettledSendTos.get(dedupeKey)?.localId ?? randomUUID();
      if (body.localId === undefined && recentSendTos.has(dedupeKey)) {
        return { ok: true, queued: true, duplicate: true };
      }
      limit(`send_to:${callerChatId}`);
      // Claimed BEFORE the awaits: the retry this guard exists for arrives while
      // the first call is still in flight. Released on any failure so a genuine
      // retry after an error still goes through.
      const dedupeClaimed = body.localId === undefined;
      if (dedupeClaimed) recentSendTos.set(dedupeKey, Date.now());
      try {
        // A goal is set on a chat here only; elsewhere it is refused below.
        if (goal !== undefined) {
          if (isForeignSpecialThread(chatId)) throw new ChatNotFoundError(chatId);
          await daemon.goals.setGoal(chatId, goal);
        }
        // Read before the send: delivering un-archives the target, and the sender
        // is told it was archived (spec/04 § Lifecycle).
        const targetWasArchived = daemon.chatState.get(chatId)?.status === 'archived';
        // A busy chat never refuses a message: it waits in the chat's turn queue,
        // behind the running turn, exactly as one typed into it would. `queued`
        // says which happened: true behind a running turn, false when it ran now.
        const targetActivity = daemon.stateEvent.activity(chatId);
        const queued =
          targetActivity !== null && targetActivity !== 'idle' && targetActivity !== 'errored';
        // Accepted, not finished: the sender is inside its own turn and must not
        // wait out the target's.
        const delivery = await deliverToChat!({
          callerChatId,
          chatId,
          message,
          localId,
          revealTarget,
          ...(voicePrefix !== undefined ? { voicePrefix } : {}),
        });
        if (targetWasArchived) {
          return {
            ok: true,
            queued,
            targetWasArchived: true,
            note: 'The target chat was archived. The message un-archived it and it is running again.',
          };
        }
        return delivery.held
          ? {
              ok: true,
              queued: true,
              note: `The computer that chat ${chatId} lives on is offline. The message is held and the chat will get it, in order, when the computer is back.`,
            }
          : { ok: true, queued };
      } catch (err) {
        if (dedupeClaimed) recentSendTos.delete(dedupeKey);
        const definite =
          err instanceof ChatNotFoundError ||
          (err instanceof RemoteRelayError && err.code !== 'sdk_error');
        if (dedupeClaimed && !definite) {
          unsettledSendTos.set(dedupeKey, { localId, at: Date.now() });
        } else {
          unsettledSendTos.delete(dedupeKey);
        }
        const code =
          err instanceof RemoteRelayError
            ? err.code
            : err instanceof ChatNotFoundError
              ? goal !== undefined
                ? 'goal_remote_unsupported'
                : 'chat_not_found'
              : 'sdk_error';
        if (code === 'goal_remote_unsupported') {
          throw refuse(
            400,
            code,
            `patch_send_to: chat ${chatId} is not on this host, and a goal can only be set on a chat here. Nothing was sent.`,
          );
        }
        throw refuse(
          code === 'chat_not_found' ? 404 : err instanceof RemoteRelayError ? 502 : 500,
          code,
          err,
        );
      }
    });
  });

  // patch_send_back (spec/04 § Send back).
  app.post('/internal/send-back', needsDaemon, async (req) => {
    const { chatId, branchId } = parse(SendBackBody, req.body);
    return logged(
      { tool: 'patch_send_back', callerChatId: chatId, targetChatId: chatId },
      async () => {
        try {
          const result = await daemon.branches.sendBackToParent(chatId, branchId);
          if (!result.ok) throw refuse(409, 'refused', result.error);
          return { ok: true };
        } catch (err) {
          if (err instanceof Refusal) throw err;
          throw err instanceof ChatNotFoundError
            ? refuse(404, 'chat_not_found', err)
            : refuse(500, 'sdk_error', err);
        }
      },
    );
  });

  // spec/14 § Document editor, step 2 of 3 — the agent-side doc tools (mcp.ts).
  // Each host method returns `{ok:true,value}|{ok:false,code,message}` rather than
  // throwing, so a route is the call plus a status-code mapping.
  const docErrorStatus = (code: string): number =>
    code === 'chat_not_found' || code === 'not_found'
      ? 404
      : code === 'path_escape' || code === 'conflict'
        ? 409
        : code === 'invalid'
          ? 400
          : code === 'browser_missing'
            ? 503
            : 500;
  const docRoute = <S extends z.ZodType<{ chatId: string }>, V>(
    name: string,
    schema: S,
    run: (input: z.infer<S>) => DocOutcome<V> | Promise<DocOutcome<V>>,
    present: (value: V) => unknown = (value) => value,
  ): void => {
    app.post(`/internal/doc/${name}`, needsDaemon, async (req) => {
      const input = parse(schema, req.body);
      const { chatId } = input;
      return logged(
        { tool: `patch_doc_${name}`, callerChatId: chatId, targetChatId: chatId },
        async () => {
          const result = await run(input);
          if (!result.ok) throw refuse(docErrorStatus(result.code), result.code, result.message);
          return present(result.value);
        },
      );
    });
  };
  docRoute('suggest', DocSuggestBody, (i) =>
    daemon.docs.suggest(i.chatId, i.path, i.find, i.replace),
  );
  docRoute('comment', DocCommentBody, (i) =>
    daemon.docs.agentComment(i.chatId, i.path, i.anchor, i.text),
  );
  docRoute('reply', DocReplyBody, (i) =>
    daemon.docs.agentReply(i.chatId, i.path, i.threadId, i.text),
  );
  // Word import/export (spec/14 § Document editor, step 3 of 3) — agent tool path.
  docRoute('convert', DocConvertBody, (i) => daemon.docs.convertDocx(i.chatId, i.path));
  // The agent tool returns path + warnings only, not the bytes (mcp.ts) —
  // no point shipping base64 binary content through the socket just to
  // discard it immediately after.
  docRoute(
    'export',
    DocExportBody,
    (i) => daemon.docs.exportDoc(i.chatId, i.path, i.format),
    (value) => ({ path: value.path, warnings: value.warnings }),
  );

  // patch_wake_me — schedule a durable self-wake (spec/02 § Self-wake).
  app.post('/internal/wake', needsDaemon, async (req) => {
    const { chatId, message, in: inDelay, at, every, notAfter } = parse(WakeBody, req.body);
    // patch_loop reuses this same route (`every` set, `in`/`at` omitted), so
    // the tool-log name reflects which tool actually called it.
    const tool = every !== undefined ? 'patch_loop' : 'patch_wake_me';
    return logged({ tool, callerChatId: chatId }, () => {
      limit(`wake:${chatId}`);
      let res: ReturnType<typeof daemon.wakes.schedule>;
      try {
        res = daemon.wakes.schedule(chatId, {
          message,
          ...(inDelay !== undefined ? { in: inDelay } : {}),
          ...(at !== undefined ? { at } : {}),
          ...(every !== undefined ? { every } : {}),
          ...(notAfter !== undefined ? { notAfter } : {}),
        });
      } catch (err) {
        throw chatFailure(err);
      }
      const fireAtSpoken = spokenTime(res.fireAt, Date.now(), accountTimeZone());
      if (res.unchanged) {
        return {
          ok: true,
          fireAt: res.fireAt,
          fireAtSpoken,
          unchanged: true,
          note: `An identical loop was already pending; kept its schedule (next fire ${fireAtSpoken}). Re-arming is unnecessary.`,
        };
      }
      return {
        ok: true,
        fireAt: res.fireAt,
        fireAtSpoken,
        ...(res.replaced
          ? {
              replaced: wakeSummary(res.replaced),
              note: `Replaced a pending ${res.replaced.every !== undefined ? 'loop' : 'wake'} that was due ${spokenTime(res.replaced.fireAt, Date.now(), accountTimeZone())}; next fire is now ${fireAtSpoken}.`,
            }
          : {}),
      };
    });
  });

  // patch_wake_status — read the chat's pending self-wake without re-arming.
  app.post('/internal/wake/status', needsDaemon, async (req) => {
    const { chatId } = parse(WakeCancelBody, req.body);
    const rec = daemon.wake.peek(chatId);
    return { ok: true, pending: rec ? wakeSummary(rec) : null };
  });

  // patch_cancel_wake — cancel the chat's pending self-wake (stop the loop).
  app.post('/internal/wake/cancel', needsDaemon, async (req) => {
    const { chatId } = parse(WakeCancelBody, req.body);
    return { ok: true, cancelled: daemon.wakes.cancel(chatId) };
  });

  // patch_goal_set / patch_goal_clear — set (or clear, with `goal: null`)
  // this chat's goal (spec/04 § Goals, spec/06 § Tools).
  app.post('/internal/goal', needsDaemon, async (req) => {
    const { chatId, goal, then, remindEvery, checkInEvery } = parse(GoalSetBody, req.body);
    return logged({ tool: 'patch_goal_set', callerChatId: chatId }, async () => {
      try {
        await daemon.goals.setGoal(chatId, goal, {
          ...(then !== undefined ? { then } : {}),
          ...(remindEvery !== undefined ? { remindEvery } : {}),
          ...(checkInEvery !== undefined ? { checkInEvery } : {}),
        });
      } catch (err) {
        throw chatFailure(err);
      }
      return { ok: true, goal };
    });
  });

  // patch_goal_clear — the agent asks to end its goal as met/impossible; the
  // goal judge must agree (spec/04 § Goals). A bare clear is not available here.
  app.post('/internal/goal/finish', needsDaemon, async (req) => {
    const { chatId, verdict, reason } = parse(GoalFinishBody, req.body);
    return logged({ tool: 'patch_goal_clear', callerChatId: chatId }, async () => {
      try {
        const out = await daemon.goals.claimOutcome(chatId, verdict, reason);
        return { ok: out.accepted, ...out };
      } catch (err) {
        throw chatFailure(err);
      }
    });
  });

  // patch_goal_appeal — the agent disputes the latest ruling on its goal; the
  // judge checks the evidence itself and accepts or rejects with a reason.
  app.post('/internal/goal/appeal', needsDaemon, async (req) => {
    const { chatId, verdict, argument, evidence } = parse(GoalAppealBody, req.body);
    return logged({ tool: 'patch_goal_appeal', callerChatId: chatId }, async () => {
      try {
        const out = await daemon.goals.appealRuling(chatId, { verdict, argument, evidence });
        return { ok: out.accepted, ...out };
      } catch (err) {
        throw chatFailure(err);
      }
    });
  });

  // patch_goal_get — read this chat's goal + live progress, or its most
  // recently finished one (spec/04 § Goals, spec/06 § Tools).
  app.get<{ Querystring: { chatId?: string } }>('/internal/goal', needsDaemon, async (req) => {
    const chatId = req.query.chatId;
    if (chatId === undefined || chatId.length === 0) {
      throw refuse(400, 'invalid_input', 'chatId is required');
    }
    const state = daemon.chatState.get(chatId);
    if (!state) throw refuse(404, 'chat_not_found', `no chat ${chatId}`);
    return {
      ok: true,
      goal: state.goal,
      goalQueue: state.goalQueue,
      goalReminderEvery: state.goalReminderEvery,
      goalCheckInEvery: state.goalCheckInEvery,
      goalProgress: state.goalProgress,
      lastGoal: state.lastGoal,
    };
  });

  // patch_watch — start a durable, host-owned background task.
  app.post('/internal/watch', needsDaemon, async (req) => {
    const {
      chatId,
      command,
      description,
      timeoutSec,
      checkInSec,
      wakeOnMatch,
      rerunOnReboot,
      cwd,
    } = parse(WatchStartBody, req.body);
    return logged({ tool: 'patch_watch', callerChatId: chatId }, () => {
      limit(`watch:${chatId}`);
      try {
        const rec = daemon.watches.start(chatId, {
          command,
          description,
          timeoutSec,
          ...(checkInSec !== undefined ? { checkInSec } : {}),
          ...(wakeOnMatch !== undefined ? { wakeOnMatch } : {}),
          ...(rerunOnReboot !== undefined ? { rerunOnReboot } : {}),
          ...(cwd !== undefined ? { cwd } : {}),
        });
        return { ok: true, taskId: rec.taskId };
      } catch (err) {
        throw chatFailure(err);
      }
    });
  });

  // patch_watch_list — every watch this chat has running or recently ended.
  app.get<{ Querystring: { chatId?: string } }>('/internal/watch', needsDaemon, async (req) => {
    const chatId = req.query.chatId;
    if (!chatId) throw refuse(400, 'invalid_input', 'chatId is required');
    return { tasks: daemon.watches.list(chatId) };
  });

  // patch_watch_output — a task's combined stdout+stderr.
  app.get<{ Params: { taskId: string }; Querystring: { chatId?: string; tail?: string } }>(
    '/internal/watch/:taskId/output',
    needsDaemon,
    async (req) => {
      const chatId = req.query.chatId;
      if (!chatId) throw refuse(400, 'invalid_input', 'chatId is required');
      const tail = req.query.tail !== undefined ? Number(req.query.tail) : undefined;
      if (tail !== undefined && (!Number.isInteger(tail) || tail < 0)) {
        throw refuse(400, 'invalid_input', 'tail must be a non-negative integer');
      }
      try {
        return { output: daemon.watch.output(chatId, req.params.taskId, tail) };
      } catch (err) {
        throw refuse(404, 'task_not_found', err);
      }
    },
  );

  // patch_watch_stop — kill a running task's process group outright.
  app.post<{ Params: { taskId: string } }>(
    '/internal/watch/:taskId/stop',
    needsDaemon,
    async (req) => {
      const { chatId } = parse(WatchStopBody, req.body);
      return { ok: true, stopped: daemon.watches.stop(chatId, req.params.taskId) };
    },
  );

  // --- Browser (spec/02 § Browser, spec/06 § Browser tools) -----------------

  // The agent browser (spec/06 § Browser tools): one JSON in, one JSON out.
  const browserRoute = <S extends z.ZodTypeAny>(
    name: string,
    schema: S,
    run: (body: z.infer<S>) => Promise<unknown> | unknown,
  ): void => {
    app.post(`/internal/browser/${name}`, needsDaemon, async (req) => {
      const input = parse(schema, req.body);
      try {
        const result = await run(input);
        return { ok: true, ...(result && typeof result === 'object' ? result : {}) };
      } catch (err) {
        throw browserFailure(err);
      }
    });
  };
  const browser = (): BrowserService => daemon.browser;
  const manager = (): BrowserManager => browser().manager;

  browserRoute('open', BrowserOpenBody, ({ chatId, url, profile }) =>
    manager().open({ url, ...(profile ? { profile: profile as BrowserProfile } : {}), chatId }),
  );
  browserRoute('read', BrowserReadBody, ({ tabId, ...readOpts }) =>
    manager().read(tabId, readOpts),
  );
  browserRoute('click', BrowserClickBody, (b) => manager().click(b.tabId, b.ref));

  // patch_browser_handoff — blocks until the user finishes with the tab.
  app.post('/internal/browser/handoff', needsDaemon, async (req, reply) => {
    const input = parse(BrowserHandoffBody, req.body);
    const { timeoutSeconds, share, ...rest } = input;
    try {
      if (share === true) {
        if (rest.callbackPort !== undefined || timeoutSeconds !== undefined) {
          return reply.code(400).send({
            error: 'invalid_input',
            message: 'share cannot be combined with callbackPort or timeoutSeconds',
          });
        }
        const { branchId: _branch, ...sharing } = rest;
        const shared = await browser().handoff.share(sharing);
        return { ok: true, ...shared };
      }
      // The agent's tool call is this request: when its connection goes (the MCP
      // child died, the turn was stopped) nobody is waiting for the answer, so
      // the hand-off is cancelled rather than left open for the user.
      const gone = new AbortController();
      reply.raw.on('close', () => {
        if (!reply.raw.writableEnded) gone.abort();
      });
      const result = await browser().handoff.request({
        ...rest,
        ...(timeoutSeconds !== undefined ? { timeoutMs: timeoutSeconds * 1000 } : {}),
        signal: gone.signal,
      });
      return { ok: true, ...result };
    } catch (err) {
      throw browserFailure(err);
    }
  });

  browserRoute('mouse', BrowserMouseBody, ({ chatId, tabId, ...pointer }) =>
    browser().mouse(chatId, tabId, pointer),
  );
  browserRoute('key', BrowserKeyBody, (b) => browser().key(b.chatId, b.tabId, b.keys));
  browserRoute('type', BrowserTypeBody, ({ tabId, ref, text, submit }) =>
    manager().type(tabId, ref, text, submit !== undefined ? { submit } : undefined),
  );
  browserRoute('fill_form', BrowserFillFormBody, (b) => manager().fillForm(b.tabId, b.fields));
  browserRoute('select', BrowserSelectBody, (b) => manager().select(b.tabId, b.ref, b.value));
  browserRoute('upload', BrowserUploadBody, (b) => manager().upload(b.tabId, b.filePaths, b.ref));
  browserRoute('screenshot', BrowserScreenshotBody, ({ tabId, ...shotOpts }) =>
    manager().screenshot(tabId, shotOpts),
  );
  browserRoute('close', BrowserTabIdBody, (b) => manager().close(b.tabId));
  browserRoute('navigate', BrowserNavigateBody, (b) =>
    manager().navigate(b.tabId, b.action, b.url),
  );
  browserRoute('switch_tab', BrowserTabIdBody, (b) => manager().switchTo(b.tabId));
  browserRoute('wait', BrowserWaitBody, ({ tabId, ...c }) => manager().waitFor(tabId, c));
  browserRoute('interact', BrowserInteractBody, ({ tabId, ...req }) =>
    manager().interact(tabId, req),
  );
  browserRoute('dialog', BrowserDialogBody, ({ tabId, ...req }) => manager().dialog(tabId, req));
  browserRoute('downloads', BrowserDownloadsBody, async (b) => ({
    downloads: await manager().downloadsOf(
      b.tabId,
      b.waitSeconds !== undefined ? b.waitSeconds * 1000 : undefined,
    ),
  }));
  browserRoute('state', BrowserStateBody, async ({ tabId, ...req }) => {
    const result = await browser().state(tabId, req);
    // `get` returns the state itself; everything else a small summary.
    return req.action === 'get' ? { state: result } : result;
  });
  browserRoute('eval', BrowserEvalBody, (b) =>
    manager().evaluate(b.tabId, b.expression, b.frameUrl ? { frameUrl: b.frameUrl } : {}),
  );
  browserRoute('console', BrowserConsoleBody, async ({ tabId, ...o }) => ({
    messages: await manager().consoleMessages(tabId, o),
  }));
  browserRoute('network', BrowserNetworkBody, ({ tabId, ...o }) => browser().network(tabId, o));
  browserRoute('viewport', BrowserViewportBody, ({ tabId, ...req }) =>
    manager().setViewport(tabId, req),
  );
  app.get('/internal/browser/tabs', needsDaemon, async () => ({
    ok: true,
    tabs: await manager().tabs(),
  }));

  // A caller blocked on a subagent (`wait: true`) whose connection dies before
  // the result arrives (the host or its tool bridge restarted under it) will
  // never read the answer. Stop waiting for it, so the result is delivered into
  // the parent as a turn instead of being resolved into a dead socket.
  const abandonDelegateWaitOnClose = (reply: FastifyReply, id: string): void => {
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) daemon.delegates.abandonWait(id);
    });
  };

  // patch_delegate — create a durable subagent chat under the caller.
  app.post('/internal/delegate', needsDaemon, async (req, reply) => {
    const { chatId, prompt, title, model, folder, account, disallowedTools, wait, callId } = parse(
      DelegateStartBody,
      req.body,
    );
    if (daemon.delegates.isDelegate(chatId)) {
      throw refuse(
        403,
        'forbidden',
        'An agent cannot start agents or chats; only a chat the user is in can.',
      );
    }
    const { id, label, result } = await logged(
      { tool: 'patch_delegate', callerChatId: chatId },
      async (entry) => {
        limit(`delegate:${chatId}`);
        let preferredAccountId: string | undefined;
        if (account !== undefined) {
          try {
            preferredAccountId = resolveSpawnAccount(account, model);
          } catch (err) {
            throw refuse(400, 'account_not_found', err);
          }
        }
        try {
          const created = await daemon.delegates.create({
            parentChatId: chatId,
            prompt,
            ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
            ...(title !== undefined ? { title } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(folder !== undefined ? { folder } : {}),
            ...(disallowedTools !== undefined ? { disallowedTools } : {}),
            ...(wait ? { wait } : {}),
            ...(callId !== undefined ? { callId } : {}),
          });
          entry.targetChatId = created.id;
          return created;
        } catch (err) {
          throw chatFailure(err);
        }
      },
    );
    if (!result) return { id, label };
    abandonDelegateWaitOnClose(reply, id);
    try {
      return { id, label, ...(await result) };
    } catch (err) {
      throw chatFailure(err);
    }
  });

  // patch_delegate_send — follow-up to one of the caller's own subagents.
  app.post('/internal/delegate/send', needsDaemon, async (req, reply) => {
    const input = parse(DelegateSendBody, req.body);
    const { chatId, id, message, wait } = input;
    try {
      const { result } = await daemon.delegates.send({
        parentChatId: chatId,
        id,
        message,
        ...(wait ? { wait } : {}),
      });
      if (result) {
        abandonDelegateWaitOnClose(reply, id);
        return { id, ...(await result) };
      }
      return { id };
    } catch (err) {
      throw refuse(400, 'invalid_input', err);
    }
  });

  // patch_delegate_list — every subagent the caller has created.
  app.get<{ Querystring: { chatId?: string } }>('/internal/delegate', needsDaemon, async (req) => {
    const input = parse(DelegateListQuery, req.query);
    const delegates = daemon.delegates.list(input.chatId);
    return { delegates };
  });

  // patch_delegate_stop — stop one of the caller's own subagents.
  app.post('/internal/delegate/stop', needsDaemon, async (req) => {
    const input = parse(DelegateStopBody, req.body);
    const stopped = await daemon.delegates.stop(input.chatId, input.id);
    return { ok: true, stopped };
  });

  // patch_spawn.
  app.post('/internal/spawn', needsDaemon, async (req) => {
    const input = parse(SpawnBody, req.body);
    const {
      folder,
      host,
      name,
      prompt,
      callerChatId,
      model,
      permissionMode,
      account,
      goal,
      hidden,
    } = input;
    if (callerChatId !== undefined && daemon.delegates.isDelegate(callerChatId)) {
      throw refuse(
        403,
        'forbidden',
        'An agent cannot start agents or chats; only a chat the user is in can.',
      );
    }
    return logged({ tool: 'patch_spawn', callerChatId }, async (entry) => {
      limit(`spawn:${callerChatId ?? 'anonymous'}`);
      let preferredAccountId: string | undefined;
      if (account !== undefined) {
        try {
          preferredAccountId = resolveSpawnAccount(account, model);
        } catch (err) {
          throw refuse(400, 'account_not_found', err);
        }
      }
      // spec/03 § Cross-chat tools — a call whose target is on the calling chat's
      // own host is short-circuited in-process; one naming another host
      // goes over the wire, relayed by the server to that host.
      if (host !== undefined && host !== daemon.hostId) {
        if (hidden === true) {
          throw refuse(
            400,
            'hidden_remote_unsupported',
            `patch_spawn: hidden can only be set on a chat created on this machine, not on ${host}. No chat was created.`,
          );
        }
        if (goal !== undefined) {
          throw refuse(
            400,
            'goal_remote_unsupported',
            `patch_spawn: a goal can only be set on a chat created on this host, not on ${host}. No chat was created.`,
          );
        }
        if (!callerChatId) {
          throw refuse(400, 'invalid_input', 'a cross-host spawn needs a calling chat');
        }
        if (!opts.spawnOnRemoteHost || !opts.isHostOnline) {
          throw refuse(
            503,
            'link_offline',
            `patch_spawn: this host has no server link, so it cannot spawn on ${host}`,
          );
        }
        if (!opts.isHostOnline(host)) {
          // Resolved INSIDE the turn rather than buffered: a tool result is part
          // of a turn in progress, and the agent decides what to do about the
          // host being down.
          throw refuse(409, 'host_offline', `patch_spawn: host ${host} is not online`);
        }
        // The named host answers with its OWN outcome (spec/03 § Cross-chat
        // tools). NO FALLBACK: this used to return `created:'remote'` the instant
        // the frame left, so a host that refused the spawn — no model
        // catalogue, unknown folder — reported success to an agent that then
        // orchestrated a chat which did not exist.
        try {
          const remote = await opts.spawnOnRemoteHost({
            host,
            sourceChatId: callerChatId,
            folder,
            ...(model !== undefined ? { model } : {}),
            ...(prompt !== undefined ? { prompt } : {}),
            ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
          });
          entry.targetChatId = remote.chatId;
          return {
            host,
            folder,
            created: 'remote' as const,
            ...(remote.chatId !== undefined ? { chatId: remote.chatId } : {}),
          };
        } catch (err) {
          const code = err instanceof RemoteSpawnError ? err.code : 'sdk_error';
          throw refuse(
            code === 'folder_not_found' ? 404 : code === 'no_model_catalogue' ? 409 : 502,
            code,
            err,
          );
        }
      }
      let chatId: string;
      try {
        chatId = await daemon.spawner.spawn({
          folder,
          ...(name !== undefined ? { name } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(hidden === true ? { hidden: true } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
          ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
          ...(callerChatId !== undefined ? { spawnedByChatId: callerChatId } : {}),
        });
      } catch (err) {
        // A host with no model catalogue is its own answer to the agent
        // (spec/04 § Spawn): it names a model or connects the credential there.
        // Folding it into `sdk_error` would tell the agent to retry the same
        // model-less spawn forever.
        const code =
          err instanceof FolderNotFoundError
            ? 'folder_not_found'
            : err instanceof NoModelCatalogueError
              ? 'no_model_catalogue'
              : 'sdk_error';
        throw refuse(
          code === 'folder_not_found' ? 404 : code === 'no_model_catalogue' ? 409 : 500,
          code,
          err,
        );
      }
      entry.targetChatId = chatId;
      if (goal !== undefined) {
        try {
          await daemon.goals.setGoal(chatId, goal);
        } catch (err) {
          throw refuse(
            500,
            'goal_failed',
            `patch_spawn created chat ${chatId} but setting its goal failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
      if (opts.emitWire && callerChatId) {
        opts.emitWire({
          type: 'patch.spawn',
          sourceChatId: callerChatId,
          // A local `patch_spawn` creates the chat on THIS host. The frame is
          // the audit record of that, so it names the host explicitly
          // rather than leaving a reader to assume the caller's.
          hostId: daemon.hostId,
          folder,
          ...(model !== undefined ? { model } : {}),
          prompt: prompt ?? '',
        });
      }
      // Names the host, so the agent can address the new chat afterwards
      // without assuming it landed on its own.
      return { chatId, host: daemon.hostId };
    });
  });

  // patch_history — a page of the chat's record, read from the server
  // (spec/03 § Cross-chat tools) whichever host owns the chat.
  app.get<{ Params: { id: string } }>('/internal/history/:id', needsDaemon, async (req) => {
    const { id } = parse(StopParams, req.params);
    const q = parse(HistoryQuery, req.query);
    if (!opts.historyFromServer) {
      throw refuse(503, 'unavailable', 'patch_history: no Patch server to read from');
    }
    return logged(
      { tool: 'patch_history', callerChatId: q.callerChatId, targetChatId: id },
      async () => {
        try {
          return spoken(
            await opts.historyFromServer!({
              sourceChatId: q.callerChatId ?? 'cli',
              targetChatId: id,
              ...(q.fromSeq !== undefined ? { fromSeq: q.fromSeq } : {}),
              ...(q.limit !== undefined ? { limit: Math.min(200, q.limit) } : {}),
            }),
          );
        } catch (err) {
          throw relayFailure(err);
        }
      },
    );
  });

  // patch_set_timer / patch_update_timer / patch_cancel_timer / patch_list_timers.
  app.post('/internal/timers', needsDaemon, async (req) => {
    const body = parse(TimerRequestBody, req.body);
    if (!opts.timers) throw refuse(503, 'unavailable', 'timers: no Patch server to ask');
    try {
      return { message: await opts.timers(body) };
    } catch (err) {
      throw refuse(409, 'timer_refused', err);
    }
  });

  // patch_list_screens / patch_show_on_screen / patch_update_screen / patch_remove_from_screen.
  app.post('/internal/screens', needsDaemon, async (req) => {
    const body = parse(ScreenRequestBody, req.body);
    if (!opts.screens) throw refuse(503, 'unavailable', 'screens: no Patch server to ask');
    try {
      return { message: await opts.screens(body) };
    } catch (err) {
      throw refuse(409, 'screen_refused', err);
    }
  });

  // patch_list_chats.
  app.get('/internal/chats', needsDaemon, async (req) => {
    const q = parse(ListChatsQuery, req.query);
    // spec/03 § Cross-chat tools, spec/12 § Chat status — the list spans the
    // account and every entry carries the server's status, so only the server
    // can answer. NO FALLBACK to this host's own chats: a list that silently
    // omits another host's chats, or shows this host's view of a status, reads
    // as the truth when it is not. A caller outside a chat (the CLI in a
    // terminal) names none.
    if (!opts.listAccountChats) {
      throw refuse(503, 'unavailable', 'listing chats: no Patch server to ask');
    }
    return logged({ tool: 'patch_list_chats', callerChatId: q.callerChatId }, async () => {
      let chats: Awaited<ReturnType<NonNullable<typeof opts.listAccountChats>>>;
      try {
        chats = await opts.listAccountChats!(q.callerChatId ?? 'cli', q.scope);
      } catch (err) {
        throw refuse(502, 'server_unreachable', err);
      }
      if (q.scope === 'open') {
        const wanted = (v: 'true' | 'false' | undefined): boolean | undefined =>
          v === undefined ? undefined : v === 'true';
        const narrowed = filterOpen(chats, { hidden: wanted(q.hidden), jobs: wanted(q.jobs) });
        return spoken(pageOpenChats(narrowed, q.offset ?? 0, q.limit ?? OPEN_CHATS_PAGE));
      }
      return spoken({ chats });
    });
  });

  // patch_search_chats — answered by the server for the whole account; no
  // local fallback, a partial answer would read as "nothing else matches".
  app.get('/internal/search-chats', async (req) => {
    const q = parse(SearchChatsQuery, req.query);
    if (!opts.searchAccountChats) throw refuse(503, 'chat search not configured');
    return logged({ tool: 'patch_search_chats', callerChatId: q.callerChatId }, async () => {
      let answer: Awaited<ReturnType<NonNullable<typeof opts.searchAccountChats>>>;
      try {
        answer = await opts.searchAccountChats!(q.callerChatId, q.query, q.limit);
      } catch (err) {
        throw refuse(502, 'search_unavailable', err);
      }
      // The agent finds a chat by its chatId and reads it with patch_peek /
      // patch_history, which route to the owning machine themselves. Naming the
      // machine here only invites the agent to reason about hosts.
      return spoken({
        ...answer,
        results: (answer.results as Array<Record<string, unknown>>).map(
          ({ hostId: _hostId, ...rest }) => rest,
        ),
      });
    });
  });

  // patch_activity — gathered server-side from every host's chat logs
  // (spec/06 § Cross-chat toolset): no local fallback exists, unlike
  // patch_list_chats's own-host partial view.
  app.get('/internal/activity', async (req) => {
    const q = parse(ActivityQuery, req.query);
    if (!opts.getActivity) throw refuse(503, 'activity not configured');
    return logged({ tool: 'patch_activity', callerChatId: q.callerChatId }, async () => {
      try {
        return spoken(
          await opts.getActivity!(
            q.callerChatId,
            q.since,
            q.until,
            q.messagesCursor,
            q.limit,
            q.includeSessions,
            q.sessionsCursor,
          ),
        );
      } catch (err) {
        throw refuse(502, 'activity_unavailable', err);
      }
    });
  });

  // patch_stop.
  app.post<{ Params: { id: string } }>('/internal/stop/:id', needsDaemon, async (req) => {
    const { id } = parse(StopParams, req.params);
    const callerChatId =
      typeof (req.body as { callerChatId?: unknown } | undefined)?.callerChatId === 'string'
        ? ((req.body as { callerChatId?: string }).callerChatId as string)
        : undefined;
    return logged({ tool: 'patch_stop', callerChatId, targetChatId: id }, async () => {
      limit(`stop:${callerChatId ?? 'anonymous'}`);
      try {
        // stopChat is already idempotent (no-op if already idle).
        // We still prefer to surface chat-not-found so callers learn typos.
        if (!daemon.chatState.has(id)) {
          // Not on this host: relay to whichever host owns it. NO
          // FALLBACK — the owner's refusal (or silence) comes back as the error.
          if (!opts.stopRemoteChat || !callerChatId) throw new ChatNotFoundError(id);
          await opts.stopRemoteChat({ sourceChatId: callerChatId, targetChatId: id });
          return { ok: true };
        }
        if (daemon.refusals.refuseUnlessCapable(id, 'interrupt')) {
          throw new Refusal(409, INTERRUPT_UNSUPPORTED);
        }
        await daemon.stopChat(id, 'other');
        if (opts.emitWire && callerChatId) {
          opts.emitWire({ type: 'patch.stop', sourceChatId: callerChatId, targetChatId: id });
        }
        return { ok: true };
      } catch (err) {
        if (err instanceof Refusal) throw err;
        const notFound =
          err instanceof ChatNotFoundError ||
          (err instanceof RemoteRelayError && err.code === 'chat_not_found');
        throw refuse(notFound ? 404 : 500, notFound ? 'chat_not_found' : 'sdk_error', err);
      }
    });
  });

  // patch_artifact — publish an HTML file from the chat folder as a page the
  // user can open (spec/14 § Artifacts). Reads the file host-side (Claude
  // runs here), ships it to the server (which owns the public origin), then
  // stamps a slim `chat.artifact` into the chat's stream.
  app.post('/internal/artifact', needsDaemon, async (req) => {
    const { path, title, callerChatId } = parse(ArtifactBody, req.body);
    const state = daemon.chatState.get(callerChatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    if (!opts.publishArtifact) {
      throw refuse(
        503,
        'artifact_publisher_unavailable',
        'artifact publishing is not wired on this host',
      );
    }
    return logged({ tool: 'patch_artifact', callerChatId }, async () => {
      let relPath: string;
      let html: string;
      try {
        const resolved = resolveArtifactPath(state.folder, path);
        relPath = resolved.relPath;
        const stat = statSync(resolved.absPath);
        if (!stat.isFile()) throw new ArtifactInputError(`not a file: ${path}`);
        if (stat.size > MAX_ARTIFACT_BYTES) {
          throw new ArtifactInputError(
            `artifact is ${stat.size} bytes — the limit is ${MAX_ARTIFACT_BYTES}`,
          );
        }
        html = readFileSync(resolved.absPath, 'utf8');
        if (html.trim().length === 0) {
          throw new ArtifactInputError(`artifact file is empty: ${path}`);
        }
      } catch (err) {
        const notFound =
          (err as NodeJS.ErrnoException).code === 'ENOENT' ||
          (err as NodeJS.ErrnoException).code === 'ENOTDIR';
        throw notFound
          ? new Refusal(404, {
              error: 'artifact_not_found',
              message: `file not found in the chat folder: ${path}`,
            })
          : refuse(400, 'invalid_input', err);
      }
      const resolvedTitle = title ?? basename(relPath);
      const artifactId = artifactIdFor(callerChatId, relPath);
      let url: string;
      try {
        const published = await opts.publishArtifact!({
          chatId: callerChatId,
          artifactId,
          title: resolvedTitle,
          path: relPath,
          html: toDocument(html, resolvedTitle),
        });
        url = published.url;
      } catch (err) {
        throw refuse(502, 'artifact_publish_failed', err);
      }
      daemon.chatEvents.artifact(callerChatId, {
        artifactId,
        title: resolvedTitle,
        url,
        path: relPath,
      });
      return { ok: true, artifactId, url, title: resolvedTitle, path: relPath };
    });
  });

  // patch_artifact_list / patch_artifact_archive — the server owns the list
  // and the archived state, so both are the chat's own REST routes relayed over
  // the link. Only the caller's own chat is reachable.
  const serverArtifacts = async (
    tool: string,
    callerChatId: string,
    call: Parameters<ServerApiRpc>[0],
  ): Promise<unknown> => {
    if (!opts.serverApi) {
      throw refuse(503, 'server_api_unavailable', 'the server link is not wired on this host');
    }
    return logged({ tool, callerChatId }, async () => {
      let ans;
      try {
        ans = await opts.serverApi!(call);
      } catch (err) {
        throw linkFailure(err, 502);
      }
      if (ans.status >= 400) {
        throw new Refusal(ans.status, {
          error: 'artifact_request_failed',
          message: typeof ans.body === 'string' ? ans.body : JSON.stringify(ans.body),
        });
      }
      return ans.body;
    });
  };
  app.post('/internal/artifact-list', needsDaemon, async (req) => {
    const { archived, callerChatId } = parse(ArtifactListBody, req.body);
    if (!daemon.chatState.get(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    return serverArtifacts('patch_artifact_list', callerChatId, {
      method: 'GET',
      path: `/api/chats/${encodeURIComponent(callerChatId)}/artifacts${archived ? '?archived=true' : ''}`,
    });
  });
  app.post('/internal/artifact-archive', needsDaemon, async (req) => {
    const { artifactIds, restore, callerChatId } = parse(ArtifactArchiveBody, req.body);
    if (!daemon.chatState.get(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    return serverArtifacts('patch_artifact_archive', callerChatId, {
      method: 'POST',
      path: `/api/chats/${encodeURIComponent(callerChatId)}/artifacts/archive`,
      body: { artifactIds, archived: restore !== true },
    });
  });

  // patch_pad_* — design spaces the user edits (spec/14 § Pads). The host reads the
  // folder (Claude runs here) and the server owns the Pad. Create, update and
  // reply also stamp a Pad card into the chat (a `chat.artifact` whose id is
  // `pad-<padId>`), so the chat always carries a way into the Pad.
  app.post('/internal/pad', needsDaemon, async (req) => {
    const input = parse(PadBody, req.body);
    const { op, callerChatId, dir, padId, name, app: appName, device, text, surface } = input;
    const state = daemon.chatState.get(callerChatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    if (!opts.padRequest) throw refuse(503, 'pads_unavailable', 'pads are not wired on this host');
    return logged({ tool: `patch_pad_${op}`, callerChatId }, async () => {
      let result: unknown;
      try {
        if (op === 'create' && !name) throw new PadInputError('name is required');
        if ((op === 'update' || op === 'reply' || op === 'collect') && !padId)
          throw new PadInputError('padId is required');
        if (op === 'reply' && !text) throw new PadInputError('text is required');
        const files =
          op === 'create' || op === 'update' ? bundleDir(state.folder, dir ?? '') : undefined;
        result = await opts.padRequest!({
          op,
          chatId: callerChatId,
          ...(padId !== undefined ? { padId } : {}),
          ...(name !== undefined ? { name } : {}),
          ...(appName !== undefined ? { app: appName } : {}),
          ...(device !== undefined ? { device } : {}),
          ...(files !== undefined ? { files } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(surface !== undefined ? { surface } : {}),
        });
        if (op === 'capture') result = saveCapture(state.folder, result);
      } catch (err) {
        throw err instanceof PadInputError
          ? refuse(400, 'invalid_input', err)
          : refuse(502, 'pad_failed', err);
      }
      // A collect's evidence is the [Pad] message it delivers, as an editor Send's is.
      if (op === 'create' || op === 'update' || op === 'reply') {
        const pad = result as { id: string; name: string };
        daemon.chatEvents.artifact(callerChatId, {
          artifactId: `pad-${pad.id}`,
          title: pad.name,
          url: `/pads/${pad.id}`,
          path: `pad:${pad.id}`,
        });
      }
      return result;
    });
  });

  // patch_meeting_notes — the agent adds to or edits the notes of the meeting
  // running in its own chat. A refusal (no meeting, unknown point, a figure with
  // no source) goes back to the agent as the error.
  app.post('/internal/meeting-notes', needsDaemon, async (req) => {
    const body = req.body as { callerChatId?: unknown; edit?: unknown };
    const parsed = MeetingAgentNotesEdit.safeParse(body?.edit);
    if (typeof body?.callerChatId !== 'string' || !parsed.success) {
      throw refuse(
        400,
        'invalid_input',
        parsed.success ? 'callerChatId is required' : parsed.error.message,
      );
    }
    if (!opts.meetingAgentEdit) {
      throw refuse(503, 'meetings_unavailable', 'meeting mode is not wired on this host');
    }
    const { callerChatId } = body;
    return logged({ tool: 'patch_meeting_notes', callerChatId }, () => {
      try {
        return { ok: true, changed: opts.meetingAgentEdit!(callerChatId, parsed.data) };
      } catch (err) {
        throw refuse(409, 'meeting_edit_failed', err);
      }
    });
  });

  // view_file — put a file on the USER's screen (spec/14 § Tool calls).
  //
  // The distinction from Read is who the bytes are for: Read feeds Claude,
  // this feeds the user. So the file is published as a page (same server-side store
  // and sandboxed origin as an artifact) and the tool hands back only a small
  // ack naming where it went — the image never enters the model's context.
  // Unlike patch_artifact it does NOT stamp a chat.artifact card: the point is
  // that it renders inline where the call happened.
  app.post('/internal/view_file', needsDaemon, async (req) => {
    const { file_path: filePath, callerChatId } = parse(ViewFileBody, req.body);
    const state = daemon.chatState.get(callerChatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    if (!opts.publishArtifact) {
      throw refuse(
        503,
        'artifact_publisher_unavailable',
        'view_file needs artifact publishing, which is not wired on this host',
      );
    }
    return logged({ tool: 'view_file', callerChatId }, async () => {
      let relPath: string;
      let absPath: string;
      let kind: ViewFileKind;
      let size: { width: number; height: number } | undefined;
      let html: string | undefined;
      let raw: { contentType: string; base64: string; filename?: string } | undefined;
      let fileBytes: number | undefined;
      try {
        const configDir = daemon.chatConfigDir(callerChatId);
        const resolved = resolveViewFilePath(state.folder, filePath, configDir ? [configDir] : []);
        relPath = resolved.relPath;
        absPath = resolved.absPath;
        kind = resolved.kind;
        const stat = statSync(absPath);
        if (!stat.isFile()) throw new ArtifactInputError(`not a file: ${filePath}`);
        // Everything but a page is served byte-for-byte with its own content-type,
        // NOT wrapped in an HTML page: an `<img>`, `<video>` or audio player needs
        // real bytes at its `src`, the browser's PDF viewer will not start inside
        // the sandboxed frame a wrapper page always is, and a file is offered as a
        // download under its own name.
        const limits: Record<ViewFileKind, [label: string, max: number]> = {
          image: ['image', MAX_VIEW_IMAGE_BYTES],
          pdf: ['pdf', MAX_VIEW_PDF_BYTES],
          audio: ['audio', MAX_VIEW_PDF_BYTES],
          video: ['video', MAX_VIEW_VIDEO_BYTES],
          file: ['file', MAX_VIEW_FILE_BYTES],
          html: ['page', MAX_ARTIFACT_BYTES],
        };
        const [label, max] = limits[kind];
        if (stat.size > max) {
          throw new ArtifactInputError(`${label} is ${stat.size} bytes — the limit is ${max}`);
        }
        if (kind === 'html') {
          const source = readFileSync(absPath, 'utf8');
          if (source.trim().length === 0) {
            throw new ArtifactInputError(`file is empty: ${filePath}`);
          }
          html = toDocument(source, basename(relPath));
        } else {
          const bytes = readFileSync(absPath);
          raw = {
            contentType: resolved.mime,
            base64: bytes.toString('base64'),
            filename: basename(relPath),
          };
          // The ack carries a picture's real size so the chat can reserve its box
          // before the <img> loads; otherwise the transcript reflows as each lands.
          if (kind === 'image') size = imageSize(bytes);
          if (kind === 'video' || kind === 'file') fileBytes = stat.size;
        }
      } catch (err) {
        const notFound =
          (err as NodeJS.ErrnoException).code === 'ENOENT' ||
          (err as NodeJS.ErrnoException).code === 'ENOTDIR';
        throw notFound
          ? new Refusal(404, {
              error: 'view_file_not_found',
              message: `file not found in the chat folder: ${filePath}`,
            })
          : refuse(400, 'invalid_input', err);
      }

      // Namespaced away from `patch_artifact`'s id for the same path, so viewing
      // a page never overwrites the artifact card published from it.
      const name = basename(relPath);
      let url: string;
      try {
        const published = await opts.publishArtifact!({
          chatId: callerChatId,
          artifactId: artifactIdFor(callerChatId, `view_file\u0000${relPath}`),
          title: name,
          path: relPath,
          ...(html !== undefined ? { html } : {}),
          ...(raw !== undefined ? { raw } : {}),
        });
        url = published.url;
      } catch (err) {
        throw refuse(502, 'view_file_publish_failed', err);
      }

      // A downloadable file also gets an inline preview page, published under its
      // own id. A previewable file whose page cannot be built still succeeds as a
      // download card, but the ack says why there is no preview.
      const preview =
        kind === 'file'
          ? await publishPreview(callerChatId, absPath, name, relPath, 'view_file_preview', relPath)
          : {};
      return {
        ok: true,
        shown: true,
        kind,
        url,
        name,
        path: relPath,
        // Where the file sits on this host: the desktop app opens it from here.
        absPath,
        ...preview,
        ...(size ?? {}),
        ...(fileBytes !== undefined ? { size: fileBytes } : {}),
      };
    });
  });

  /** The inline preview page of a previewable file; a preview that cannot be built says why and leaves the card intact. */
  const publishPreview = async (
    chatId: string,
    absPath: string,
    name: string,
    path: string,
    idPrefix: string,
    idKey: string,
  ): Promise<{ previewUrl?: string; previewError?: string }> => {
    const ext = extname(absPath).toLowerCase();
    if (!previewable(ext)) return {};
    try {
      if (!opts.publishArtifact) throw new Error('artifact publishing is not wired on this host');
      const published = await opts.publishArtifact({
        chatId,
        artifactId: artifactIdFor(chatId, `${idPrefix}\u0000${idKey}`),
        title: name,
        path,
        html: await buildPreviewHtml(absPath, ext, name),
      });
      return { previewUrl: published.url };
    } catch (err) {
      return { previewError: err instanceof Error ? err.message : String(err) };
    }
  };

  // link_file — point the USER at a file that lives on this host's disk, wherever
  // it is. Nothing is read, copied or published: the ack is the name, absolute
  // path and size, and the desktop app opens it from there (open file / show in
  // folder) when its own host owns the chat. A missing path is a loud 404.
  app.post('/internal/link_file', needsDaemon, async (req) => {
    const { file_path: filePath, callerChatId } = parse(LinkFileBody, req.body);
    if (!daemon.chatState.get(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    return logged({ tool: 'link_file', callerChatId }, async () => {
      const expanded =
        filePath === '~' || filePath.startsWith('~/')
          ? join(homedir(), filePath.slice(1))
          : filePath;
      if (!isAbsolute(expanded)) {
        throw refuse(
          400,
          'invalid_input',
          `link_file needs an absolute path (or one starting with ~/): ${filePath}`,
        );
      }
      const absPath = resolve(expanded);
      let stat: Stats;
      try {
        stat = statSync(absPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        throw code === 'ENOENT' || code === 'ENOTDIR'
          ? refuse(404, 'link_file_not_found', `nothing at ${absPath}`)
          : refuse(400, 'invalid_input', `cannot read ${absPath}: ${errorMessage(err)}`);
      }
      // A previewable file also gets the same inline preview page a view_file
      // card has, published from here (the file is on this host's disk).
      const name = basename(absPath);
      const preview = stat.isFile()
        ? await publishPreview(callerChatId, absPath, name, name, 'link_file_preview', absPath)
        : {};
      return {
        ok: true,
        linked: true,
        kind: 'link',
        name,
        absPath,
        isDirectory: stat.isDirectory(),
        ...(stat.isFile() ? { size: stat.size } : {}),
        ...preview,
      };
    });
  });

  // patch_notify.
  app.post('/internal/notify', needsDaemon, async (req) => {
    const start = Date.now();
    const input = parse(NotifyBody, req.body);
    const { channel, message, priority, deviceId, deepLink, quickReplies, spoken, callerChatId } =
      input;
    if (spoken !== undefined && priority !== 'urgent') {
      throw refuse(400, 'invalid_input', "spoken is only read out with importance 'urgent'");
    }
    limit(`notify:${callerChatId}`, { tool: 'patch_notify', callerChatId });
    if (!daemon.chatState.has(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    // A notification takes its chat out of Archived only (spec/04 § Current
    // status). It never unhides: Hidden is the user's call.
    daemon.lifecycle.unarchiveForNotify(callerChatId);
    // An urgent notification is the agent saying the user must see this now, so
    // it ends the snooze (spec/04 § Snooze); every other level leaves it be.
    if (priority === 'urgent' && isSnoozedNow(daemon.chatState.get(callerChatId))) {
      await daemon.snooze.set(callerChatId, null, { byAgent: true });
    }
    if (opts.emitWire) {
      const event: WireEvent = {
        type: 'notify',
        chatId: callerChatId,
        ...(channel !== undefined ? { channel } : {}),
        message,
        ...(priority !== undefined ? { priority } : {}),
        ...(deviceId !== undefined ? { deviceId } : {}),
        ...(deepLink !== undefined ? { deepLink } : {}),
        ...(quickReplies !== undefined && quickReplies.length > 0
          ? { actions: { kind: 'message' as const, quickReplies } }
          : {}),
        ...(spoken !== undefined ? { spoken } : {}),
      };
      opts.emitWire(event);
    }
    // A speakers notify needs nothing more here: the server speaks it on a
    // connected voice device, or pushes it (spec/09 § speakers, spec/16).
    toolLog({ tool: 'patch_notify', callerChatId, durationMs: Date.now() - start, ok: true });
    // A snoozed chat's own alerts still get through (spec/09 § Snoozed chats);
    // tell it it is snoozed.
    if (isSnoozedNow(daemon.chatState.get(callerChatId))) return DELIVERED_WHILE_SNOOZED;
    return { ok: true };
  });

  // patch_phone (experimental): control the linked phone from a chat.
  app.post('/internal/phone', needsDaemon, async (req) => {
    if (!opts.experimentalPhoneControl?.()) {
      throw refuse(
        403,
        'experimental_off',
        'patch_phone is experimental: turn on Settings → Experimental features → Phone control first',
      );
    }
    const input = parse(PhoneBody, req.body);
    const { callerChatId, command } = input;
    if (!daemon.chatState.has(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    if (!opts.emitWire) {
      throw refuse(503, 'not_connected', 'this host has no server link to reach the phone through');
    }
    opts.emitWire({ type: 'phone.control', chatId: callerChatId, command });
    return { ok: true, note: 'sent to the phone; delivery is not confirmed' };
  });

  // patch_ask_human. The escalation that permissions and questions do not
  // cover: the agent is blocked until a person does something in the physical
  // world -- grant a permission macOS will only take by hand, plug a cable in,
  // put the bins out. It is not a decision to make and not a tool to approve,
  // so neither existing path fits, and without this an agent in that position
  // can only write into a chat nobody is looking at.
  app.post('/internal/ask_human', needsDaemon, async (req) => {
    const start = Date.now();
    const input = parse(AskHumanBody, req.body);
    const { task, why, resumeAt, callerChatId } = input;
    limit(`ask_human:${callerChatId}`, { tool: 'patch_ask_human', callerChatId });
    const state = daemon.chatState.get(callerChatId);
    if (!state) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    // Blocked on a person is the definition of "cannot stay hidden" — and it is
    // the same fact about the chat as an unanswered question, so it is recorded
    // as one. `declareStatus` persists it and un-archives; the task text becomes
    // the line the row shows, which is why it is written as an instruction the
    // user could follow without opening the chat.
    //
    // This used to un-archive and nothing else, so the task existed only inside
    // a notification that had already gone. Miss the push and the chat read as
    // idle like every other — the one chat in a month that genuinely needed a
    // person, indistinguishable from the ones that merely finished.
    await daemon.lifecycle.declareStatus(callerChatId, 'question', task);
    // An armed goal waits too, rather than being judged impossible meanwhile.
    daemon.goals.holdForUser(callerChatId, resumeAt);
    if (opts.emitWire) {
      const event: WireEvent = {
        type: 'notify',
        chatId: callerChatId,
        // No channel: the server puts it where the user is (the computer and
        // the phone both for an ask), rather than on the phone alone.
        kind: 'ask',
        message: `${state.name ?? 'A chat'} needs you to: ${task}${why ? ` (${why})` : ''}`,
        priority: 'normal',
      };
      opts.emitWire(event);
    }
    app.log.info({ chatId: callerChatId, task, why }, 'patch_ask_human: blocked on the user');
    toolLog({ tool: 'patch_ask_human', callerChatId, durationMs: Date.now() - start, ok: true });
    if (isSnoozedNow(state)) return DELIVERED_WHILE_SNOOZED;
    return { ok: true };
  });

  // patch_ask_human with done:true. The agent can see the action it asked for
  // has happened, so it clears its own ask: same effect as the user's Done,
  // minus the "user says they have done this" turn (the agent is the one running).
  app.post('/internal/ask_human_done', needsDaemon, async (req) => {
    const start = Date.now();
    const input = parse(AskHumanDoneBody, req.body);
    const { callerChatId } = input;
    if (!daemon.chatState.get(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    try {
      await daemon.lifecycle.resolveAsk(callerChatId, 'agent');
    } catch (e) {
      throw refuse(409, 'no_pending_ask', (e as Error).message);
    }
    toolLog({ tool: 'patch_ask_human', callerChatId, durationMs: Date.now() - start, ok: true });
    return { ok: true };
  });

  // patch_surface. The third way into the sidebar, and the ONLY one an agent
  // elects for itself: a permission is a request the platform is holding and a
  // question is the chat being stuck, but a surface is a judgement — "of the
  // twenty things that ran overnight, this is one of the ones worth your
  // morning". Nothing is blocked and nothing is asked; the chat stops being
  // hidden, carries a line saying why, and tells the user with a push.
  //
  // It used to be silent, which meant an agent bringing a chat back had to
  // remember a second call (patch_notify) or the user never found out.
  app.post('/internal/surface', needsDaemon, async (req) => {
    const start = Date.now();
    const input = parse(SurfaceBody, req.body);
    const { summary, callerChatId } = input;
    limit(`report:${callerChatId}`, { tool: 'patch_surface', callerChatId });
    if (!daemon.chatState.has(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    const state = daemon.chatState.get(callerChatId);
    await daemon.lifecycle.declareStatus(callerChatId, 'report', summary);
    if (opts.emitWire) {
      const event: WireEvent = {
        type: 'notify',
        chatId: callerChatId,
        // No channel: a toast at the computer, a push away from it.
        message: `${state?.name ?? 'A chat'}: ${summary}`,
        priority: 'normal',
      };
      opts.emitWire(event);
    }
    app.log.info({ chatId: callerChatId, summary }, 'patch_surface: worth the user seeing');
    toolLog({ tool: 'patch_surface', callerChatId, durationMs: Date.now() - start, ok: true });
    return { ok: true };
  });

  // patch_call.
  app.post('/internal/call', needsDaemon, async (req) => {
    const start = Date.now();
    const input = parse(CallBody, req.body);
    const { callerChatId } = input;
    const targetChatId = input.chatId ?? callerChatId;
    limit(`call:${callerChatId}`, { tool: 'patch_call', callerChatId, targetChatId });
    if (!daemon.chatState.has(targetChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${targetChatId}`);
    }
    // spec/07 § Agent-initiated voice — the user has turned agent calls off:
    // nothing rings, nothing is spoken, and the agent is told why.
    if (opts.agentsCanCall?.() === false) {
      toolLog({
        tool: 'patch_call',
        callerChatId,
        targetChatId,
        durationMs: Date.now() - start,
        ok: true,
        err: 'calls_off',
      });
      return {
        ok: true,
        rang: false,
        message:
          'The user has turned off agent calls (Settings → Voice calls), so nothing rang. Reach them another way if it matters.',
      };
    }
    // spec/07 § Agent-initiated voice: a session already open takes the message
    // as speech at the next pause — ringing a surface the user is demonstrably
    // already on would be the wrong doorbell. This is also the ONLY way a quiet
    // hands-free session ever speaks (spec/07 § Session modes).
    const spokenIntoOpenCall =
      input.message !== undefined && input.message.trim() !== ''
        ? (opts.interruptOpenCall?.(input.message) ?? false)
        : false;
    if (opts.emitWire && !spokenIntoOpenCall) {
      const event: WireEvent = {
        type: 'patch.call',
        chatId: targetChatId,
        ...(input.message !== undefined ? { message: input.message } : {}),
      };
      opts.emitWire(event);
    }
    toolLog({
      tool: 'patch_call',
      callerChatId,
      targetChatId,
      durationMs: Date.now() - start,
      ok: true,
    });
    return { ok: true, spokenIntoOpenCall };
  });

  // patch_end_call.
  app.post('/internal/end_call', needsDaemon, async (req) => {
    const start = Date.now();
    const input = parse(EndCallBody, req.body);
    const { callerChatId } = input;
    const targetChatId = input.chatId ?? callerChatId;
    if (!opts.endOpenCall) {
      throw refuse(
        503,
        'voice_unavailable',
        'this host runs no audio server, so it has no call to end',
      );
    }
    const ended = await opts.endOpenCall(targetChatId, input.message);
    toolLog({
      tool: 'patch_end_call',
      callerChatId,
      targetChatId,
      durationMs: Date.now() - start,
      ok: true,
    });
    return { ok: true, ended };
  });

  // patch_job_*. The jobs live on the server; these routes are the agent's way to them.
  const needsJobs = { preHandler: gate(() => opts.jobs !== undefined, 'jobs not configured') };
  const jobFailure = (err: unknown): unknown => {
    const name = (err as Error).name;
    if (err instanceof JobNotFoundError || name === 'JobNotFoundError') {
      return refuse(404, 'job_not_found', err);
    }
    if (err instanceof JobsLinkOfflineError) return refuse(503, 'link_offline', err);
    if (name === 'JobInvalidInputError') return refuse(400, 'invalid_input', err);
    return err;
  };
  /** A job tool call: logged when it has a tool name, the store's failures answered with their status. */
  const jobCall = async <T>(tool: string | undefined, call: () => T | Promise<T>): Promise<T> => {
    const start = Date.now();
    try {
      const value = await call();
      if (tool) toolLog({ tool, durationMs: Date.now() - start, ok: true });
      return value;
    } catch (err) {
      throw jobFailure(err);
    }
  };
  app.get('/internal/jobs', needsJobs, async () => ({
    jobs: await jobCall('patch_job_list', () => opts.jobs!.list()),
  }));
  app.post('/internal/jobs', needsJobs, async (req) => {
    const job = await jobCall('patch_job_create', () =>
      opts.jobs!.create(parse(JobCreateSchema, req.body)),
    );
    return { jobId: job.id, job };
  });
  app.patch<{ Params: { id: string } }>('/internal/jobs/:id', needsJobs, async (req) => {
    const patch = parse(JobUpdateSchema, req.body);
    return { job: await jobCall('patch_job_update', () => opts.jobs!.patch(req.params.id, patch)) };
  });
  app.delete<{ Params: { id: string } }>('/internal/jobs/:id', needsJobs, async (req) => {
    await jobCall('patch_job_delete', async () => {
      if (!(await opts.jobs!.delete(req.params.id))) throw refuse(404, 'job_not_found');
    });
    return { ok: true };
  });
  for (const action of ['enable', 'disable'] as const) {
    app.post<{ Params: { id: string } }>(
      `/internal/jobs/:id/${action}`,
      needsJobs,
      async (req) => ({
        job: await jobCall(undefined, () => opts.jobs![action](req.params.id)),
      }),
    );
  }
  // patch_watch_webhook* — a job that belongs to the calling chat (spec/08 § Chat watches).
  const WATCH_DEFAULT_MESSAGE = 'A webhook you are watching fired.';
  app.post('/internal/webhook-watch', needsJobs, async (req) => {
    const body = parse(WebhookWatchBody, req.body);
    if (body.until !== undefined && body.for !== undefined) {
      throw refuse(400, 'invalid_input', 'give at most one of `until` and `for`');
    }
    let expiresAt: number | undefined;
    if (body.until !== undefined) {
      expiresAt = Date.parse(body.until);
      if (Number.isNaN(expiresAt))
        throw refuse(400, 'invalid_input', '`until` is not a valid ISO 8601 time');
    } else if (body.for !== undefined) {
      try {
        expiresAt = Date.now() + parseDelayMs(body.for);
      } catch (err) {
        throw refuse(400, 'invalid_input', (err as Error).message);
      }
    }
    if (expiresAt !== undefined && expiresAt <= Date.now()) {
      throw refuse(400, 'invalid_input', 'the watch would already have expired');
    }
    let secret: string | undefined;
    let trigger: JobCreateBody['trigger'];
    if (body.jobId !== undefined) {
      trigger = { type: 'tap', jobId: body.jobId };
    } else {
      secret = randomBytes(24).toString('hex');
      trigger = { type: 'webhook', scheme: 'bearer', secret };
    }
    const job = await jobCall('patch_watch_webhook', () =>
      opts.jobs!.create({
        name: `Watch for ${body.chatId}`,
        trigger,
        ...(body.filter !== undefined ? { filter: body.filter } : {}),
        action: {
          type: 'message',
          chatId: body.chatId,
          prompt: body.message ?? WATCH_DEFAULT_MESSAGE,
          includePayload: true,
        },
        ownerChatId: body.chatId,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      }),
    );
    return {
      ok: true,
      id: job.id,
      // A new hook is posted to `<server url>/api/webhooks/<id>` with
      // `Authorization: Bearer <secret>`; `patch hooks list` prints the full URL.
      ...(secret !== undefined
        ? { hookPath: `/api/webhooks/${job.id}`, secret }
        : { tapping: body.jobId }),
      ...(expiresAt !== undefined ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
    };
  });
  app.get('/internal/webhook-watch', needsJobs, async (req) => {
    const { chatId } = parse(WebhookWatchListQuery, req.query);
    const jobs = await jobCall('patch_watch_webhook_list', () => opts.jobs!.list());
    return {
      ok: true,
      watches: jobs
        .filter((j) => j.ownerChatId === chatId)
        .map((j) => ({
          id: j.id,
          ...(j.trigger.type === 'tap'
            ? { tapping: j.trigger.jobId }
            : { hookPath: `/api/webhooks/${j.id}` }),
          ...(j.filter ? { filter: j.filter } : {}),
          ...(j.expiresAt !== undefined ? { expiresAt: new Date(j.expiresAt).toISOString() } : {}),
        })),
    };
  });
  app.post('/internal/webhook-watch/cancel', needsJobs, async (req) => {
    const { chatId, id } = parse(WebhookWatchCancelBody, req.body);
    const job = await jobCall(undefined, () => opts.jobs!.get(id));
    // Someone else's job is reported as missing, the same as a job that is not there.
    if (!job || job.ownerChatId !== chatId)
      throw refuse(404, 'watch_not_found', `no watch ${id} in this chat`);
    await jobCall('patch_watch_webhook_cancel', () => opts.jobs!.delete(id));
    return { ok: true };
  });
  // The run and webhook history are read from stores that keep it (the server's).
  for (const [what, key] of [
    ['runs', 'runs'],
    ['webhooks', 'webhooks'],
  ] as const) {
    app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
      `/internal/jobs/:id/${what}`,
      needsJobs,
      async (req) => {
        // Validate input before probing backend capability — a malformed limit is
        // a client error regardless of which store backs the route.
        const limitResult = parseRunsLimit(req.query?.limit);
        if (!limitResult.ok) throw refuse(400, 'invalid_input', limitResult.message);
        const store = opts.jobs as unknown as Record<string, unknown>;
        const read = store[key] as ((id: string, limit?: number) => Promise<unknown[]>) | undefined;
        if (typeof read !== 'function') {
          throw refuse(501, `${what} not supported by this jobs store`);
        }
        return {
          [what]: await jobCall(undefined, () =>
            read.call(store, req.params.id, limitResult.value),
          ),
        };
      },
    );
  }

  // Group 19: /internal/files/:chatId?path=<rel> — list directory entries
  // under the chat's pinned folder. Sandbox: any traversal escape returns
  // 400. Read-only; surfaces use this for the file-browser tree.
  app.get<{ Params: { chatId: string }; Querystring: { path?: string } }>(
    '/internal/files/:chatId',
    needsDaemon,
    async (req) => {
      const state = daemon.chatState.get(req.params.chatId);
      if (!state) {
        throw refuse(404, 'chat_not_found', `chat not found: ${req.params.chatId}`);
      }
      const root = resolve(state.folder);
      const rel = (req.query?.path ?? '').replace(/^\/+/, '');
      // Strict traversal check.
      const target = resolve(join(root, rel));
      if (target !== root && !target.startsWith(root + sep)) {
        throw refuse(400, 'path_escape', 'path escapes the chat folder');
      }
      let entries: { name: string; type: 'file' | 'dir'; size?: number }[];
      try {
        const dirents = readdirSync(target, { withFileTypes: true });
        // Dotfiles ARE listed — see the matching comment in index.ts's
        // handleFilesRequest, the primary path for this same file-browser tree.
        entries = dirents.map((d) => {
          if (d.isDirectory()) return { name: d.name, type: 'dir' as const };
          const full = join(target, d.name);
          const size = statSync(full).size;
          return { name: d.name, type: 'file' as const, size };
        });
      } catch (err) {
        throw refuse(404, 'not_found', err);
      }
      return { path: rel, entries };
    },
  );

  return app;
}
