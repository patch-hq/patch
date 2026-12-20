// Thin REST client. Bearer credential threaded from the credential store.
// NO FALLBACK: every non-2xx surfaces as a thrown ApiError so the caller (or
// React Query's error path) can show a red banner.

import type {
  ProblemReportInfo,
  ProblemReportLog,
  ProblemReportLogRequest,
} from '@patch/wire/problem-report';
import {
  type ReminderEvery,
  type SnoozeRecord,
  type AccountStrategy,
  type AttachmentRef,
  type AuthOkHost,
  type BackgroundTaskStat,
  type BulkRequest,
  type BulkResponse,
  type ChatQueryRequest,
  type ChatQueryResponse,
  type ChatSearchFilter,
  type ChatSearchResponse,
  type DocAction,
  type DocView,
  type PermissionMode,
  type ProviderKeyId,
  type SettingsChangedEvent,
  type SharedSettings,
  type BedrockRegionPrefix,
  type TodoItem,
  type DecisionView,
  type DecisionAction,
  type ManagerFinishedStatus,
  type ServerInfo,
  type ServerMovePreflight,
  type ServerMoveRecord,
  type GoalSetInput,
  type GoalSetView,
  migrationRetryMs,
  readMigrating,
  untilAnswered,
  type ChatJudgeRulingEvent,
  type ContextManifest,
  type MemoryDetail,
  type MemoryList,
  type PromptOverridesPatch,
  type ArchiveCancelled,
  type ScreenMode,
  type ScreenUseStatus,
  CHAT_SEARCH_MAX_LIMIT,
  isExpiredAnswer,
  sendRenewing,
  SESSION_EXPIRED,
  assertVersionReport,
  type RecentVoice,
  type SignInContext,
  type TimerRequest,
} from '@patch/wire';
import { useMigrationStore } from '@patch/client';
import type { WebhookLast } from '@patch/wire/jobs';

/** A server-drafted linked chat (spec/04 § Provider switches): a new-chat draft naming the chat it continues. */
export type LinkedChatDraft = import('@patch/wire').NewChatDraftBody & {
  continuedFrom: string;
  updatedAt: number;
};
import type { Hook, HookCreateBody, HookPatchBody, HookCheckResponse } from '@patch/wire/hooks';
import { browserDeviceId } from '../lib/deviceId.js';
import { serverUrl } from '../lib/serverOrigin.js';
import { loadCredential } from '../lib/credential.js';
import { hookImages } from '../lib/hookImages.js';
import type { OutgoingFile } from '../lib/outgoingAttachments.js';
import type { AudioSessionRole } from '@patch/wire/audio';
import type { SpeechEngineReport } from '@patch/wire/direct-call';
import { engineErrorOf, ndjsonLines } from '@patch/wire/direct-call-runtime';

/** The backends whose accounts are shared settings. */
export type SharedBackendId = 'claude-code' | 'codex';

/** An uploaded attachment: the wire ref plus the relative URL to render it inline. */
export type UploadedAttachment = AttachmentRef & { url: string };

/** One row of a host directory listing (spec/03 § Host files). */
export interface HostFileEntry {
  name: string;
  /** A symlink is listed as what it points at; a dangling one is `other`. */
  type: 'file' | 'dir' | 'other';
  size?: number;
}

/** One chat row as the server serves it, from the roster or by id. */
export interface ChatSummaryRow {
  /** A special thread's current provider session (spec/06 § Bounded context). */
  session?: { messages: number; startedAt: number } | null;
  chatId: string;
  name: string | null;
  preview: string | null;
  goalSet?: GoalSetView | null;
  reminder: string | null;
  pendingWake: { message: string; fireAt: number; notAfter?: number; every?: number } | null;
  /** The chat's task list (spec/02 § Task list); empty until the agent writes one. */
  todos: TodoItem[];
  /** The chat's open decision cards (spec/09 § `patch_decide`). Absent from an older server. */
  decisions?: DecisionView[];
  /** The host this chat lives on (spec/04 § Chat model). */
  hostId: string;
  folder: string;
  permissionMode: PermissionMode;
  status: 'active' | 'archived' | 'errored' | 'deleted';
  pinned: boolean;
  pinnedAt: number | null;
  /** A special thread turned off (spec/06 § Disabled). `false` for ordinary chats. */
  disabled: boolean;
  lastUpdated: number;
  /**
   * ms epoch of the user's own last activity on this chat (spec/14 § Sidebar
   * ordering) — what sidebar ordering sorts by instead of `lastUpdated`.
   * Optional because an older server does not send it; the store falls back
   * to `lastUpdated`.
   */
  lastUserActivity?: number;
  /** ms epoch the chat last really did something; the time a row shows. An older server omits it. */
  lastActivityAt?: number;
  /** The seq of the chat's newest agent message, which the read mark is measured against. */
  lastMessageSeq?: number;
  /** The account's read mark (spec/14 § Mark-as-read); -1 is nothing read. */
  readSeq?: number;
  /** ms epoch the chat was created; an older server omits it. */
  createdAt?: number;
  /** ms epoch the server saw the chat become archived or deleted (spec/04 § Chat query). */
  archivedAt?: number;
  deletedAt?: number;
  /** User and assistant messages in the server's record; absent when it holds none. */
  messageCount?: number;
  /** The job whose `spawn` action created this chat, or null (spec/08 § Action). */
  jobId: string | null;
  /**
   * How many of this chat's backgrounded commands and sub-agents are still
   * running (spec/02 § Background task completions). `null` is UNKNOWN — a host
   * whose host does not track them — and is never read as zero.
   *
   * Optional because an older SERVER does not send the field at all, and a
   * missing key must read the same as an unknown count rather than throwing the
   * whole cold-start roster away.
   */
  backgroundTasks?: number | null;
  /** The sub-agent share of `backgroundTasks`; absent or null is unknown. */
  runningAgents?: number | null;
  /** The status the server derived (spec/05 § Chat status). Absent from an older server. */
  chatStatus?: import('@patch/wire').ChatStatusInfo;
  /**
   * Running out of the active list (spec/04 § Hidden). Optional because an
   * older server does not send it; absent keeps whatever the store knows.
   */
  hidden?: boolean;
  /** What each snooze was and what happened in it (spec/04 § Snooze). */
  snoozeRecords?: SnoozeRecord[];
  /** ms epoch the current run began, or null. */
  runningSince?: number | null;
  /** ms epoch snoozed until, or null. */
  snoozedUntil?: number | null;
  /** A snoozed chat that needs the user; shown in the active list. */
  snoozeShown?: boolean;
}

/** The host a request needed is offline — a state to show calmly, not a failure to report. */
export function isHostOffline(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const body = err.body;
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as Record<string, unknown>)['error'] === 'host_offline'
  );
}

export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly status: number;
  readonly body: unknown;
  /** The `Retry-After` header, when the server sent one. */
  readonly retryAfter: string | null;
  constructor(status: number, message: string, body: unknown, retryAfter: string | null = null) {
    super(message);
    this.status = status;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

interface RequestInit2 extends Omit<RequestInit, 'body'> {
  body?: unknown;
}

const HOOK_CHECK_TIMEOUT_MS = 20_000;
/** Whole-request ceiling for one attachment upload (body transfer + host store). */
const ATTACHMENT_UPLOAD_TIMEOUT_MS = 60_000;

export interface HostJoinStart {
  code: string;
  expiresAt: number;
  via: 'public' | 'relay';
  command: string;
}

export type HostJoinStage =
  | 'waiting'
  | 'connected'
  | 'download'
  | 'start'
  | 'done'
  | 'failed'
  | 'expired';

export interface HostJoinStatus {
  stage: HostJoinStage;
  bytes?: number;
  total?: number;
  hostId?: string;
  name?: string;
  message?: string;
  expiresAt: number;
}

/** A lasting view (spec/14 § Views). */
export interface ViewMark {
  verdict: 'yes' | 'no' | null;
  note: string;
  unsent: boolean;
  at: number;
}
export interface ViewJson {
  id: string;
  chatId: string;
  title: string;
  template: 'review-list';
  rev: number;
  data: { heading?: string; items: { id: string; title: string; detail?: string }[] };
  marks: Record<string, ViewMark>;
  unsent: number;
  createdAt: number;
  updatedAt: number;
}
export interface ViewUnchanged {
  rev: number;
  unchanged: true;
  unsent: number;
}

async function request<T>(path: string, init: RequestInit2 = {}): Promise<T> {
  // The credential ran out (spec/10 § Renewal): renew it once, the renewal the
  // socket also uses, and ask again; a renewal the server refuses signs out
  // like any refusal.
  return sendRenewing<T>({
    loadCredential,
    send: () => requestOnce<T>(path, init),
    isExpired: (e) => e instanceof ApiError && isExpiredAnswer(e.status, e.message),
    renew: async () => (await import('../lib/renewCredential.js')).renewSession(),
    renewalFailed: (outcome) => {
      if (outcome.kind === 'refused') {
        window.dispatchEvent(
          new CustomEvent('patch:credential-rejected', { detail: SESSION_EXPIRED }),
        );
      }
    },
  });
}

/** A server migrating its records answers everything `503 migrating`; the request waits as told and goes again. */
async function requestOnce<T>(path: string, init: RequestInit2): Promise<T> {
  for (;;) {
    try {
      const out = await requestOnceRaw<T>(path, init);
      if (useMigrationStore.getState().status !== null) useMigrationStore.getState().set(null);
      return out;
    } catch (e) {
      const status = e instanceof ApiError && e.status === 503 ? readMigrating(e.body) : undefined;
      if (!(e instanceof ApiError) || !status) throw e;
      useMigrationStore.getState().set(status);
      await new Promise((r) => setTimeout(r, migrationRetryMs(e.retryAfter)));
    }
  }
}

async function requestOnceRaw<T>(path: string, init: RequestInit2): Promise<T> {
  const headers = new Headers(init.headers);
  const cred = loadCredential();
  if (cred) headers.set('authorization', `Bearer ${cred}`);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  const res = await fetch(serverUrl(path), {
    ...init,
    headers,
    body: init.body === undefined ? null : JSON.stringify(init.body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!res.ok) {
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `HTTP ${res.status}`;
    // A 401 signs nothing out here. The socket's verdict decides that
    // (`verdictOfClose`, spec/10 § Renewal): a REST 401 cannot tell a revoked
    // credential from an expired one on a server too old to name it, and that
    // server keeps the pairing.
    throw new ApiError(res.status, errMsg, parsed, res.headers.get('retry-after'));
  }
  return parsed as T;
}

/** Shared multipart POST for both attachment-upload endpoints (composer draft
 *  and new-chat draft) — `request` above is JSON-only, so this builds the
 *  FormData and does its own fetch. `file` is the ORIGINAL; `model` is the
 *  downscaled copy, sent only when a downscale actually happened. */
async function uploadMultipart(
  path: string,
  file: File,
  model?: File,
): Promise<{ ok: true; ref: UploadedAttachment }> {
  const cred = loadCredential();
  const headers = new Headers();
  if (cred) headers.set('authorization', `Bearer ${cred}`);
  const form = new FormData();
  form.append('file', file);
  if (model) form.append('model', model);
  // Bounded: an unanswered request must fail the upload visibly (Retry / ×),
  // not leave it on "Uploading" forever. The server's own host wait is 30s.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ATTACHMENT_UPLOAD_TIMEOUT_MS);
  let text: string;
  let res: Response;
  try {
    res = await fetch(serverUrl(path), {
      method: 'POST',
      headers,
      body: form,
      signal: ctrl.signal,
    });
    text = await res.text();
  } catch (e) {
    if (ctrl.signal.aborted) {
      throw new Error(
        `attachment upload timed out after ${ATTACHMENT_UPLOAD_TIMEOUT_MS / 1000}s (${file.name}, ${file.size} bytes)`,
      );
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!res.ok) {
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new ApiError(res.status, errMsg, parsed);
  }
  return parsed as { ok: true; ref: UploadedAttachment };
}

/**
 * The shared settings (spec/01 § Settings): held on the server, sent to every
 * host, and the same on every surface.
 */
export type AccountPreferences = SharedSettings;

/** What a chat's agent was handed: the capture in force, every capture, and the goal judge's rulings. */
export interface ChatContextAnswer {
  chatId: string;
  context: { seq: number; hash: string; manifest: ContextManifest } | null;
  captures: { seq: number; hash: string; capturedAt: number }[];
  judgeRulings: Omit<ChatJudgeRulingEvent, 'type'>[];
}

/** A write to the shared settings: `promptOverrides` is a merge by id, `null` deletes one. */
export type PreferencesPatch = Omit<Partial<AccountPreferences>, 'promptOverrides'> & {
  promptOverrides?: PromptOverridesPatch;
};

/** A Claude on Amazon Bedrock account as it is added (spec/10 § Signing in). */
export interface BedrockAccountInput {
  label: string;
  hostId: string;
  awsProfile: string;
  awsRegion: string;
  regionPrefix: BedrockRegionPrefix;
  monthlyCapUsd: number;
  auto?: boolean;
}

/** What a settings write answers with: the committed shared state. */
export type SharedState = Omit<SettingsChangedEvent, 'type'>;

export interface IssueReportingStatus {
  enabled: boolean;
  repo: string;
  tokenConfigured: boolean;
  pending: number;
  filed: number;
  /** Newest first. Older servers leave it out. */
  issues?: FiledIssue[];
  lastError: string | null;
}

export interface FiledIssue {
  number: number;
  url: string;
  title: string | null;
  count: number;
  at: number | null;
}

export interface WebBotAuthStatus {
  ready: boolean;
  issue: string | null;
  origin: string;
  agentUrl: string;
  directoryUrl: string;
  keyId: string;
}

/** One Pad as the server serves it (spec/14 § Pads). */
export interface PadScreen {
  id: string;
  name: string;
  path: string;
  /** The width a captured screen was photographed at. */
  width?: number;
  /** Pending changes on this screen. */
  pending: number;
  thumbUrl: string | null;
}
export interface PadView {
  id: string;
  name: string;
  /** The app the Pad designs for ('Patch', 'Dog Log'…), or null for a blank one. */
  app: string | null;
  chatId: string;
  device: 'desktop' | 'phone';
  createdAt: number;
  updatedAt: number;
  pending: number;
  /** A batch was sent and the agent has not replied yet. */
  working: boolean;
  screens: PadScreen[];
  screensError: string | null;
  /** Signed, iframe-able URL of the editor. */
  frameUrl: string;
  /** Read-only sharing; null while private. `url` is a path on this server. */
  share: { mode: 'link' | 'public'; url: string } | null;
  thumbUrl: string | null;
  thumbError: string | null;
}
export interface PadLibraryScreen {
  padId: string;
  screenId: string;
  name: string;
  thumbUrl: string | null;
  device: 'desktop' | 'phone';
}
export interface PadCreateBody {
  name: string;
  app?: string;
  device: 'desktop' | 'phone';
  chatId: string;
  /** Screens captured from the live app: each one self-contained HTML. */
  screens?: { name: string; html: string; width?: number }[];
  /** Screens of earlier Pads to start from. */
  from?: { padId: string; screenId: string }[];
}

export type ComputerUseHost = {
  hostId: string;
  name: string | null;
  active?: boolean;
  actionLabel?: string;
  since?: number;
  tabs?: number;
  lastStoppedAt?: number;
  closed?: number;
  /** Screen control (spec/02 § Screen control); absent from a host too old to have it. */
  screen?: ScreenUseStatus;
  /** Present when the host did not answer, or could not do or check something. */
  error?: string;
};

export interface ChatGPTSignInStarted {
  signInId: string;
  userCode: string;
  url: string;
  intervalSeconds: number;
  expiresAt: number;
}
export type ChatGPTSignInStatus =
  | { status: 'pending'; warning?: string }
  | { status: 'complete'; state: SharedState }
  | { status: 'failed'; error: string; code: string };

export const api = {
  /** spec/16 § Timers and alarms — pause, resume, add time, rename or cancel one; the answer is a sentence. */
  timerAction: (req: TimerRequest) =>
    request<{ ok: true; message: string }>('/api/timers', { method: 'POST', body: req }),
  /** spec/16 § Glance cards — dismiss one; it goes from every screen and app. */
  dismissCard: (id: string) =>
    request<{ ok: true }>(`/api/cards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** spec/16 § Who is speaking — a recorded sample's voiceprint, from the Manager's home host. */
  voiceprint: (pcm: string) =>
    request<{ voiceprint: number[]; seconds: number }>('/api/voice/voiceprint', {
      method: 'POST',
      body: { pcm },
    }),
  /** The voices the voice devices heard lately, for enrolment. */
  recentVoices: () => request<{ recent: RecentVoice[] }>('/api/voice/recent-voices'),
  issueReporting: () => request<IssueReportingStatus>('/api/issue-reporting'),
  // POST /api/captures — file the screen on show for agents to read.
  captureScreen: (body: {
    surface: 'web' | 'phone';
    route: string;
    viewport: { width: number; height: number };
    html: string;
  }) => request<{ id: string }>('/api/captures', { method: 'POST', body }),
  setIssueReporting: (enabled: boolean) =>
    request<IssueReportingStatus>('/api/issue-reporting', { method: 'PUT', body: { enabled } }),
  webBotAuthStatus: () => request<WebBotAuthStatus>('/api/web-bot-auth'),
  listPads: () => request<{ pads: PadView[] }>('/api/pads'),
  padLibrary: () =>
    request<{ apps: { app: string; screens: PadLibraryScreen[] }[] }>('/api/pads/library'),
  archiveChatArtifacts: (chatId: string, artifactIds: string[], archived = true) =>
    request<{ ok: true }>(`/api/chats/${encodeURIComponent(chatId)}/artifacts/archive`, {
      method: 'POST',
      body: { artifactIds, archived },
    }),
  getChatArtifacts: (chatId: string, archived = false) =>
    request<{
      artifacts: {
        artifactId: string;
        title: string;
        path: string;
        url: string;
        seq: number;
        updatedAt: number;
      }[];
    }>(`/api/chats/${encodeURIComponent(chatId)}/artifacts${archived ? '?archived=true' : ''}`),
  getChatArtifact: (chatId: string, artifactId: string) =>
    request<{ artifactId: string; title: string; path: string; url: string }>(
      `/api/chats/${encodeURIComponent(chatId)}/artifacts/${encodeURIComponent(artifactId)}`,
    ),
  getView: (id: string) => request<ViewJson>(`/api/views/${encodeURIComponent(id)}`),
  pollView: (id: string, since: number) =>
    request<ViewJson | ViewUnchanged>(`/api/views/${encodeURIComponent(id)}?since=${since}`),
  markView: (id: string, body: { itemId: string; verdict?: 'yes' | 'no' | null; note?: string }) =>
    request<ViewJson>(`/api/views/${encodeURIComponent(id)}/marks`, { method: 'POST', body }),
  sendView: (id: string) =>
    request<{ sent: number; view: ViewJson }>(`/api/views/${encodeURIComponent(id)}/send`, {
      method: 'POST',
    }),
  deleteView: (id: string) =>
    request<{ ok: true }>(`/api/views/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getPad: (id: string) => request<PadView>(`/api/pads/${encodeURIComponent(id)}`),
  createPad: (body: PadCreateBody) => request<PadView>('/api/pads', { method: 'POST', body }),
  addPadScreens: (id: string, screens: { name: string; html: string; width?: number }[]) =>
    request<PadView>(`/api/pads/${encodeURIComponent(id)}/screens`, {
      method: 'POST',
      body: { screens },
    }),
  patchPad: (
    id: string,
    body: {
      name?: string;
      device?: 'desktop' | 'phone';
      share?: 'private' | 'link' | 'public';
      rotate?: boolean;
    },
  ) => request<PadView>(`/api/pads/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  deletePad: (id: string) =>
    request<null>(`/api/pads/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Build/health of the server this surface is actually talking to. Surfaced in
  // Settings so a stale deploy (old gitSha) or unexpected origin is obvious at a
  // glance — a build can never silently masquerade as current (spec/14 § Build).
  healthz: () => request<{ ok: boolean; version: string; gitSha: string }>('/api/healthz'),
  // Provenance of every layer (server, host, deployed SPA, published desktop
  // shell + APK, and each linked device) plus any drift between them. Backs the
  // "Version & updates" panel — spec/11 § Version reporting.
  // Validated at the boundary: a partial report must reach the panel's error state,
  // not render as "all layers agree".
  server: () => request<ServerInfo>('/api/server'),
  serverMovePreflight: () => request<ServerMovePreflight>('/api/server-move/preflight'),
  serverMoveStart: (targetHostId: string, confirmLargeCopy: boolean) =>
    request<{ move: ServerMoveRecord }>('/api/server-move', {
      method: 'POST',
      body: { targetHostId, ...(confirmLargeCopy ? { confirmLargeCopy } : {}) },
    }),
  serverMoveCancel: () =>
    request<{ move: ServerMoveRecord }>('/api/server-move/cancel', { method: 'POST' }),
  serverMoveConfirm: () => request<{ ok: true }>('/api/server-move/confirm', { method: 'POST' }),
  version: async () => assertVersionReport(await request<unknown>('/api/version')),
  setReleaseChannel: (channel: 'stable' | 'dev') =>
    request<{ channel: 'stable' | 'dev' }>('/api/release-channel', {
      method: 'PUT',
      body: { channel },
    }),
  updateAll: () => request<{ ok: true }>('/api/update-all', { method: 'POST' }),
  me: () =>
    request<{
      account: { accountId: string; userPublicKey: string; createdAt: number };
      // The server resolves this from the registry by the bearer's surfaceId.
      // It can legitimately be absent (Fastify omits an `undefined` value) — e.g.
      // a freshly minted credential whose surface the running server hasn't
      // reloaded yet — so it is optional and every read must chain through it.
      surface?: {
        surfaceId: string;
        surfaceKind: string;
        label: string;
        issuedAt: number;
      };
    }>('/api/auth/me'),
  createChat: (body: {
    /**
     * The host to run on. Required — the same folder string on two hosts is
     * two different directories, so a spawn without a host has nowhere correct
     * to go (spec/04 § Spawn).
     */
    hostId: string;
    folder: string;
    prompt?: string;
    name?: string;
    localId?: string;
    /**
     * From the NAMED host's catalogue. Omitted, the chat takes that host's
     * last-used model (spec/04 § Spawn) — resolved on the host, not here.
     */
    model?: string;
    /** The shared account the chat's turns start on (spec/10 — preferred account). */
    preferredAccountId?: string;
    /** The chat this one continues — set when the draft was a linked chat's (spec/04 § Provider switches). */
    continuedFrom?: string;
  }) =>
    request<{ chatId: string; folder: string; status: 'pending' }>('/api/chats', {
      method: 'POST',
      body,
    }),
  // Recoverable soft-delete (spec/04 § Lifecycle): the chat moves to the
  // sidebar's Deleted section and can be restored. NOT a hard removal.
  deleteChat: (chatId: string) =>
    request<{ ok: true }>(`/api/chats/${chatId}`, { method: 'DELETE' }),
  restoreChat: (chatId: string) =>
    request<{ ok: true }>(`/api/chats/${chatId}/restore`, { method: 'POST' }),
  listChats: () => request<{ chats: ChatSummaryRow[] }>('/api/chats'),
  // Global chat search (spec/03 § Chat search): names and full transcript text
  // across every chat. The caller trims and enforces CHAT_SEARCH_MIN_QUERY first —
  // the server answers a shorter query with 400. One page of ranked hits; no paging.
  searchChats: (q: string, opts: { exclude: readonly ChatSearchFilter[]; signal: AbortSignal }) => {
    const params = new URLSearchParams({ q, limit: String(CHAT_SEARCH_MAX_LIMIT) });
    if (opts.exclude.length > 0) params.set('exclude', opts.exclude.join(','));
    return request<ChatSearchResponse>(`/api/chats/search?${params.toString()}`, {
      signal: opts.signal,
    });
  },
  // One chat by id, whatever lifecycle section it sits in. `listChats()` is
  // deliberately the ACTIVE inbox only, so a chat reached by URL — archived,
  // snoozed or deleted, or spawned elsewhere since this surface's roster loaded
  // — is absent from that snapshot while very much existing. Asking for the
  // single row is what tells "not in the active snapshot" apart from "no such
  // chat": the latter is a 404, not an empty result.
  getChat: (chatId: string) => request<ChatSummaryRow>(`/api/chats/${chatId}`),
  // The folder roster (spec/04 § Folders → Folder roster) — one row per folder
  // that has a non-deleted chat, ARCHIVED INCLUDED. Backs the sidebar's Recent
  // projects and the new-chat picker's recents, both of which must still offer
  // a folder whose chats are all archived. Deliberately not derived from
  // `listChats()`, which excludes archived; and O(folders), so it stays small
  // however many archived chats pile up.
  listChatFolders: () =>
    request<{ folders: Array<{ folder: string; hostId: string; lastUpdated: number }> }>(
      '/api/chats/folders',
    ),
  // Section counts (spec/04 § Section counts) — the size of each collapsed
  // lifecycle section, carrying no rows. Deliberately not derived from the
  // list calls above: those are exactly the unbounded fetches a collapsed
  // section exists to avoid, and the point is knowing the size WITHOUT paying
  // for them.
  chatSectionCounts: () =>
    request<{
      hidden: number;
      archived: number;
      snoozed: number;
      deleted: number;
      automations: number;
    }>('/api/chats/counts'),
  listJobs: () => request<{ jobs: unknown[] }>('/api/jobs'),
  getJob: (id: string) => request<unknown>(`/api/jobs/${id}`),
  // The enabled scheduled jobs that re-prompt a chat, with their next fire.
  chatJobTicks: (chatId: string) =>
    request<{ jobs: import('@patch/wire/jobs').ChatJobTick[] }>(
      `/api/chats/${encodeURIComponent(chatId)}/jobs`,
    ),
  createJob: (body: unknown) => request<unknown>('/api/jobs', { method: 'POST', body }),
  patchJob: (id: string, body: unknown) =>
    request<unknown>(`/api/jobs/${id}`, { method: 'PATCH', body }),
  /** The addresses webhook jobs listen on, each with how many jobs use it. */
  listAddresses: () =>
    request<{ addresses: import('@patch/wire/jobs').WebhookAddressView[] }>('/api/addresses'),
  patchAddress: (id: string, body: unknown) =>
    request<import('@patch/wire/jobs').WebhookAddressView>(
      `/api/addresses/${encodeURIComponent(id)}`,
      { method: 'PATCH', body },
    ),
  deleteJob: (id: string) => request<unknown>(`/api/jobs/${id}`, { method: 'DELETE' }),
  // Webhooks as their own list (spec/08 § Addresses … § Chat access).
  createAddress: (body: import('@patch/wire/jobs').WebhookAddressCreate) =>
    request<{ address: import('@patch/wire/jobs').WebhookAddressView; secret?: string }>(
      '/api/addresses',
      { method: 'POST', body },
    ),
  deleteAddress: (id: string) =>
    request<unknown>(`/api/addresses/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  rotateSecret: (id: string, keepOldFor: import('@patch/wire/jobs').KeepOldFor) =>
    request<{ address: import('@patch/wire/jobs').WebhookAddressView; secret: string }>(
      `/api/addresses/${encodeURIComponent(id)}/rotate-secret`,
      { method: 'POST', body: { keepOldFor } },
    ),
  endPreviousSecret: (id: string) =>
    request<unknown>(`/api/addresses/${encodeURIComponent(id)}/end-previous-secret`, {
      method: 'POST',
    }),
  listWebhookGroups: () =>
    request<{ groups: import('@patch/wire/jobs').WebhookGroupView[] }>('/api/webhook-groups'),
  createWebhookGroup: (name: string, addresses: string[] = []) =>
    request<unknown>('/api/webhook-groups', { method: 'POST', body: { name, addresses } }),
  renameWebhookGroup: (id: string, name: string) =>
    request<unknown>(`/api/webhook-groups/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { name },
    }),
  deleteWebhookGroup: (id: string) =>
    request<unknown>(`/api/webhook-groups/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addToWebhookGroup: (id: string, addresses: string[]) =>
    request<unknown>(`/api/webhook-groups/${encodeURIComponent(id)}/addresses`, {
      method: 'POST',
      body: { addresses },
    }),
  removeFromWebhookGroup: (id: string, addresses: string[]) =>
    request<unknown>(`/api/webhook-groups/${encodeURIComponent(id)}/addresses/remove`, {
      method: 'POST',
      body: { addresses },
    }),
  /** The log of one webhook (`address`) or of every webhook in a group (`group`), newest first. */
  webhookRequests: (
    of: { address: string } | { group: string },
    q: { filter?: string; since?: number; limit?: number; cursor?: string } = {},
  ) => {
    const base =
      'address' in of
        ? `/api/addresses/${encodeURIComponent(of.address)}/requests`
        : `/api/webhook-groups/${encodeURIComponent(of.group)}/requests`;
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined) params.set(k, String(v));
    const qs = params.toString();
    return request<import('@patch/wire/jobs').WebhookRequestPage>(qs ? `${base}?${qs}` : base);
  },
  webhookRequest: (id: string) =>
    request<import('@patch/wire/jobs').WebhookRequest>(
      `/api/webhook-requests/${encodeURIComponent(id)}`,
    ),
  getWebhookAccess: () => request<import('@patch/wire/jobs').WebhookAccess>('/api/webhook-access'),
  putWebhookAccess: (body: import('@patch/wire/jobs').WebhookAccess) =>
    request<import('@patch/wire/jobs').WebhookAccess>('/api/webhook-access', {
      method: 'PUT',
      body,
    }),
  /** Every chat's webhook subscriptions and watches. */
  listWebhookSubscriptions: () =>
    request<{ subscriptions: import('@patch/wire/jobs').WebhookSubscriptionRow[] }>(
      '/api/webhook-subscriptions',
    ),
  unsubscribeWebhook: (id: string) =>
    request<{ state: 'gone' }>(`/api/webhook-subscriptions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  webhookSubscription: (jobId: string) =>
    request<{ state: 'pending' | 'allowed' | 'gone'; chatId?: string }>(
      `/api/webhook-subscriptions/${encodeURIComponent(jobId)}`,
    ),
  answerWebhookSubscription: (jobId: string, answer: 'allow' | 'deny') =>
    request<{ state: 'allowed' | 'gone' }>(
      `/api/webhook-subscriptions/${encodeURIComponent(jobId)}/${answer}`,
      { method: 'POST' },
    ),
  /** Settings → Computer use: is an agent driving each host's browser. */
  computerUse: () => request<{ hosts: ComputerUseHost[] }>('/api/browser-use'),
  stopComputerUse: (hostId: string) =>
    request<ComputerUseHost>(`/api/browser-use/${encodeURIComponent(hostId)}/stop`, {
      method: 'POST',
    }),
  setScreenMode: (hostId: string, mode: ScreenMode) =>
    request<ComputerUseHost>(`/api/browser-use/${encodeURIComponent(hostId)}/screen-mode`, {
      method: 'PUT',
      body: { mode },
    }),
  openScreenPermission: (hostId: string) =>
    request<ComputerUseHost>(`/api/browser-use/${encodeURIComponent(hostId)}/open-permission`, {
      method: 'POST',
    }),
  /** Settings → Providers: the `limit` chats that used the most tokens this calendar month. */
  listHooks: () => request<{ hooks: Hook[] }>('/api/hooks'),
  getHook: (id: string) => request<Hook>(`/api/hooks/${id}`),
  createHook: (body: HookCreateBody) => request<Hook>('/api/hooks', { method: 'POST', body }),
  patchHook: (id: string, body: HookPatchBody) =>
    request<Hook>(`/api/hooks/${id}`, { method: 'PATCH', body }),
  deleteHook: (id: string) => request<void>(`/api/hooks/${id}`, { method: 'DELETE' }),
  enableHook: (id: string) => request<Hook>(`/api/hooks/${id}/enable`, { method: 'POST' }),
  disableHook: (id: string) => request<Hook>(`/api/hooks/${id}/disable`, { method: 'POST' }),
  /** spec/20-hooks.md § Checking a message — called by the composer before send. */
  checkHooks: async (
    chatId: string,
    message: string,
    files: OutgoingFile[] = [],
  ): Promise<HookCheckResponse> => {
    // A hook check never stops a send (spec/20-hooks.md § On the user's
    // message): when the check itself can't be completed, the message goes out
    // and the reason rides on it as a failed-hook note.
    const unchecked = (error: string): HookCheckResponse => ({
      decision: 'advise',
      results: [
        { hookId: 'hook-check', hookName: 'Hook check', status: 'failed', error, durationMs: 0 },
      ],
    });
    // Nothing enabled to check against: skip the image re-encode and the
    // check round trip entirely (spec/20-hooks.md: no hooks pays no latency).
    try {
      const { hooks } = await request<{ hooks: Hook[] }>('/api/hooks');
      if (!hooks.some((h) => h.enabled && h.when === 'user_message')) {
        return { decision: 'pass', results: [] };
      }
    } catch (err) {
      return unchecked((err as Error).message);
    }
    let prepared;
    try {
      prepared = await hookImages(files);
    } catch (err) {
      return unchecked((err as Error).message);
    }
    const { images, skipped } = prepared;
    // Bounded client-side: a stalled connection must not leave the composer on
    // Checking… forever. The server's own per-hook timeouts sit well inside this.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), HOOK_CHECK_TIMEOUT_MS);
    try {
      const res = await request<HookCheckResponse>('/api/hooks/check', {
        method: 'POST',
        body: { chatId, message, ...(images.length > 0 ? { images } : {}) },
        signal: ctrl.signal,
      });
      if (skipped.length === 0) return res;
      const note = unchecked(skipped.join('; ')).results;
      return {
        decision: res.decision === 'block' ? 'block' : 'advise',
        results: [...res.results, ...note],
      };
    } catch (err) {
      if (ctrl.signal.aborted) return unchecked('timed out waiting for hooks');
      if (err instanceof ApiError && [502, 503, 504].includes(err.status)) {
        return unchecked(`Patch server unreachable (HTTP ${err.status}) — it may be restarting`);
      }
      return unchecked((err as Error).message);
    } finally {
      clearTimeout(timer);
    }
  },
  jobWebhooks: (id: string) =>
    request<{ webhooks: unknown[]; last?: WebhookLast }>(`/api/jobs/${id}/webhooks?limit=1`),
  jobRuns: (id: string, limit = 5) =>
    request<{
      runs: Array<{
        ts: number;
        jobId: string;
        status:
          | 'ok'
          | 'filter-rejected'
          | 'filter-error'
          | 'dispatch-error'
          | 'buffered'
          | 'queued'
          | 'slot-timeout'
          | 'chat-error'
          // The two ways a job's gate stops a fire (spec/08 § Gate). Separate
          // statuses because only one of them is news: held is the gate working,
          // error is the gate broken.
          | 'gate-held'
          | 'gate-error';
        trigger: 'cron' | 'recurrence' | 'follows' | 'webhook' | 'manual';
        error?: string;
        action?: {
          type: 'spawn' | 'message' | 'continue' | 'script';
          chatId?: string;
          folder?: string;
          // `script` fires only: a command has no chat to open and read, so its
          // exit code and output tail ARE the record of what it did (@patch/wire
          // `ScriptAction`). Absent on every other action type — which is not
          // the same as `exitCode: null`, the code a KILLED command reports.
          exitCode?: number | null;
          output?: string;
        };
      }>;
    }>(`/api/jobs/${id}/runs?limit=${limit}`),
  // The concurrency gate's queue for one job (spec/08 § Concurrency): what it
  // is running now and what is waiting behind its limit.
  jobQueue: (id: string) =>
    request<{
      /** null when the job has no limit, in which case nothing can queue. */
      concurrency: number | null;
      inFlight: Array<{
        chatId: string;
        localId: string;
        startedAt: number;
        trigger: 'cron' | 'recurrence' | 'follows' | 'webhook' | 'manual';
        actionType: 'spawn' | 'message' | 'continue';
        hostId: string | null;
        folder?: string;
      }>;
      queued: Array<{
        fireId: string;
        queuedAt: number;
        chatId: string;
        trigger: 'cron' | 'recurrence' | 'follows' | 'webhook' | 'manual';
        actionType: 'spawn' | 'message' | 'continue';
        hostId: string | null;
        folder?: string;
      }>;
    }>(`/api/jobs/${id}/queue`),
  enableJob: (id: string) => request<unknown>(`/api/jobs/${id}/enable`, { method: 'POST' }),
  disableJob: (id: string) => request<unknown>(`/api/jobs/${id}/disable`, { method: 'POST' }),
  // POST /api/jobs/:id/run (spec/08 ## Manual run) — fires the job's action
  // once, immediately, outside its normal trigger.
  // `draft` fires that unsaved patch body instead of the saved job.
  runJob: (id: string, draft?: unknown) =>
    request<{ status: 'sent' | 'buffered' | 'queued'; fireId: string }>(`/api/jobs/${id}/run`, {
      method: 'POST',
      ...(draft !== undefined ? { body: { draft } } : {}),
    }),
  // POST /api/jobs/recurrence/translate (spec/08 § Recurrence) — the job
  // editor's natural-language schedule input. Round-trips to the named
  // host's one-shot Claude call; the server has already re-validated the
  // rrule and re-described it before this ever resolves, so `description`
  // is safe to show as the confirmation preview verbatim.
  translateRecurrenceRule: (hostId: string, phrase: string) =>
    request<{ rrule: string; description: string }>('/api/jobs/recurrence/translate', {
      method: 'POST',
      body: { hostId, phrase },
    }),
  // spec/04 § Provider switches — draft a new chat linked to this one: on
  // another model (a provider switch), or as it is (its session is gone). The
  // server answers with the new-chat draft, first message drafted, for the
  // user to read, edit and send.
  continueChat: (chatId: string, body: { model?: string } = {}) =>
    request<{ draft: LinkedChatDraft }>(`/api/chats/${chatId}/continue`, {
      method: 'POST',
      body,
    }),
  // spec/04 § Moving to another host — the same linked-chat draft, on another
  // host or folder. Nothing is copied; every refusal is an ApiError naming why.
  moveChat: (chatId: string, hostId: string, folder: string) =>
    request<{ draft: LinkedChatDraft }>(`/api/chats/${chatId}/move`, {
      method: 'POST',
      body: { hostId, folder },
    }),
  // spec/04 § Chat query — one page of the chats a query selects; `limit: 0` is the count.
  queryChats: (req: ChatQueryRequest, signal?: AbortSignal) =>
    request<ChatQueryResponse<ChatSummaryRow>>('/api/chats/query', {
      method: 'POST',
      body: req,
      ...(signal !== undefined ? { signal } : {}),
    }),
  // spec/04 § Bulk actions — a refused `expectedTotal` is an ApiError 409 whose body carries the current `total`.
  bulkChats: (req: BulkRequest) =>
    request<BulkResponse>('/api/chats/bulk', { method: 'POST', body: req }),
  // spec/05 § Chat status — the server reads to its own newest agent message; the caller sends no seq.
  readChats: (ids: string[]) =>
    request<BulkResponse>('/api/chats/read', { method: 'POST', body: { target: { ids } } }),
  unreadChats: (ids: string[]) =>
    request<BulkResponse>('/api/chats/unread', { method: 'POST', body: { target: { ids } } }),
  archiveChat: (chatId: string, archived: boolean) =>
    request<{ ok: true; cancelled?: ArchiveCancelled }>(`/api/chats/${chatId}/archive`, {
      method: 'POST',
      body: { archived },
    }),
  // spec/06 § Disabled — the special-thread "off" switch archive is refused for.
  disableChat: (chatId: string, disabled: boolean) =>
    request<unknown>(`/api/chats/${chatId}/disable`, {
      method: 'POST',
      body: { disabled },
    }),
  // spec/06 § Session rotation — manual trigger for a reserved special
  // thread: retire its Claude session and start fresh, seeded with a handoff
  // digest. Refused server-side for anything that isn't Manager.
  // `{carry: false}` is Clear (spec/06 § Bounded context): a fresh session with nothing carried.
  // Finished chats → the Manager: what is waiting and the last delivery (spec/06 § Finished chats).
  getManagerFinished: () => request<ManagerFinishedStatus>('/api/manager/finished'),
  rotateChat: (chatId: string, opts?: { carry: false }) =>
    request<{ ok: true }>(`/api/chats/${chatId}/rotate`, {
      method: 'POST',
      ...(opts ? { body: opts } : {}),
    }),
  // spec/04 § Snooze — `snoozedUntil` is an ABSOLUTE ms epoch (the preset is
  // resolved here so a slow request can't drift the wake time); null unsnoozes.
  // `setId` names the user action — a project snooze sends one id for every
  // chat — so the host can clear the Back state of the whole set at once.
  snoozeChat: (chatId: string, snoozedUntil: number | null, setId?: string, waitForSet = false) =>
    request<unknown>(`/api/chats/${chatId}/snooze`, {
      method: 'POST',
      body:
        setId === undefined
          ? { snoozedUntil }
          : { snoozedUntil, setId, ...(waitForSet ? { waitForSet: true } : {}) },
    }),
  // spec/04 § Snooze → Back — the chat was opened; the host clears its whole set.
  clearSnoozeBack: (chatId: string) =>
    request<unknown>(`/api/chats/${chatId}/snooze/back-clear`, { method: 'POST' }),
  // spec/04 § Current status — the user did what the chat's patch_ask_human asked.
  askDone: (chatId: string) =>
    request<unknown>(`/api/chats/${chatId}/ask-done`, { method: 'POST' }),
  askReject: (chatId: string) =>
    request<unknown>(`/api/chats/${chatId}/ask-reject`, { method: 'POST' }),
  // spec/04 § Hidden — `hidden: false` is Show: the chat moves into the active
  // list without anything being sent to it.
  hideChat: (chatId: string, hidden: boolean) =>
    request<unknown>(`/api/chats/${chatId}/hide`, { method: 'POST', body: { hidden } }),
  pinChat: (chatId: string, pinned: boolean) =>
    request<unknown>(`/api/chats/${chatId}/pin`, {
      method: 'POST',
      body: { pinned },
    }),
  // spec/04 § Name — rename: a null clears the name back to the derived label.
  renameChat: (chatId: string, name: string | null) =>
    request<unknown>(`/api/chats/${chatId}/rename`, {
      method: 'POST',
      body: { name },
    }),
  // spec/04 § Goals: set (or clear, with null) the chat's goals.
  setGoal: (chatId: string, goals: GoalSetInput | null) =>
    request<unknown>(`/api/chats/${chatId}/goal`, {
      method: 'POST',
      body: { goals },
    }),
  // spec/04 § Snooze — the goal "Snooze until complete" offers a chat with none. Sets nothing.
  draftGoal: (chatId: string) =>
    request<{ goal: string }>(`/api/chats/${chatId}/goal-draft`, { method: 'POST', body: {} }),
  // spec/02 § Task list — replace the chat's task list with `todos` (the WHOLE
  // list, not a delta). The host adopts it and tells the agent on its next turn.
  setTodos: (chatId: string, todos: TodoItem[]) =>
    request<unknown>(`/api/chats/${chatId}/todos`, {
      method: 'POST',
      body: { todos },
    }),
  // spec/09 § `patch_decide` — settle an open decision card: answer it or dismiss it.
  settleDecision: (chatId: string, decisionId: string, action: DecisionAction) =>
    request<unknown>(`/api/chats/${chatId}/decisions/${encodeURIComponent(decisionId)}`, {
      method: 'POST',
      body: action,
    }),
  // patch/todo.md — Reminders: set (or clear, with null) the chat's reminder.
  setReminder: (chatId: string, reminder: string | null, every: ReminderEvery | null = null) =>
    request<unknown>(`/api/chats/${chatId}/reminder`, {
      method: 'POST',
      body: { reminder, every },
    }),
  // spec/14 § Side threads panel — pulls a side thread's own track (a side
  // branch's content is not broadcast live, spec/04 § Parallel branches).
  getChatHistory: (chatId: string, opts: { branchId: string }) =>
    request<{ events: Array<Record<string, unknown>>; nextFromSeq?: number }>(
      `/api/chats/${chatId}/history?branchId=${encodeURIComponent(opts.branchId)}`,
    ),
  // spec/14 § Main chat panel — Delegate tool row: the parent tool row's
  // "Open transcript" action. A subagent is never in the chat registry
  // (spec/02 § Native subagent dispatch), so this reads its history through
  // the PARENT instead of the ordinary /api/chats/:id/history route.
  // `since` returns only events with seq >= since, so a poll fetches the new
  // tail rather than the whole transcript.
  getDelegateHistory: (parentId: string, delegateId: string, since?: number) =>
    request<{ events: Array<Record<string, unknown>>; nextFromSeq?: number }>(
      `/api/chats/${parentId}/delegates/${delegateId}/history${
        since === undefined ? '' : `?since=${since}`
      }`,
    ),
  // 02-host.md § Self-wake — `/loop <interval> <message>`: arm (or, with
  // `null`, cancel) a recurring self-wake from the composer, reaching the same
  // scheduler `patch_loop` reaches. `every` is a duration string ("10m", "1h30m",
  // seconds), the same grammar `patch_wake_me`'s `in` accepts.
  setLoop: (
    chatId: string,
    loop:
      | {
          message: string;
          every: string | number;
          /** Delay before the first fire (default: one `every`). */
          in?: string | number;
          /** ISO time of the first fire. At most one of `in`/`at`. */
          at?: string;
          notAfter?: string;
        }
      | { message: string; at: string }
      | null,
  ) =>
    request<unknown>(`/api/chats/${chatId}/loop`, {
      method: 'POST',
      body: { loop },
    }),
  // POST /api/voice/token (spec/07, server voice/token.ts) — mints a one-shot
  // HMAC voice-session token bound to (this surface, chatId). The body is
  // `.strict {chatId, role, surfaceKind}`; the web surface is always `web`.
  // Returns the raw `token` (presented in the host audio WSS session_start
  // frame), the `sessionId`, the relative `audioUrl` (`/audio/<sessionId>`),
  // and the token expiry.
  voiceToken: (chatId: string, role: AudioSessionRole) =>
    request<{ token: string; sessionId: string; audioUrl: string; expiresAt: number }>(
      '/api/voice/token',
      {
        method: 'POST',
        body: { chatId, role, surfaceKind: 'web' },
      },
    ),
  // POST /api/voice/note — upload a recorded voice-note clip (multipart:
  // `chatId` + `audio` wav, plus `prefix` — text already typed into the composer
  // the note was started from) the same way mobile does. The server hands the
  // clip to the host (the Whisper owner), injects `prefix` + transcript as the
  // chat's next user turn (`source: { kind: 'voice-app', surfaceKind: 'web' }`),
  // and returns `{ ok, transcript, text }` — `text` being the turn as injected.
  // The caller echoes `text` into the timeline — the RELIABLE path (no dependency
  // on the host streaming a live `audio.transcript_final` over the flaky audio
  // WSS). Any non-2xx throws.
  voiceNote: async (
    chatId: string,
    clip: Blob,
    prefix: string,
  ): Promise<{ ok: true; transcript: string; text: string }> =>
    untilAnswered(async () => {
      const cred = loadCredential();
      const headers = new Headers();
      if (cred) headers.set('authorization', `Bearer ${cred}`);
      const form = new FormData();
      form.append('chatId', chatId);
      form.append('surfaceKind', 'web');
      form.append('prefix', prefix);
      form.append('audio', clip, 'voice-note.wav');
      const res = await fetch(serverUrl('/api/voice/note'), {
        method: 'POST',
        headers,
        body: form,
      });
      const text = await res.text();
      let parsed: unknown = null;
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      if (!res.ok) {
        const errMsg =
          parsed && typeof parsed === 'object' && 'error' in parsed
            ? String((parsed as { error: unknown }).error)
            : `HTTP ${res.status}`;
        throw new ApiError(res.status, errMsg, parsed);
      }
      return parsed as { ok: true; transcript: string; text: string };
    }),
  // POST /api/voice/transcribe — transcribe a recorded clip WITHOUT injecting it
  // as a chat turn. Used by the composer mic (live-transcribe-into-the-input):
  // the recognised text lands in the composer for the user to edit before they
  // send it themselves, so the turn must NOT be submitted server-side. Any
  // non-2xx throws.
  voiceTranscribe: (clip: Blob): Promise<{ ok: true; transcript: string }> =>
    untilAnswered(async () => {
      const cred = loadCredential();
      const headers = new Headers();
      if (cred) headers.set('authorization', `Bearer ${cred}`);
      const form = new FormData();
      form.append('surfaceKind', 'web');
      form.append('audio', clip, 'voice.wav');
      const res = await fetch(serverUrl('/api/voice/transcribe'), {
        method: 'POST',
        headers,
        body: form,
      });
      const text = await res.text();
      let parsed: unknown = null;
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      if (!res.ok) {
        const errMsg =
          parsed && typeof parsed === 'object' && 'error' in parsed
            ? String((parsed as { error: unknown }).error)
            : `HTTP ${res.status}`;
        throw new ApiError(res.status, errMsg, parsed);
      }
      return parsed as { ok: true; transcript: string };
    }),
  // POST /api/voice/direct/* — a direct call's cloud speech and its turns
  // (spec/07 § Direct calls). Rejects with the server’s refusal as an EngineError, which
  // the call bar shows after the engine's name.
  voiceDirect: async <T>(path: string, body: object): Promise<T> => {
    try {
      return await request<T>(path, { method: 'POST', body });
    } catch (e) {
      throw (e instanceof ApiError && engineErrorOf(e.body)) || e;
    }
  },
  // POST /api/voice/direct/speak with `stream` — the reply's audio as newline-delimited
  // JSON lines, yielded as they arrive. Hanging up (`signal`) stops the engine.
  voiceDirectStream: async function* (
    path: string,
    body: object,
    signal: AbortSignal,
  ): AsyncGenerator<unknown> {
    const headers = new Headers({ 'content-type': 'application/json' });
    const cred = loadCredential();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const res = await fetch(serverUrl(path), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const text = await res.text();
      let message = `HTTP ${res.status}`;
      try {
        const b = JSON.parse(text) as { message?: unknown; error?: unknown };
        if (typeof b.message === 'string') message = b.message;
        else if (typeof b.error === 'string') message = b.error;
      } catch {
        // not JSON: the status stands
      }
      throw new Error(message);
    }
    if (!res.body) throw new Error('this browser cannot read a streamed answer');
    yield* ndjsonLines(res.body);
  },
  // POST /api/voice/turn-check — dictation mode asks whether the speaker has
  // finished (spec/07 § Dictation mode). The host's own sentence on failure.
  voiceTurnCheck: async (clip: Blob): Promise<{ ok: true; probability: number }> => {
    const cred = loadCredential();
    const headers = new Headers();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const form = new FormData();
    form.append('audio', clip, 'turn.wav');
    const res = await fetch(serverUrl('/api/voice/turn-check'), {
      method: 'POST',
      headers,
      body: form,
    });
    const text = await res.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!res.ok) {
      const body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      const errMsg =
        typeof body['message'] === 'string'
          ? body['message']
          : typeof body['error'] === 'string'
            ? body['error']
            : `HTTP ${res.status}`;
      throw new ApiError(res.status, errMsg, parsed);
    }
    return parsed as { ok: true; probability: number };
  },
  pushRegister: (token: string, platform: string) =>
    request<unknown>('/api/auth/push/register', {
      method: 'POST',
      body: { token, platform },
    }),
  /** Report a problem (spec/21): what a report can include. */
  problemReport: () => request<ProblemReportInfo>('/api/problem-report'),
  /** One log for a report, windowed and scrubbed exactly as it will be sent. */
  problemReportLog: (body: ProblemReportLogRequest) =>
    request<ProblemReportLog>('/api/problem-report/log', { method: 'POST', body }),
  /** Answer a `device.log_request` with the developer log, or with why it could not be read. */
  deviceLogUpload: (requestId: string, body: { content: string } | { error: string }) =>
    request<{ ok: true }>(`/api/devices/log-upload/${encodeURIComponent(requestId)}`, {
      method: 'POST',
      body,
    }),
  // Revoke the current surface (self, no id) or a specific surface/daemon id.
  revoke: (id?: string) =>
    request<{ ok: true }>('/api/auth/revoke', {
      method: 'POST',
      ...(id ? { body: { id } } : {}),
    }),
  settings: () =>
    request<{
      account: { accountId: string; userPublicKey: string; createdAt: number } | null;
      devices: Array<{
        surfaceId: string;
        surfaceKind: string;
        label: string;
        issuedAt: number;
        status: 'online' | 'stale' | 'offline';
        lastHeartbeat: number | null;
        /** When it last connected, to the hour; null until it has. */
        lastSeenAt: number | null;
        /** Expo reported its push token dead; absent when it can receive notifications (spec/09 § Delivery failure). */
        pushDead?: { reason: string; at: number };
        /** A voice device's firmware version, while it is connected. */
        fwVersion?: string;
        isCurrent: boolean;
        /** What it last reported it can run for a direct call; absent: never reported (spec/05 § Speech engines). */
        speechEngines?: SpeechEngineReport;
        /** Web and desktop surfaces only (spec/09 § Presence heuristic). */
        presence?: {
          state: 'active' | 'idle' | 'away' | 'not-reporting';
          idleMs?: number;
          away?: 'locked' | 'asleep';
        };
      }>;
      push: { tokenCount: number };
      daemon: {
        registered: boolean;
        status: 'online' | 'offline';
        lastConnectedAt: number | null;
      };
      // Configurable project-launch folders (Settings → Project folders).
      projectFolders: string[];
      // The shared settings (spec/01 § Settings).
      preferences: AccountPreferences;
      /** Secrets as source and last four only, and each host's applied version. */
      shared?: Omit<SharedState, 'settings'>;
    }>('/api/settings'),
  // GET /api/chats/:id/context — what the chat's agent was handed, at `atSeq` or now.
  chatContext: (chatId: string, atSeq?: number) =>
    request<ChatContextAnswer>(
      `/api/chats/${encodeURIComponent(chatId)}/context${atSeq === undefined ? '' : `?atSeq=${atSeq}`}`,
    ),
  // The text behind one item of a capture, relayed from the chat's host. A refusal is the server's own sentence.
  chatContextText: async (chatId: string, sha: string): Promise<string> => {
    const cred = loadCredential();
    const headers = new Headers();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const res = await fetch(
      serverUrl(`/api/chats/${encodeURIComponent(chatId)}/context/blob/${encodeURIComponent(sha)}`),
      { headers },
    );
    const text = await res.text();
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const body = JSON.parse(text) as { message?: unknown };
        if (typeof body.message === 'string') message = body.message;
      } catch {
        /* the status is all there is */
      }
      throw new ApiError(res.status, message, text);
    }
    return text;
  },
  // PATCH /api/settings — write the account-wide preferences. Partial body.
  setPreferences: (patch: PreferencesPatch) =>
    request<{ preferences: AccountPreferences }>('/api/settings', {
      method: 'PATCH',
      body: patch,
    }),
  // spec/01 § Settings — every write below is committed on the server and
  // answered with the committed shared state; hosts get it from the snapshot.
  sharedSettings: () => request<SharedState>('/api/settings/shared'),
  setProviderKey: (keyId: ProviderKeyId, value: string) =>
    request<SharedState>(`/api/providers/keys/${encodeURIComponent(keyId)}`, {
      method: 'PUT',
      body: { value },
    }),
  setAnthropicWorkspace: (workspaceId: string | null) =>
    request<SharedState>('/api/providers/keys/anthropic/workspace', {
      method: 'PUT',
      body: { workspaceId },
    }),
  revokeProviderKey: (keyId: ProviderKeyId) =>
    request<SharedState>(`/api/providers/keys/${encodeURIComponent(keyId)}`, {
      method: 'DELETE',
    }),
  // spec/10 § Signing in — an ACP agent's account: an API key, checked and stored by the server.
  addAcpAccount: (agentId: string, apiKey: string, label?: string) =>
    request<SharedState>(`/api/accounts/acp/${encodeURIComponent(agentId)}`, {
      method: 'POST',
      body: { apiKey, ...(label ? { label } : {}) },
    }),
  replaceAcpKey: (agentId: string, accountId: string, apiKey: string) =>
    request<SharedState>(
      `/api/accounts/acp/${encodeURIComponent(agentId)}/${encodeURIComponent(accountId)}/key`,
      { method: 'PUT', body: { apiKey } },
    ),
  orderAcpAccounts: (agentId: string, accountIds: string[]) =>
    request<SharedState>(`/api/accounts/acp/${encodeURIComponent(agentId)}/order`, {
      method: 'PUT',
      body: { accountIds },
    }),
  setAcpStrategy: (agentId: string, strategy: AccountStrategy) =>
    request<SharedState>(`/api/accounts/acp/${encodeURIComponent(agentId)}/strategy`, {
      method: 'PUT',
      body: { strategy },
    }),
  updateAcpAccount: (
    agentId: string,
    accountId: string,
    body: { label?: string; auto?: boolean },
  ) =>
    request<SharedState>(
      `/api/accounts/acp/${encodeURIComponent(agentId)}/${encodeURIComponent(accountId)}`,
      { method: 'PATCH', body },
    ),
  removeAcpAccount: (agentId: string, accountId: string) =>
    request<SharedState>(
      `/api/accounts/acp/${encodeURIComponent(agentId)}/${encodeURIComponent(accountId)}`,
      { method: 'DELETE' },
    ),
  // spec/02 § Provider adapters — a model endpoint's key, write-only.
  setEndpointKey: (endpointId: string, value: string) =>
    request<SharedState>(`/api/providers/endpoints/${encodeURIComponent(endpointId)}/key`, {
      method: 'PUT',
      body: { value },
    }),
  revokeEndpointKey: (endpointId: string) =>
    request<SharedState>(`/api/providers/endpoints/${encodeURIComponent(endpointId)}/key`, {
      method: 'DELETE',
    }),
  addAccount: (
    backendId: SharedBackendId,
    body: { token?: string; apiKey?: string; label?: string; bedrock?: BedrockAccountInput },
  ) => request<SharedState>(`/api/accounts/${backendId}`, { method: 'POST', body }),
  /** Start signing in to Claude in the browser (spec/10 § Signing in to Claude). */
  claudeSignInStart: (body: { label?: string; accountId?: string } = {}) =>
    request<{ signInId: string; url: string; mode: 'loopback' | 'code' }>(
      '/api/accounts/claude-code/signin',
      { method: 'POST', body },
    ),
  /** A loopback sign-in finishes by itself on the server; this says whether it has. */
  claudeSignInStatus: (signInId: string) =>
    request<{ status: 'waiting' } | { status: 'done' } | { status: 'failed'; message: string }>(
      `/api/accounts/claude-code/signin/${encodeURIComponent(signInId)}`,
    ),
  claudeSignInCancel: (signInId: string) =>
    request<void>(`/api/accounts/claude-code/signin/${encodeURIComponent(signInId)}`, {
      method: 'DELETE',
    }),
  /** Finish it with the code claude.ai showed; `accountId` signs that row in again. */
  claudeSignInComplete: (body: {
    signInId: string;
    code: string;
    label?: string;
    accountId?: string;
  }) => request<SharedState>('/api/accounts/claude-code/signin/complete', { method: 'POST', body }),
  /** Start a ChatGPT device sign-in; the server holds the code (spec/10 § Signing in). */
  chatgptSignInStart: (body: { accountId?: string; label?: string } = {}) =>
    request<ChatGPTSignInStarted>('/api/accounts/codex/signin', { method: 'POST', body }),
  /** One look at whether the code has been approved. */
  chatgptSignInStatus: (signInId: string) =>
    request<ChatGPTSignInStatus>(`/api/accounts/codex/signin/${encodeURIComponent(signInId)}`),
  /** Start signing in to a remote MCP server by OAuth; the person finishes in their browser. */
  mcpOAuthStart: (url: string) =>
    request<{ signInId: string; url: string }>('/api/mcp-oauth/start', {
      method: 'POST',
      body: { url },
    }),
  mcpOAuthStatus: (signInId: string) =>
    request<{ status: 'waiting' | 'done' } | { status: 'failed'; message: string }>(
      `/api/mcp-oauth/status/${encodeURIComponent(signInId)}`,
    ),
  mcpOAuthSignOut: (url: string) =>
    request<SharedState>(`/api/mcp-oauth?url=${encodeURIComponent(url)}`, { method: 'DELETE' }),
  /** Save the bearer token of a remote MCP server; write-only, shared by every host. */
  setMcpToken: (url: string, value: string) =>
    request<SharedState>('/api/mcp-token', { method: 'PUT', body: { url, value } }),
  clearMcpToken: (url: string) =>
    request<SharedState>(`/api/mcp-token?url=${encodeURIComponent(url)}`, { method: 'DELETE' }),
  memories: (query: { scope?: string; type?: string; q?: string; offset?: number }) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query))
      if (v !== undefined && v !== '') params.set(k, String(v));
    return request<MemoryList>(`/api/memories?${params}`);
  },
  memory: (id: string) => request<MemoryDetail>(`/api/memories/${encodeURIComponent(id)}`),
  editMemory: (id: string, body: string) =>
    request<{ ok: true }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: { body },
    }),
  deleteMemory: (id: string) =>
    request<{ ok: true }>(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  chatgptSignInCancel: (signInId: string) =>
    request<{ ok: true }>(`/api/accounts/codex/signin/${encodeURIComponent(signInId)}`, {
      method: 'DELETE',
    }),
  updateAccount: (
    backendId: SharedBackendId,
    accountId: string,
    body: {
      token?: string;
      label?: string;
      /** In the order or not (spec/10 § Choosing an account). */
      auto?: boolean;
    } & Partial<Omit<BedrockAccountInput, 'label' | 'auto'>>,
  ) =>
    request<SharedState>(`/api/accounts/${backendId}/${encodeURIComponent(accountId)}`, {
      method: 'PATCH',
      body,
    }),
  removeAccount: (backendId: SharedBackendId, accountId: string) =>
    request<SharedState>(`/api/accounts/${backendId}/${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
    }),
  orderAccounts: (backendId: SharedBackendId, accountIds: string[]) =>
    request<SharedState>(`/api/accounts/${backendId}/order`, {
      method: 'PUT',
      body: { accountIds },
    }),
  setAccountStrategy: (backendId: SharedBackendId, strategy: AccountStrategy) =>
    request<SharedState>(`/api/accounts/${backendId}/strategy`, {
      method: 'PUT',
      body: { strategy },
    }),
  // The Manager's home host (spec/06 § Changing home). Moving it is a visible
  // handover: fetch the draft, let the user edit or clear it, then PUT it.
  managerHome: () => request<{ hostId: string | null }>('/api/manager/home'),
  managerHomeDraft: (hostId: string) =>
    request<{ message: string }>(`/api/manager/home/draft?hostId=${encodeURIComponent(hostId)}`),
  setManagerHome: (hostId: string, message: string) =>
    request<{ hostId: string }>('/api/manager/home', {
      method: 'PUT',
      body: { hostId, message },
    }),
  // Remove a host from the account (Settings → Hosts → "Remove this host").
  // Revokes its credential so it cannot reconnect without pairing again. Every
  // connected surface (this one included) is also sent `host.removed
  // {hostId}` and should drop the host from its list; the answer carries the
  // remaining roster. 404 `unknown_host` for an id the account does not hold.
  removeHost: (hostId: string) =>
    request<{ ok: true; hosts: AuthOkHost[] }>(`/api/hosts/${encodeURIComponent(hostId)}`, {
      method: 'DELETE',
    }),
  // PUT /api/auth/folders — replace the account's configured launch-folder list.
  setProjectFolders: (folders: string[]) =>
    request<{ folders: string[] }>('/api/auth/folders', {
      method: 'PUT',
      body: { folders },
    }),
  // spec/10 § Surface linking: mint a single-use surface-pairing nonce for the
  // "Link a device" QR the new surface (phone) scans. Any linked surface can
  // link another, so this is available from desktop.
  // GET /api/relay — whether this server is reachable through a relay (spec/10 § Relay).
  relay: () =>
    request<
      | { enabled: false }
      | {
          enabled: true;
          url: string;
          channel: string;
          serverKey: string;
          connected: boolean;
          sessions: number;
          lastError: string | null;
        }
    >('/api/relay'),
  // Sign-in by approval from another device (spec/10 § Surface linking).
  signInRequest: (label: string) =>
    request<{ id: string; secret: string; expiresAt: number }>('/api/auth/signin/request', {
      method: 'POST',
      body: { clientType: 'surface-web', deviceId: browserDeviceId(), label },
    }),
  signInState: (id: string, secret: string) =>
    request<{ state: 'pending' | 'approved' | 'denied' | 'expired' }>(
      `/api/auth/signin/${encodeURIComponent(id)}/state?secret=${encodeURIComponent(secret)}`,
    ),
  /** A fresh credential for an expired one, proved with the device key it is bound to (spec/10 § Renewal). */
  renewCredential: (body: { credential: string; at: number; signature: string }) =>
    // Not `request`: the renewal is what a 401 there would wait for.
    requestOnce<{ credential: string }>('/api/auth/renew', { method: 'POST', body }),
  /** Bind the live credential to this device's key, so it renews when it runs out. */
  registerDeviceKey: (body: { publicKey: string; at: number; signature: string }) =>
    request<{ credential: string }>('/api/auth/device-key', { method: 'POST', body }),
  signInRedeem: (id: string, secret: string, code: string) =>
    request<{ credential: string }>(`/api/auth/signin/${encodeURIComponent(id)}/redeem`, {
      method: 'POST',
      body: { secret, code },
    }),
  signInPending: () =>
    request<{
      requests: { id: string; label: string; expiresAt: number; context: SignInContext }[];
    }>('/api/auth/signin/pending'),
  signInApprove: (id: string) =>
    request<{ code: string; label: string }>(`/api/auth/signin/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
    }),
  signInDeny: (id: string) =>
    request<{ ok: true }>(`/api/auth/signin/${encodeURIComponent(id)}/deny`, { method: 'POST' }),
  // Settings → Add a voice device or a screen: a long-lived device token, shown once.
  addDevice: (kind: 'voice-device' | 'screen' | 'tv', label: string) =>
    request<{ surfaceId: string; label: string; token: string; serverUrl: string | null }>(
      '/api/devices',
      { method: 'POST', body: { kind, label } },
    ),
  // Settings → Devices → TV (spec/16 § TV): the bedtime and PIN the TV keeps.
  tv: () =>
    request<{
      bedtimeStart: string;
      bedtimeEnd: string;
      bedtimeEndIsDefault: boolean;
      pinSet: boolean;
      lockedReason: string | null;
      problem: string | null;
      tvs: { id: string; label: string; online: boolean }[];
    }>('/api/tv'),
  setTvBedtime: (start: string, end: string | null) =>
    request<{ ok: true }>('/api/tv/bedtime', { method: 'PUT', body: { start, end } }),
  setTvPin: (pin: string) => request<{ ok: true }>('/api/tv/pin', { method: 'PUT', body: { pin } }),
  // `short` also asks for the six-character code a person types on a new computer.
  surfacePairStart: (short?: boolean) =>
    request<{ nonce: string; expiresAt: number; uri?: string; code?: string }>(
      '/api/auth/pair/start',
      short ? { method: 'POST', body: { short: true } } : { method: 'POST' },
    ),
  // spec/14 `/settings` add-daemon QR: mint a genuine, single-use,
  // server-issued daemon-registration nonce for the QR the host scans.
  hostPairStart: () =>
    request<{ nonce: string; expiresAt: number }>('/api/auth/daemon/pair/start', {
      method: 'POST',
    }),
  // Group 19: file browser
  //
  // Editor overhaul: the file tree is now hierarchical (expand/collapse at
  // any depth) instead of one directory at a time, so this recursive walk is
  // the tree's ONLY data source — `listFiles(chatId, path)` (single-directory
  // listing + breadcrumb navigation) is gone, and with it the `['files',
  // chatId, path]` query and the whole "current directory" concept. Entries
  // carry `dirty` too now (the host computes it the same way the old
  // per-directory listing did), so the pending-dot marker works at any depth.
  listFilesRecursive: (chatId: string, maxEntries = 5000) =>
    request<{
      entries: Array<{ name: string; type: 'file' | 'dir'; dirty?: boolean }>;
    }>(`/api/chats/${chatId}/files?recursive=1&maxEntries=${maxEntries}`),
  getFileContent: (chatId: string, path: string) =>
    request<{ path: string; content: string; size: number }>(
      `/api/chats/${chatId}/files?path=${encodeURIComponent(path)}&content=1`,
    ),
  // The file browser's create / rename / delete (spec/14 § File browser). One
  // call per operation, and it is awaited: these destroy or move real files, so
  // the tree is only refreshed once the host says what happened. A rejection
  // throws with the host's own reason.
  fileOp: (
    chatId: string,
    body: { op: 'create' | 'create_dir' | 'delete' | 'rename'; path: string; to?: string },
  ) => request<{ path: string }>(`/api/chats/${chatId}/files`, { method: 'POST', body }),
  // G3: git HEAD blob for "view diff vs HEAD". Untracked files → empty content.
  getFileContentAtHead: (chatId: string, path: string) =>
    request<{ path: string; content: string; size: number }>(
      `/api/chats/${chatId}/files?path=${encodeURIComponent(path)}&content=1&ref=head`,
    ),
  // Editor overhaul (binary preview): the RAW bytes of a file (images, PDF),
  // as a Blob, for the file browser's `<img>`/`<embed>` preview. `request()`
  // always JSON-parses, so this is its own small fetch — same bearer-header
  // auth, same ApiError-on-non-2xx contract, but the body is read as a Blob
  // (real bytes) instead of text. The caller builds an object URL from the
  // Blob and points the preview element at that — a plain `<img src>` can't
  // carry the Authorization header this route requires.
  getFileRawBlob: async (chatId: string, path: string): Promise<Blob> => {
    const cred = loadCredential();
    const headers = new Headers();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const res = await fetch(
      serverUrl(`/api/chats/${chatId}/files/raw?path=${encodeURIComponent(path)}`),
      {
        headers,
      },
    );
    if (!res.ok) {
      const text = await res.text();
      let parsed: unknown = null;
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      const errMsg =
        parsed && typeof parsed === 'object' && 'error' in parsed
          ? String((parsed as { error: unknown }).error)
          : `HTTP ${res.status}`;
      throw new ApiError(res.status, errMsg, parsed);
    }
    return res.blob();
  },
  // spec/14 § Document editor, step 2 of 3 — mode, suggestions, threads,
  // versions for one `.md` file.
  getDoc: (chatId: string, path: string) =>
    request<DocView>(`/api/chats/${chatId}/doc?path=${encodeURIComponent(path)}`),
  // Every mode switch, accept/reject (one or all), comment/reply/resolve and
  // restore goes through this one call — the host returns the updated view
  // so the caller never needs a second fetch to see what it just did.
  docAction: (chatId: string, path: string, action: DocAction) =>
    request<DocView>(`/api/chats/${chatId}/doc/action`, { method: 'POST', body: { path, action } }),
  // spec/14 § Document editor, step 3 of 3 — opening a `.docx` converts it to
  // the `.md` the editor actually opens. `warnings` names anything the
  // conversion couldn't carry over, for the open-time banner.
  convertDocx: (chatId: string, path: string) =>
    request<{ mdPath: string; warnings: string[]; reused: boolean }>(
      `/api/chats/${chatId}/doc/convert`,
      { method: 'POST', body: { path } },
    ),
  // Download/Save as .docx, .pdf or .md from the editor's menu, and the
  // agent's `patch_doc_export` tool's web-side twin. The server also writes
  // the file beside the `.md` on the chat's host — this just hands back the
  // same bytes for a real browser download. NO FALLBACK: a non-2xx throws
  // with the host's own reason (same shape `getFileRawBlob` surfaces).
  exportDoc: async (
    chatId: string,
    path: string,
    format: 'docx' | 'pdf' | 'md',
  ): Promise<{ blob: Blob; filename: string; warnings: string[] }> => {
    const cred = loadCredential();
    const headers = new Headers({ 'content-type': 'application/json' });
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const res = await fetch(serverUrl(`/api/chats/${chatId}/doc/export`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ path, format }),
    });
    if (!res.ok) {
      const text = await res.text();
      let parsed: unknown = null;
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      const errMsg =
        parsed && typeof parsed === 'object' && 'error' in parsed
          ? String((parsed as { error: unknown }).error)
          : `HTTP ${res.status}`;
      throw new ApiError(res.status, errMsg, parsed);
    }
    const exportedPath = res.headers.get('x-patch-doc-path') ?? `export.${format}`;
    let warnings: string[] = [];
    try {
      warnings = JSON.parse(res.headers.get('x-patch-doc-warnings') ?? '[]') as string[];
    } catch {
      warnings = [];
    }
    const blob = await res.blob();
    return { blob, filename: exportedPath.split('/').pop() ?? exportedPath, warnings };
  },
  // What this chat's running background tasks are costing its host (spec/14
  // § Main chat panel — Background task bar). NO FALLBACK: `stats` carries an
  // entry only for a task the host could actually measure, so an id that comes
  // back missing renders nothing rather than a zero.
  backgroundTaskStats: (chatId: string, taskIds: string[]) =>
    request<{ stats: BackgroundTaskStat[] }>(
      `/api/chats/${chatId}/background-task-stats?taskIds=${encodeURIComponent(taskIds.join(','))}`,
    ),
  // The user's own controls over one delegated agent of this chat. `applied`
  // is false when the agent had already finished; `spunOffChatId` comes back
  // for `spin-off`, the id of the new ordinary chat.
  delegateControl: (
    chatId: string,
    delegateId: string,
    action: 'pause' | 'resume' | 'stop' | 'spin-off',
  ) =>
    request<{ applied: boolean; spunOffChatId?: string }>(
      `/api/chats/${chatId}/delegates/${encodeURIComponent(delegateId)}/${action}`,
      { method: 'POST' },
    ),
  // Change how often a running task's owning agent is checked in with. The
  // next check-in is one new interval from now.
  watchCheckIn: (chatId: string, taskId: string, checkInSec: number) =>
    request<{ updated: boolean }>(
      `/api/chats/${chatId}/watch/${encodeURIComponent(taskId)}/check-in`,
      { method: 'POST', body: JSON.stringify({ checkInSec }) },
    ),
  // Selectable models for a new chat (spec/14 § Model selector). Live list —
  // the host reads it from Anthropic with its Claude OAuth credential, so a
  // newly released model is offered without a redeploy. NO FALLBACK: a failure
  // throws and the picker shows it.
  // Per HOST: the server requires the host whose catalogue is read and
  // rejects a call naming none — the same folder path on two hosts is two
  // different directories, and their model lists differ too.
  models: (hostId: string) =>
    request<{
      models: { id: string; label: string }[];
      errors?: { backend: string; code: string; message: string }[];
      fetchedAt?: string;
    }>(`/api/models?hostId=${encodeURIComponent(hostId)}`),
  // Skills available in a folder's `.claude/skills` (job-editor Skill picker,
  // the chat transcript's Skill tool-call link/tooltip, and the composer's `/`
  // preview panel). `paths` names the file each skill is defined in, keyed by
  // name; `descriptions` carries each skill's frontmatter `description:`,
  // keyed by name; `frontmatter` carries the WHOLE parsed frontmatter block
  // per skill, keyed by name then by field — what the preview panel shows
  // beyond the description. All three absent when the host doesn't report
  // them, in which case nothing may link to a skill's source or show a
  // description/preview rather than guess/invent one (spec/01 §
  // GET /api/skills).
  // Per HOST, same as `models` above: skills are per-host (a folder's
  // `.claude/skills`, or a host-level skill that only lives on one
  // host), so the caller must say which — omitting it let the request
  // fall through to "whichever host last attached" and come back missing a
  // skill that is real on the caller's actual host.
  skills: (folder: string, hostId: string) =>
    request<{
      skills: string[];
      paths?: Record<string, string>;
      descriptions?: Record<string, string>;
      frontmatter?: Record<string, Record<string, string>>;
    }>(`/api/skills?folder=${encodeURIComponent(folder)}&hostId=${encodeURIComponent(hostId)}`),
  // spec/14 § Composer — upload one composer attachment (image or file) for a
  // chat. Multipart (the shared `request` helper is JSON-only), so it builds the
  // FormData itself. The server stores the file, hands a copy to the host (so
  // Claude can read it by path) and returns the ref + inline URL. NO FALLBACK:
  // any non-2xx throws so the composer surfaces the error and keeps the file.
  //
  // `file` is the ORIGINAL — the copy that gets stored, served and rendered.
  // `model` is the downscaled copy the agent reads, passed only when a downscale
  // actually happened (spec/15 § Composer).
  //
  // Called at ATTACH time (spec/14 & spec/15 § Composer → Attachments): the server registers the upload onto the
  // chat's composer draft as a side effect, which is what fans it out to
  // every other open surface.
  uploadAttachment: (chatId: string, file: File, model?: File) =>
    uploadMultipart(`/api/chats/${encodeURIComponent(chatId)}/attachment`, file, model),
  /** Remove a chip BEFORE it was ever sent (step 3 of 3) — 404s if `id` isn't
   *  still in the chat's composer draft (a sent message's attachment is never
   *  reachable through this route). */
  deleteAttachment: (chatId: string, id: string) =>
    request<{ ok: true }>(
      `/api/chats/${encodeURIComponent(chatId)}/attachment/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  /** Bookkeeping-only: the ids just sent now belong to the message, not the
   *  draft (step 3 of 3). NEVER deletes a byte. Only `ids` leave the draft, so
   *  a file attached after Send was pressed stays as the next draft. */
  detachAttachments: (chatId: string, ids: string[]) =>
    request<{ ok: true }>(`/api/chats/${encodeURIComponent(chatId)}/attachments/detach`, {
      method: 'POST',
      body: { ids },
    }),
  // Step 3 of 3 — new-chat draft attachments. No chatId exists yet, so these
  // upload SERVER-ONLY (no host round-trip); `promoteNewChatDraftAttachments`
  // is the one hand-off, run once the draft becomes a real chat.
  uploadNewChatDraftAttachment: (draftId: string, file: File, model?: File) =>
    uploadMultipart(`/api/new-chat-drafts/${encodeURIComponent(draftId)}/attachment`, file, model),
  deleteNewChatDraftAttachment: (draftId: string, id: string) =>
    request<{ ok: true }>(
      `/api/new-chat-drafts/${encodeURIComponent(draftId)}/attachment/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  /** Moves every attachment `draftId` still holds into `chatId`'s real
   *  attachments dir and does the ONE host hand-off — the client never
   *  re-uploads a byte for this. */
  promoteNewChatDraftAttachments: (draftId: string, chatId: string) =>
    request<{ ok: true; refs: AttachmentRef[] }>(
      `/api/new-chat-drafts/${encodeURIComponent(draftId)}/promote`,
      { method: 'POST', body: { chatId } },
    ),
  // Host-owned folder list for cold-start (spec/04 § Folders) — the one-tap
  // shortcut list. Live updates arrive over the WS (`folders.list` /
  // `folders.updated`); this serves a surface without a live socket.
  /**
   * Every host's published registry, grouped by host (spec/04 § Folders). A
   * flat union would make two hosts' identical paths indistinguishable.
   */
  folders: () =>
    request<{ hosts: Array<{ hostId: string; roots: string[]; recent: string[] }> }>(
      '/api/folders',
    ),
  // Folder BROWSER (spec/04 § Browsing): list a directory's child directories
  // (or, with no `dir`, the host's browsable roots). Confined to the host's
  // project roots server/host-side — a dir escaping them 404s (NO FALLBACK).
  browseFolders: (hostId: string, dir?: string) =>
    request<{
      hostId: string;
      dir: string | null;
      parent: string | null;
      entries: Array<{ name: string; path: string }>;
    }>(
      `/api/folders/browse?hostId=${encodeURIComponent(hostId)}${
        dir ? `&dir=${encodeURIComponent(dir)}` : ''
      }`,
    ),
  // Make a folder (and missing parents) on the host; returns its listing.
  createFolder: (hostId: string, dir: string) =>
    request<{
      hostId: string;
      dir: string | null;
      parent: string | null;
      entries: Array<{ name: string; path: string }>;
    }>(`/api/folders/create?hostId=${encodeURIComponent(hostId)}&dir=${encodeURIComponent(dir)}`, {
      method: 'POST',
    }),
  // Host files (spec/03 § Host files, spec/14 § File browser): a host's
  // filesystem by ABSOLUTE path, with no chat in between — climbing above a
  // chat's folder, or browsing without a chat at all. No `path` lists the
  // host user's home, and the answer says where that is.
  /** MCP Apps (SEP-1865): a tool's UI template (`resource`) or a call its UI makes (`call`). */
  mcpApp: (
    hostId: string,
    body: {
      chatId: string;
      op: 'resource' | 'call';
      server: string;
      tool: string;
      arguments?: Record<string, unknown>;
    },
  ) =>
    request<{
      hasUi?: boolean;
      html?: string;
      uiMeta?: Record<string, unknown>;
      result?: Record<string, unknown>;
    }>(`/api/hosts/${encodeURIComponent(hostId)}/mcp-app`, { method: 'POST', body }),
  hostFilesList: (
    hostId: string,
    path?: string,
    opts?: { recursive?: boolean; maxEntries?: number },
  ) =>
    request<{ path: string; parent: string | null; entries: HostFileEntry[] }>(
      `/api/hosts/${encodeURIComponent(hostId)}/files?${new URLSearchParams({
        ...(path ? { path } : {}),
        ...(opts?.recursive ? { recursive: '1' } : {}),
        ...(opts?.maxEntries !== undefined ? { maxEntries: String(opts.maxEntries) } : {}),
      }).toString()}`,
    ),
  hostFileRead: (hostId: string, path: string) =>
    request<{ path: string; content: string; size: number; version: string }>(
      `/api/hosts/${encodeURIComponent(hostId)}/files/content?path=${encodeURIComponent(path)}`,
    ),
  // Saves only over the version it was opened at: a file changed on disk since
  // is a 409 `conflict`, and nothing is written (the host-files version guard,
  // spec/14 § File browser).
  hostFileWrite: (hostId: string, body: { path: string; content: string; baseVersion: string }) =>
    request<{ path: string; size: number; version: string }>(
      `/api/hosts/${encodeURIComponent(hostId)}/files/content`,
      { method: 'PUT', body },
    ),
  /**
   * Add a computer or server (spec/10 § Host registration): the server mints a
   * single-use code, good for 15 minutes, and the one command that carries it.
   */
  hostJoinStart: () =>
    request<HostJoinStart>('/api/auth/daemon/join/start', { method: 'POST', body: {} }),
  /** What the machine running that command has reported so far. */
  hostJoinStatus: (code: string) =>
    request<HostJoinStatus>(`/api/auth/daemon/join/status?code=${encodeURIComponent(code)}`),
  // POST /api/link-summary — the server fetches the linked page and a host
  // summarises it with the account's link-summary prompt (spec/14 § Message
  // links). Fetched server-side because the target's CORS policy would
  // otherwise block the browser doing it directly.
  linkSummary: (url: string) =>
    request<{ url: string; title?: string; summary: string }>('/api/link-summary', {
      method: 'POST',
      body: { url },
    }),
  // spec/14 § Batch mode — one account-wide batch, held server-side.
  getBatch: () => request<BatchResponse>('/api/batch'),
  startBatch: (checkIn: BatchCheckInChoice) =>
    request<BatchResponse>('/api/batch/start', { method: 'POST', body: { checkIn } }),
  removeBatchMember: (chatId: string) =>
    request<BatchResponse>(`/api/batch/members/${encodeURIComponent(chatId)}`, {
      method: 'DELETE',
    }),
  endBatch: () => request<BatchResponse>('/api/batch/end', { method: 'POST' }),
  checkInBatchNow: () => request<BatchResponse>('/api/batch/check-in-now', { method: 'POST' }),
  markBatchOpened: (chatId: string) =>
    request<BatchResponse>('/api/batch/opened', { method: 'POST', body: { chatId } }),
  // spec/09 § bell — what agents sent, with read state.
  getNotifications: () => request<NotificationsResponse>('/api/notifications'),
  markNotificationsRead: (target: { ids: string[] } | { all: true }) =>
    request<NotificationsResponse>('/api/notifications/read', { method: 'POST', body: target }),
};

/** spec/09 § bell — one agent-sent notification. */
export interface NotificationEntry {
  id: string;
  /** Absent on a job-failure entry. */
  chatId?: string;
  /** A job-failure entry: the job and the `ts` of the failed run. */
  jobId?: string;
  runTs?: number;
  /** A host-update entry: the host it is about. */
  hostId?: string;
  message: string;
  importance: 'silent' | 'normal' | 'urgent';
  deepLink?: string;
  sentAt: number;
  readAt: number | null;
}
export interface NotificationsResponse {
  items: NotificationEntry[];
  unread: number;
}

/** spec/14 § Batch mode — the check-in choice `Batch` offers. */
export type BatchCheckInChoice = { type: 'time'; minutes: 15 | 20 | 30 } | { type: 'all-done' };

export interface BatchRecord {
  id: string;
  startedAt: number;
  checkIn: BatchCheckInChoice;
  checkInAt: number;
  members: string[];
  checkedIn: boolean;
  openedMemberIds: string[];
}

export interface BatchResponse {
  batch: BatchRecord | null;
  carryover: string[];
}
