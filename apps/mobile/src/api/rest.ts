import {
  type DecisionAction,
  type ScreenMode,
  type ScreenUseStatus,
  migrationRetryMs,
  readMigrating,
  assertVersionReport,
  CHAT_SEARCH_MAX_LIMIT,
  isExpiredAnswer,
  sendRenewing,
  type ManagerFinishedStatus,
  type MemoryDetail,
  type MemoryList,
  type RecentVoice,
  type SignInContext,
  type TimerRequest,
  type SnoozeRecord,
  type DocAction,
  type DocView,
  type AccountStrategy,
  type ChatContextUsage,
  type AuthOkHost,
  type ProviderKeyId,
  type SettingsChangedEvent,
  type SharedSettings,
  type AttachmentRef,
  type ChatSearchFilter,
  type ChatSearchResponse,
  type GoalSetInput,
  type GoalSetView,
  type PendingWake,
  type PermissionMode,
  type ReminderEvery,
  type VersionReport,
  type ServerInfo,
  type StatusKind,
  type TodoItem,
  type BedrockRegionPrefix,
  type BulkRequest,
  type BulkResponse,
  type ChatQueryRequest,
  type ChatQueryResponse,
  type ChatJudgeRulingEvent,
  type ContextManifest,
  type PromptOverridesPatch,
} from '@patch/wire';
import { useMigrationStore } from '@patch/client';
// REST client. Mirrors packages/web/src/api/rest.ts surface so screens
// share the same call shape. NO FALLBACK — any non-2xx is thrown.

import type {
  ProblemReportInfo,
  ProblemReportLog,
  ProblemReportLogRequest,
} from '@patch/wire/problem-report';
import { engineErrorOf, ndjsonLines } from '@patch/wire/direct-call-runtime';
import { multipartBody } from '../lib/multipart';
import type { Hook, HookCreateBody, HookPatchBody } from '@patch/wire/hooks';
import { loadCredential } from '../lib/credential';
import { bytesToBase64 } from '../lib/base64';
import { apiUrl } from '../config';
import type { AudioSessionRole } from '@patch/wire/audio';
import type { SpeechEngineReport } from '@patch/wire/direct-call';

/** One row of a host directory listing (spec/03 § Host files). */

/** A server-drafted linked chat (spec/04 § Provider switches): a new-chat draft naming the chat it continues. */
export interface LinkedChatDraft {
  id: string;
  folder: string;
  hostId?: string;
  model?: string;
  text: string;
  continuedFrom: string;
  updatedAt: number;
}
export interface HostFileEntry {
  name: string;
  /** A symlink is listed as what it points at; a dangling one is `other`. */
  type: 'file' | 'dir' | 'other';
  size?: number;
}

/** An uploaded attachment: the wire ref plus the relative URL to render it inline. */
type UploadedAttachment = AttachmentRef & { url: string };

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

/**
 * The message for a non-2xx body. Server failures that originate on the host
 * come back as `{error: <code>, message: <detail>}`; a bare code ("internal")
 * tells the user nothing, so the detail is carried through when present.
 */
function errorMessageFrom(parsed: unknown, status: number): string {
  const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  const code = obj && 'error' in obj ? String(obj.error) : `HTTP ${status}`;
  const detail = obj && typeof obj.message === 'string' ? obj.message : null;
  // A voice surface with no provider key on its host: the host's message is
  // the complete sentence (key, host, Settings → Voice), shown as is. So is
  // the refusal to remove the Manager's home host (spec/06 § Changing home),
  // and a Manager folder that is not a folder on its home host.
  if (
    (code === 'voice_key_missing' || code === 'manager_home' || code === 'manager_folder') &&
    detail
  ) {
    return detail;
  }
  return detail ? `${code}: ${detail}` : code;
}

async function request<T>(path: string, init: RequestInit2 = {}): Promise<T> {
  // The credential ran out (spec/10 § Renewal): renew it once, the renewal the
  // socket also uses, and ask again. A renewal that fails leaves the answer as
  // it was; the socket says why.
  return sendRenewing<T>({
    loadCredential,
    send: () => requestOnce<T>(path, init),
    isExpired: (e) => e instanceof ApiError && isExpiredAnswer(e.status, e.message),
    renew: async () => (await import('../lib/renewCredential')).renewCredential(),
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
  const headers = new Headers(init.headers as HeadersInit | undefined);
  const cred = loadCredential();
  if (cred) headers.set('authorization', `Bearer ${cred}`);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  const res = await fetch(apiUrl(path), {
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
    throw new ApiError(
      res.status,
      errorMessageFrom(parsed, res.status),
      parsed,
      res.headers.get('retry-after'),
    );
  }
  return parsed as T;
}

/**
 * Retry a request that never got an HTTP response (fetch threw — a dropped or
 * stale connection, typically right after the app wakes). Any answer from the
 * server, error or not, is returned as is: only a transport failure retries,
 * and only twice, so a real outage still surfaces.
 */
export async function retryOnNetworkFailure<T>(
  run: () => Promise<T>,
  delaysMs: readonly number[] = [400, 1200],
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (e) {
      const delay = delaysMs[attempt];
      if (!(e instanceof TypeError) || delay === undefined) throw e;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

/** A crash the phone caught — mirrors the server's client-crash-routes schema. */
export interface CrashReport {
  source: 'boundary' | 'global' | 'native' | 'stall';
  message: string;
  stack?: string;
  componentStack?: string;
  chatId?: string;
  route?: string;
  fatal?: boolean;
  build?: string;
  occurredAt: number;
}

/** Shared multipart POST for both attachment-upload endpoints (composer draft
 *  and new-chat draft) — `request` above is JSON-only. */
async function uploadMultipart(
  path: string,
  file: { uri: string; name: string; mimeType: string },
): Promise<{ ok: true; ref: UploadedAttachment }> {
  const cred = loadCredential();
  const headers = new Headers();
  if (cred) headers.set('authorization', `Bearer ${cred}`);
  const { body, contentType } = await multipartBody({}, { field: 'file', ...file });
  headers.set('content-type', contentType);
  const res = await fetch(apiUrl(path), { method: 'POST', headers, body: body as BodyInit });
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
    throw new ApiError(res.status, errorMessageFrom(parsed, res.status), parsed);
  }
  return parsed as { ok: true; ref: UploadedAttachment };
}

export interface ChatListEntry {
  chatId: string;
  name: string | null;
  /** The host the chat runs on (spec/04 § Spawn) — paths are scoped to it. */
  hostId: string;
  folder: string;
  /** The chat's status as the server decided it (spec/05 § Chat status). */
  chatStatus?: import('@patch/wire').ChatStatusInfo;
  /** The effective mode the chat's next turn will use (spec/02 § Permission mode). */
  permissionMode: PermissionMode;
  status: 'active' | 'archived' | 'errored';
  pinned: boolean;
  pinnedAt: number | null;
  lastUpdated: number;
  /**
   * ms epoch of the user's own last activity on this chat (spec/14 § Sidebar
   * ordering) — what the Chats tab sorts by instead of `lastUpdated`.
   * Optional because an older server does not send it; the store falls back
   * to `lastUpdated`.
   */
  lastUserActivity?: number;
  /** Times and counts a lifecycle view groups and sorts by; only a chat query's rows carry them. */
  createdAt?: number;
  archivedAt?: number;
  deletedAt?: number;
  /** The chat's pending self-wake (spec/02 § Self-wake), for cold-start (§ chatStore). */
  pendingWake: PendingWake | null;
  /**
   * Wake time of a snooze (spec/04 § Snooze), ms epoch, or `null`. Present only
   * because the phone asks for `?snoozed=include`; a snoozed chat is drawn in
   * its own section rather than hidden, so the roster has to carry it.
   */
  snoozedUntil: number | null;
  /** What each snooze was and what happened in it (spec/04 § Snooze). */
  snoozeRecords?: SnoozeRecord[];
  /** A snoozed chat that needs the user; drawn in the live list. */
  snoozeShown?: boolean;
  /** ms epoch the current run began, or null. */
  runningSince?: number | null;
  /**
   * Running out of the active list (spec/04 § Hidden). Only `?hidden=only`
   * returns a hidden chat — the default roster leaves them out. Optional: an
   * older server does not send the field.
   */
  hidden?: boolean;
  /** How full the chat's context window is (spec/14 § Composer — context ring). */
  context?: ChatContextUsage | null;
  /**
   * The model the chat's next turn runs on (spec/04 § Model), or `null` when
   * its host reports none. Optional: an older server does not send the field.
   */
  model?: string | null;
  /**
   * The job whose action created the chat (spec/08 § Action), or `null` for a
   * chat a person started. Optional: an older server does not send the field.
   */
  jobId?: string | null;
  /**
   * The chat's status summary and kind (spec/06 § The watch loop) — what the
   * Manager's Chats tab ranks and describes rows by. Optional: an older server
   * does not send them.
   */
  statusSummary?: string | null;
  statusKind?: StatusKind | null;
  statusDeclared?: boolean | null;
  statusItems?: string[];
  /** The chat's goals and the judge's marks, or `null`. */
  goalSet?: GoalSetView | null;
  /** The chat's reminder (`/remind`), or `null`. Optional, as `goal`. */
  reminder?: string | null;
  reminderEvery?: ReminderEvery | null;
  /** The agent's task list (spec/02 § Task list). Optional, as `goal`. */
  todos?: TodoItem[];
  /** A special thread turned off (spec/06 § Disabled). Optional, as `goal`. */
  disabled?: boolean;
  /** Latest user/assistant message snippet and the chat's high-water seq. Optional: an older server omits them. */
  lastMessagePreview?: string | null;
  lastSeq?: number;
  /** The latest agent message's seq and the account's read mark (spec/05 § Chat status). */
  lastMessageSeq?: number;
  readSeq?: number;
}

/**
 * The shared settings (spec/01 § Settings): held on the server, sent to every
 * host, and the same on every surface.
 */
export type AccountPreferences = SharedSettings;

/** A write to the shared settings: `promptOverrides` is a merge by id, `null` deletes one. */
export type PreferencesPatch = Omit<Partial<AccountPreferences>, 'promptOverrides'> & {
  promptOverrides?: PromptOverridesPatch;
};

/** What a chat's agent was handed: the capture in force, every capture, and the goal judge's rulings. */
export interface ChatContextAnswer {
  chatId: string;
  context: { seq: number; hash: string; manifest: ContextManifest } | null;
  captures: { seq: number; hash: string; capturedAt: number }[];
  judgeRulings: Omit<ChatJudgeRulingEvent, 'type'>[];
}

/** What a shared-settings write answers with: the committed state. */
export type SharedState = Omit<SettingsChangedEvent, 'type'>;

export interface WebBotAuthStatus {
  ready: boolean;
  issue: string | null;
  origin: string;
  agentUrl: string;
  directoryUrl: string;
  keyId: string;
}

/** What a Claude on Amazon Bedrock account is set up with (spec/10 § Backend credentials). */
export interface BedrockAccountFields {
  hostId: string;
  awsProfile: string;
  awsRegion: string;
  regionPrefix: BedrockRegionPrefix;
  monthlyCapUsd: number;
}

/** The backends whose accounts are shared settings. */
export type SharedBackendId = 'claude-code' | 'codex';

/** A linked surface as `/api/settings` lists it (Settings → Linked devices). */
export interface LinkedDevice {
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
  isCurrent: boolean;
  /** What it last reported it can run for a direct call; absent: never reported (spec/05 § Speech engines). */
  speechEngines?: SpeechEngineReport;
}

/** GET /api/settings — the same payload web's Settings page reads. */
export interface SettingsResponse {
  devices: LinkedDevice[];
  push: { tokenCount: number };
  preferences: AccountPreferences;
  /** Secrets as source and last four only, and each host's applied version. */
  shared?: Omit<SharedState, 'settings'>;
}

/** One Pad as the server serves it (spec/14 § Pads). */
export interface PadView {
  id: string;
  name: string;
  /** The app the Pad designs for, or null for a blank one. */
  app: string | null;
  chatId: string;
  device: 'desktop' | 'phone';
  createdAt: number;
  updatedAt: number;
  pending: number;
  /** A batch was sent and the agent has not replied yet. */
  working: boolean;
  screens: { id: string; name: string; path: string; pending: number }[];
  screensError: string | null;
  /** Signed, relative URL of the editor page. */
  frameUrl: string;
  /** Signed, relative URL of the Pad's thumbnail, or null before one is rendered. */
  thumbUrl: string | null;
}

/** One screen of an earlier Pad, offered as a starting point for a new one. */
export interface PadLibraryScreen {
  padId: string;
  screenId: string;
  name: string;
  /** Signed, relative URL of the thumbnail, or null before one is rendered. */
  thumbUrl: string | null;
  device: 'desktop' | 'phone';
}
export interface PadLibrary {
  apps: { app: string; screens: PadLibraryScreen[] }[];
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
/** POST /api/link-summary — a model's summary of a link in a message. */
export interface LinkSummaryData {
  url: string;
  title?: string;
  summary: string;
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

/** spec/09 § bell — one agent-sent notification. */
export interface NotificationEntry {
  id: string;
  /** Absent on a job-failure or host-update entry. */
  chatId?: string;
  /** A host-update entry: the host it is about. */
  hostId?: string;
  message: string;
  importance: 'silent' | 'normal' | 'urgent';
  deepLink?: string;
  sentAt: number;
  readAt: number | null;
}
interface NotificationsResponse {
  items: NotificationEntry[];
  unread: number;
}

export interface ChatGPTSignInStarted {
  signInId: string;
  userCode: string;
  url: string;
  intervalSeconds: number;
  expiresAt: number;
}
type ChatGPTSignInStatus =
  | { status: 'pending'; warning?: string }
  | { status: 'complete'; state: SharedState }
  | { status: 'failed'; error: string; code: string };

export const api = {
  // POST /api/captures — file the screen on show for agents to read.
  captureScreen: (body: {
    surface: 'phone';
    route: string;
    viewport: { width: number; height: number };
    png: string;
  }) => request<{ id: string }>('/api/captures', { method: 'POST', body }),
  /** spec/16 § Timers and alarms — pause, resume, add time, rename or cancel one. */
  timerAction: (req: TimerRequest) =>
    request<{ ok: true; message: string }>('/api/timers', { method: 'POST', body: req }),
  /** spec/16 § Glance cards — dismiss one; it goes from every screen and app. */
  dismissCard: (id: string) =>
    request<{ ok: true }>(`/api/cards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** spec/16 § Setting a device up — a long-lived device token for a screen, shown once. */
  /** Settings → Voice devices → Add device: a long-lived device token, shown once. */
  addVoiceDevice: (label: string) =>
    request<{ surfaceId: string; label: string; token: string; serverUrl: string | null }>(
      '/api/devices',
      { method: 'POST', body: { kind: 'voice-device', label } },
    ),
  /** The voices the devices heard lately, newest first (Settings → Who is speaking). */
  updateAll: () => request<{ ok: true }>('/api/update-all', { method: 'POST' }),
  /** A call command with no socket open (spec/15 § Incoming call): a decline sent from the background. */
  callCommand: (req: { requestId: string; op: 'end'; callId: string }) =>
    retryOnNetworkFailure(() =>
      request<{ type: 'call.ack'; requestId: string }>('/api/calls/command', {
        method: 'POST',
        body: req,
      }),
    ),
  recentVoices: () => request<{ recent: RecentVoice[] }>('/api/voice/recent-voices'),
  addScreen: (label: string) =>
    request<{ surfaceId: string; label: string; token: string }>('/api/devices', {
      method: 'POST',
      body: { kind: 'screen', label },
    }),
  /** Settings → Devices → TV (spec/16 § TV). */
  addTv: (label: string) =>
    request<{ surfaceId: string; label: string; token: string }>('/api/devices', {
      method: 'POST',
      body: { kind: 'tv', label },
    }),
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
  getNotifications: () => request<NotificationsResponse>('/api/notifications'),
  markNotificationsRead: (target: { ids: string[] } | { all: true }) =>
    request<NotificationsResponse>('/api/notifications/read', { method: 'POST', body: target }),
  /** Settings → Providers: the `limit` chats that used the most tokens this calendar month. */
  webBotAuthStatus: () => request<WebBotAuthStatus>('/api/web-bot-auth'),
  listPads: () => request<{ pads: PadView[] }>('/api/pads'),
  getPad: (id: string) => request<PadView>(`/api/pads/${encodeURIComponent(id)}`),
  padLibrary: () => request<PadLibrary>('/api/pads/library'),
  createPad: (body: PadCreateBody) => request<PadView>('/api/pads', { method: 'POST', body }),
  linkSummary: (url: string) =>
    request<LinkSummaryData>('/api/link-summary', { method: 'POST', body: { url } }),
  patchPad: (id: string, body: { name?: string; device?: 'desktop' | 'phone' }) =>
    request<PadView>(`/api/pads/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  deletePad: (id: string) =>
    request<null>(`/api/pads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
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
  // spec/20-hooks.md — hook CRUD (the pre-send check is lib/hookCheck.ts).
  listHooks: () => request<{ hooks: Hook[] }>('/api/hooks'),
  createHook: (body: HookCreateBody) => request<Hook>('/api/hooks', { method: 'POST', body }),
  patchHook: (id: string, body: HookPatchBody) =>
    request<Hook>(`/api/hooks/${id}`, { method: 'PATCH', body }),
  deleteHook: (id: string) => request<void>(`/api/hooks/${id}`, { method: 'DELETE' }),
  enableHook: (id: string) => request<Hook>(`/api/hooks/${id}/enable`, { method: 'POST' }),
  disableHook: (id: string) => request<Hook>(`/api/hooks/${id}/disable`, { method: 'POST' }),
  // GET /api/auth/me — the server returns the account + surface NESTED
  // (matches packages/server auth-routes `{ account, surface }`). A flat
  // `{accountId, surfaceId}` shape would read `undefined` identity into the
  // voice session_start frame and the host would reject the session as
  // "token does not bind to declared identity".
  me: () =>
    request<{
      account: { accountId: string; userPublicKey: string; createdAt: number };
      surface: { surfaceId: string; surfaceKind: string; label: string; issuedAt: number };
    }>('/api/auth/me'),
  // GET /api/settings — the same payload web's Settings page reads: linked
  // devices, push count, and the account-wide preferences (spec/14 §
  // `/settings` details).
  settings: (signal?: AbortSignal) =>
    request<SettingsResponse>('/api/settings', signal ? { signal } : {}),
  // spec/02 § Memories — the account's Claude Code memories, a page at a time.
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
  // GET /api/healthz — the server this surface is actually talking to and its
  // commit, for Settings → Connection (spec/14 § Account & connection).
  healthz: () => request<{ ok: boolean; version: string; gitSha: string }>('/api/healthz'),
  // GET /api/version — every layer's build plus any drift between them
  // (spec/11 § Version reporting), for Settings → Version & updates details.
  // Validated at the boundary, as on web: a partial report must reach the
  // panel's error state, not render as "all layers agree".
  server: () => request<ServerInfo>('/api/server'),
  version: async (): Promise<VersionReport> =>
    assertVersionReport(await request<unknown>('/api/version')),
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
      apiUrl(`/api/chats/${encodeURIComponent(chatId)}/context/blob/${encodeURIComponent(sha)}`),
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
  // PATCH /api/settings — write account preferences (partial body), the same
  // call web's `setPreferences` makes.
  setPreferences: (patch: PreferencesPatch) =>
    request<{ preferences: AccountPreferences }>('/api/settings', { method: 'PATCH', body: patch }),
  // GET /api/chats — `snoozed=include` because the phone DRAWS snoozed chats in
  // their own screen (spec/15 § Lifecycle screens) rather than hiding them. The default
  // response omits them entirely, which would leave the Snoozed screen empty
  // until a live `chat.state` happened to arrive.
  listChats: () => request<{ chats: ChatListEntry[] }>('/api/chats?snoozed=include'),
  // GET /api/chats/:id — one chat by id, whatever its state. The roster above is
  // the active and snoozed inbox only, so an archived, hidden or deleted chat
  // opened from a push or a link is found this way; a 404 means the server has
  // no record of it.
  getChat: (chatId: string) => request<ChatListEntry>(`/api/chats/${encodeURIComponent(chatId)}`),
  // POST /api/chats/query — one page of the chats a query selects (spec/04 § Chat query);
  // `limit: 0` is the count alone.
  queryChats: (req: ChatQueryRequest, signal?: AbortSignal) =>
    request<ChatQueryResponse<ChatListEntry>>('/api/chats/query', {
      method: 'POST',
      body: req,
      ...(signal !== undefined ? { signal } : {}),
    }),
  // POST /api/chats/bulk (spec/04 § Bulk actions) — a stale `expectedTotal` is an ApiError 409
  // whose body carries the current `total`.
  bulkChats: (req: BulkRequest) =>
    request<BulkResponse>('/api/chats/bulk', { method: 'POST', body: req }),
  // GET /api/chats/folders — every folder holding a non-deleted chat, archived
  // included (spec/04 § Folder roster): O(folders), so the Recent folders list
  // survives archiving a project's last chat.
  listChatFolders: () =>
    request<{ folders: { folder: string; hostId: string; lastUpdated: number }[] }>(
      '/api/chats/folders',
    ),
  // Global chat search (spec/03 § Chat search): one page of ranked hits across every
  // chat, minus the groups named in `exclude`. The caller trims and enforces
  // CHAT_SEARCH_MIN_QUERY first — the server answers a shorter query with 400.
  searchChats: (q: string, opts: { exclude: readonly ChatSearchFilter[]; signal: AbortSignal }) => {
    const params = new URLSearchParams({ q, limit: String(CHAT_SEARCH_MAX_LIMIT) });
    if (opts.exclude.length > 0) params.set('exclude', opts.exclude.join(','));
    return request<ChatSearchResponse>(`/api/chats/search?${params.toString()}`, {
      signal: opts.signal,
    });
  },
  createChat: (body: {
    /** The host to run on. Required (spec/04 § Spawn). */
    hostId: string;
    folder: string;
    prompt?: string;
    name?: string;
    /** From the named host's catalogue; omitted takes that host's last-used. */
    model?: string;
    /** The chat's starting mode; omitted takes the shared default (spec/02). */
    permissionMode?: PermissionMode;
    /** The shared account the chat's turns start on (spec/10 — preferred account). */
    preferredAccountId?: string;
    /** The chat this one continues — set when the draft was a linked chat's (spec/04 § Provider switches). */
    continuedFrom?: string;
    /** Makes the spawn idempotent: a repeat names the chat the first one made. */
    localId?: string;
  }) =>
    retryOnNetworkFailure(() =>
      request<{ chatId: string; folder: string; status: 'pending' }>('/api/chats', {
        method: 'POST',
        body,
      }),
    ),
  deleteChat: (chatId: string) =>
    request<{ ok: true }>(`/api/chats/${chatId}`, { method: 'DELETE' }),
  // spec/04 § Provider switches — draft a new chat linked to this one: on
  // another model (a provider switch), or as it is (its session is gone). The
  // server answers with the new-chat draft, first message drafted, for the user
  // to read, edit and send.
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
  archiveChat: (chatId: string, archived: boolean) =>
    request<{ ok: true; cancelled?: import('@patch/wire').ArchiveCancelled }>(
      `/api/chats/${chatId}/archive`,
      {
        method: 'POST',
        body: { archived },
      },
    ),
  markChatsRead: (ids: string[]) =>
    request<unknown>('/api/chats/read', { method: 'POST', body: { target: { ids } } }),
  pinChat: (chatId: string, pinned: boolean) =>
    request<unknown>(`/api/chats/${chatId}/pin`, { method: 'POST', body: { pinned } }),
  // Last lines of a task's combined stdout+stderr, for the detail sheet's log.
  watchOutput: (chatId: string, taskId: string, tail = 200) =>
    request<{ output: string }>(
      `/api/chats/${chatId}/watch/${encodeURIComponent(taskId)}/output?tail=${tail}`,
    ),
  // POST /api/chats/:id/snooze — `snoozedUntil` is ABSOLUTE ms epoch, resolved
  // from a preset delta on this surface (spec/04 § Snooze); `null` unsnoozes.
  // The server rejects a past timestamp with 400 and that rejection is left to
  // surface: NO FALLBACK to a quietly-corrected "now".
  // `setId` names the user action (a project snooze sends one id for every
  // chat), so the host can clear the Back state of the whole set at once.
  snoozeChat: (chatId: string, snoozedUntil: number | null, setId?: string, waitForSet = false) =>
    request<unknown>(`/api/chats/${chatId}/snooze`, {
      method: 'POST',
      body:
        setId === undefined
          ? { snoozedUntil }
          : { snoozedUntil, setId, ...(waitForSet ? { waitForSet: true } : {}) },
    }),
  // POST /api/chats/:id/snooze/back-clear — the chat was opened; the host
  // clears the Back state of its whole set (spec/04 § Snooze → Back).
  clearSnoozeBack: (chatId: string) =>
    request<unknown>(`/api/chats/${chatId}/snooze/back-clear`, { method: 'POST' }),
  // spec/04 § Name — rename: a null clears the name back to the derived label.
  renameChat: (chatId: string, name: string | null) =>
    request<unknown>(`/api/chats/${chatId}/rename`, { method: 'POST', body: { name } }),
  // POST /api/chats/:id/hide — `hidden: false` is Show (spec/04 § Hidden): the
  // chat moves into the active list without anything being sent to it.
  hideChat: (chatId: string, hidden: boolean) =>
    request<unknown>(`/api/chats/${chatId}/hide`, { method: 'POST', body: { hidden } }),
  // spec/06 § Disabled — the special-thread "off" switch (same route as web).
  disableChat: (chatId: string, disabled: boolean) =>
    request<unknown>(`/api/chats/${chatId}/disable`, { method: 'POST', body: { disabled } }),
  // spec/06 § Session rotation — manual trigger for a reserved special thread
  // (same route as web): retire its Claude session and start fresh, seeded
  // with a handoff digest.
  rotateChat: (chatId: string, opts?: { carry: false }) =>
    request<{ ok: true }>(`/api/chats/${chatId}/rotate`, {
      method: 'POST',
      ...(opts ? { body: opts } : {}),
    }),
  // spec/06 § Finished chats — what is waiting and the last delivery (Settings → Manager).
  managerFinished: () => request<ManagerFinishedStatus>('/api/manager/finished'),
  // spec/06 § Bounded context — a special thread's current session, from the
  // server's chat index (Settings → Manager → Context).
  getChatSession: (chatId: string) =>
    request<{ session?: { messages: number; startedAt: number } | null }>(
      `/api/chats/${encodeURIComponent(chatId)}`,
    ),
  // spec/04 § Snooze — the goal "Snooze until complete" offers a chat with none. Sets nothing.
  draftGoal: (chatId: string) =>
    request<{ goal: string }>(`/api/chats/${chatId}/goal-draft`, { method: 'POST', body: {} }),
  // Set the chat's goals, or clear them with null (same route as web).
  setGoal: (chatId: string, goals: GoalSetInput | null) =>
    request<unknown>(`/api/chats/${chatId}/goal`, { method: 'POST', body: { goals } }),
  // spec/04 § Current status — the user did what the chat's patch_ask_human asked, or refused it.
  askDone: (chatId: string) =>
    request<unknown>(`/api/chats/${chatId}/ask-done`, { method: 'POST' }),
  askReject: (chatId: string) =>
    request<unknown>(`/api/chats/${chatId}/ask-reject`, { method: 'POST' }),
  // spec/02 § Task list — replace the chat's task list with `todos` (the WHOLE list).
  setTodos: (chatId: string, todos: TodoItem[]) =>
    request<unknown>(`/api/chats/${chatId}/todos`, { method: 'POST', body: { todos } }),
  // spec/09 § `patch_decide` — answer or dismiss an open decision card. 409 `decision_not_open` when it is settled.
  settleDecision: (chatId: string, decisionId: string, action: DecisionAction) =>
    request<unknown>(
      `/api/chats/${encodeURIComponent(chatId)}/decisions/${encodeURIComponent(decisionId)}`,
      { method: 'POST', body: action },
    ),
  // `/loop` — arm (or, with null, cancel) the chat's recurring self-wake.
  // `every` is a duration string or seconds; `at` is an ISO time for a one-shot wake.
  setLoop: (
    chatId: string,
    loop:
      | { message: string; every: string | number; notAfter?: string }
      | { message: string; at: string }
      | null,
  ) => request<unknown>(`/api/chats/${chatId}/loop`, { method: 'POST', body: { loop } }),
  // `/remind` — set (or clear, with null) the chat's reminder.
  setReminder: (chatId: string, reminder: string | null, every: ReminderEvery | null = null) =>
    request<unknown>(`/api/chats/${chatId}/reminder`, {
      method: 'POST',
      body: { reminder, every },
    }),
  // spec/15 § Side threads screen — pulls a side thread's own track (a side
  // branch's content is not broadcast live, spec/04 § Parallel branches).
  getChatHistory: (chatId: string, opts: { branchId: string }) =>
    request<{ events: Array<Record<string, unknown>>; nextFromSeq?: number }>(
      `/api/chats/${chatId}/history?branchId=${encodeURIComponent(opts.branchId)}`,
    ),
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
  // spec/15 § Chat detail — Delegate tool row: the pushed read-only
  // transcript screen. A subagent is never in the chat registry (spec/02 §
  // Native subagent dispatch), so this reads its history through the PARENT.
  // `since` returns only events with seq >= since, so a poll fetches the new
  // tail rather than the whole transcript.
  getDelegateHistory: (parentId: string, delegateId: string, since?: number) =>
    request<{ events: Array<Record<string, unknown>>; nextFromSeq?: number }>(
      `/api/chats/${parentId}/delegates/${delegateId}/history${
        since === undefined ? '' : `?since=${since}`
      }`,
    ),
  // POST /api/voice/token (spec/07, server voice/token.ts). Body is
  // `.strict {chatId, role, surfaceKind}` — the mobile surface is always
  // `mobile`. Sending only `{chatId}` 400s (the server requires role +
  // surfaceKind), which would mean a voice session NEVER opens. Returns the
  // raw `token` (echoed in the host audio-WSS session_start frame), the
  // `sessionId`, the relative `audioUrl` (`/audio/<sessionId>`), and expiry.
  voiceToken: (chatId: string, role: AudioSessionRole) =>
    request<{ token: string; sessionId: string; audioUrl: string; expiresAt: number }>(
      '/api/voice/token',
      {
        method: 'POST',
        body: { chatId, role, surfaceKind: 'mobile' },
      },
    ),
  /**
   * Upload a finished voice-note clip to `POST /api/voice/note` (spec/07 §
   * End-to-end voice transport). The server verifies the surface credential,
   * hands the m4a to the host (the Whisper owner) over the host link, and
   * on success injects the transcript as the chat's next user turn as a
   * `chat.input` with `source: { kind: 'voice-app', surfaceKind: 'mobile' }`,
   * returning `{ ok: true, transcript }`. Any non-2xx throws (NO FALLBACK —
   * the note is never silently dropped; the caller surfaces the error).
   */
  voiceNote: async (chatId: string, fileUri: string): Promise<{ ok: true; transcript: string }> => {
    const cred = loadCredential();
    const headers = new Headers();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const { body, contentType } = await multipartBody(
      { chatId },
      { field: 'audio', uri: fileUri, name: 'voice-note.m4a', mimeType: 'audio/m4a' },
    );
    headers.set('content-type', contentType);
    const res = await fetch(apiUrl('/api/voice/note'), {
      method: 'POST',
      headers,
      body: body as BodyInit,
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
      throw new ApiError(res.status, errorMessageFrom(parsed, res.status), parsed);
    }
    return parsed as { ok: true; transcript: string };
  },
  /**
   * Upload a dictated clip to `POST /api/voice/transcribe` (spec/07 § "Dictation
   * into the composer"). Same auth + host round-trip as `voiceNote`, but the
   * server does NOT inject any chat turn — it only transcribes. The caller
   * (Composer, via `lib/dictation.ts`) drops the returned text into its own
   * draft input. Any non-2xx throws (NO FALLBACK — a failed transcription is
   * never silently dropped).
   *
   * The clip is always a WAV built client-side from the native mic's PCM16
   * buffer (`lib/pcmWav.ts`) — the server's multipart parser auto-detects
   * `format: 'wav'` from the `.wav` extension / mimetype
   * (`packages/server/src/voice/note.ts`), so no server change was needed.
   */
  voiceTranscribe: async (
    fileUri: string,
    opts?: { engine?: 'whisper' },
  ): Promise<{ ok: true; transcript: string }> => {
    const cred = loadCredential();
    const headers = new Headers();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    // The phone recogniser's tidy-up asks for Whisper whatever the dictation engine.
    const { body, contentType } = await multipartBody(opts?.engine ? { engine: opts.engine } : {}, {
      field: 'audio',
      uri: fileUri,
      name: 'dictation.wav',
      mimeType: 'audio/wav',
    });
    headers.set('content-type', contentType);
    const res = await fetch(apiUrl('/api/voice/transcribe'), {
      method: 'POST',
      headers,
      body: body as BodyInit,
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
      throw new ApiError(res.status, errorMessageFrom(parsed, res.status), parsed);
    }
    return parsed as { ok: true; transcript: string };
  },
  /**
   * spec/07 § Dictation mode — ask whether the speaker has finished: the host
   * runs Smart Turn on the clip so far. Any non-2xx throws with its reason.
   */
  // POST /api/voice/direct/* — a direct call's cloud speech and its turns
  // (spec/07 § Direct calls). Rejects with the server’s refusal as an EngineError, which
  // the call strip shows after the engine's name.
  voiceDirect: async <T>(path: string, body: object): Promise<T> => {
    try {
      return await request<T>(path, { method: 'POST', body });
    } catch (e) {
      throw (e instanceof ApiError && engineErrorOf(e.body)) || e;
    }
  },
  // POST /api/voice/direct/speak with `stream` — the reply's audio as newline-delimited
  // JSON lines, yielded as they arrive. React Native's own fetch buffers the whole
  // answer, so this one is Expo's, which hands the body over as it comes.
  // Hanging up (`signal`) stops the engine.
  voiceDirectStream: async function* (
    path: string,
    body: object,
    signal: AbortSignal,
  ): AsyncGenerator<unknown> {
    const { fetch: streamFetch } = await import('expo/fetch');
    const headers = new Headers({ 'content-type': 'application/json' });
    const cred = loadCredential();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const res = await streamFetch(apiUrl(path), {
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
    if (!res.body) throw new Error('this phone cannot read a streamed answer');
    yield* ndjsonLines(res.body);
  },
  voiceTurnCheck: async (fileUri: string): Promise<{ ok: true; probability: number }> => {
    const cred = loadCredential();
    const headers = new Headers();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const { body, contentType } = await multipartBody(
      {},
      { field: 'audio', uri: fileUri, name: 'turn.wav', mimeType: 'audio/wav' },
    );
    headers.set('content-type', contentType);
    const res = await fetch(apiUrl('/api/voice/turn-check'), {
      method: 'POST',
      headers,
      body: body as BodyInit,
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
      throw new ApiError(res.status, errorMessageFrom(parsed, res.status), parsed);
    }
    return parsed as { ok: true; probability: number };
  },
  /**
   * spec/15 § Composer — upload one composer attachment (image or file) for a
   * chat to `POST /api/chats/:chatId/attachment`. The server stores the file,
   * hands a copy to the host (Claude reads it by path) and returns the ref +
   * inline URL. NO FALLBACK — a non-2xx throws.
   *
   * Step 3 of 3 (spec/14 & spec/15 § Composer → Attachments) — called at
   * ATTACH time now, not send time: the server registers the upload onto the
   * chat's composer draft as a side effect, fanning it out to every other
   * open surface.
   */
  uploadAttachment: (chatId: string, file: { uri: string; name: string; mimeType: string }) =>
    uploadMultipart(`/api/chats/${encodeURIComponent(chatId)}/attachment`, file),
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
  uploadNewChatDraftAttachment: (
    draftId: string,
    file: { uri: string; name: string; mimeType: string },
  ) => uploadMultipart(`/api/new-chat-drafts/${encodeURIComponent(draftId)}/attachment`, file),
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
  /** Report a caught crash to the server (`POST /api/client-crashes`). */
  reportCrash: (report: CrashReport) =>
    request<{ ok: true }>('/api/client-crashes', { method: 'POST', body: report }),
  pushRegister: (token: string, fresh = false, ringsNatively = false) =>
    request<unknown>('/api/auth/push/register', {
      method: 'POST',
      body: {
        token,
        platform: 'android-expo',
        ...(fresh ? { fresh } : {}),
        ...(ringsNatively ? { ringsNatively } : {}),
      },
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
  /** Drop this device's push token (the master Notifications switch is off). */
  pushUnregister: () => request<unknown>('/api/auth/push/register', { method: 'DELETE' }),
  // Approving a new device's sign-in (spec/10 § Surface linking).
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
  // Pairing: complete a QR-initiated pair using the nonce shown on an
  // already-linked surface. Server returns a fresh JWT for this device.
  // A fresh credential for this phone's expired one (spec/10 § Renewal),
  // proved with the device key it paired with. 403 is final: pair again.
  renewCredential: (body: { credential: string; at: number; signature: string }) =>
    // Not `request`: the renewal is what a 401 there would wait for.
    requestOnce<{ credential: string }>('/api/auth/renew', { method: 'POST', body }),
  // Bind this phone's live credential to its device key, so it renews when it
  // runs out (spec/10 § Renewal). Authenticated with the credential itself.
  registerDeviceKey: (body: { publicKey: string; at: number; signature: string }) =>
    request<{ credential: string }>('/api/auth/device-key', { method: 'POST', body }),
  pairComplete: (body: {
    nonce: string;
    devicePublicKey: string;
    clientType: 'surface-mobile' | 'surface-voice-app';
    deviceId: string;
    label: string;
  }) =>
    request<{ credential: string; accountId: string; surfaceId: string }>(
      '/api/auth/pair/complete',
      { method: 'POST', body },
    ),
  // Revoke a surface by id — another linked device, or this one when it
  // deactivates itself (spec/14 § This surface). Same call as web.
  revoke: (id: string) =>
    request<{ ok: true }>('/api/auth/revoke', { method: 'POST', body: { id } }),
  // spec/10 § Surface linking: a single-use surface-pairing nonce for the
  // "Link a device" QR another device scans.
  surfacePairStart: () =>
    request<{ nonce: string; expiresAt: number; uri?: string }>('/api/auth/pair/start', {
      method: 'POST',
    }),
  // spec/10 § Host registration: the single-use code a host installer redeems.
  hostPairStart: () =>
    request<{ nonce: string; expiresAt: number }>('/api/auth/daemon/pair/start', {
      method: 'POST',
    }),
  // What host builds the server has published (Add a host).
  hostManifest: () =>
    request<{ version: string; artifacts: { target: string }[] }>('/api/daemon/host-latest.json'),
  hostInstallCommand: (os: 'macos' | 'linux') =>
    request<{ os: string; version: string; targets: string[]; command: string }>(
      `/api/daemon/install-command?os=${encodeURIComponent(os)}`,
    ),
  /** Save the bearer token of a remote MCP server; write-only, shared by every host. */
  setMcpToken: (url: string, value: string) =>
    request<SharedState>('/api/mcp-token', { method: 'PUT', body: { url, value } }),
  clearMcpToken: (url: string) =>
    request<SharedState>(`/api/mcp-token?url=${encodeURIComponent(url)}`, { method: 'DELETE' }),
  listJobs: () => request<{ jobs: unknown[] }>('/api/jobs'),
  /** Every chat's webhook subscriptions: whose each is and what it listens on. */
  listWebhookSubscriptions: () =>
    request<{ subscriptions: import('@patch/wire/jobs').WebhookSubscriptionRow[] }>(
      '/api/webhook-subscriptions',
    ),
  /** The addresses webhook jobs listen on, each with how many jobs use it. */
  listAddresses: () =>
    request<{ addresses: import('@patch/wire/jobs').WebhookAddressView[] }>('/api/addresses'),
  // Webhooks as their own list (spec/08 § Addresses, § Request log, § Chat access); the same
  // calls as web's rest client.
  listWebhookGroups: () =>
    request<{ groups: import('@patch/wire/jobs').WebhookGroupView[] }>('/api/webhook-groups'),
  /** The log of one webhook, newest first; `filter` narrows it by an expression over each request. */
  webhookRequests: (
    address: string,
    q: { filter?: string; limit?: number; cursor?: string } = {},
  ) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined) params.set(k, String(v));
    const qs = params.toString();
    const base = `/api/addresses/${encodeURIComponent(address)}/requests`;
    return request<import('@patch/wire/jobs').WebhookRequestPage>(qs ? `${base}?${qs}` : base);
  },
  webhookRequest: (id: string) =>
    request<import('@patch/wire/jobs').WebhookRequest>(
      `/api/webhook-requests/${encodeURIComponent(id)}`,
    ),
  rotateWebhookSecret: (id: string, keepOldFor: import('@patch/wire/jobs').KeepOldFor) =>
    request<{ address: import('@patch/wire/jobs').WebhookAddressView; secret: string }>(
      `/api/addresses/${encodeURIComponent(id)}/rotate-secret`,
      { method: 'POST', body: { keepOldFor } },
    ),
  endPreviousWebhookSecret: (id: string) =>
    request<unknown>(`/api/addresses/${encodeURIComponent(id)}/end-previous-secret`, {
      method: 'POST',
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
  getJob: (id: string) => request<unknown>(`/api/jobs/${id}`),
  // The enabled scheduled jobs that re-prompt a chat, with their next fire.
  chatJobTicks: (chatId: string) =>
    request<{ jobs: import('@patch/wire/jobs').ChatJobTick[] }>(
      `/api/chats/${encodeURIComponent(chatId)}/jobs`,
    ),
  // Create / update / delete jobs. Bodies are shaped by src/lib/jobEditor
  // (JobCreateBody / JobPatchBody from @patch/wire/jobs) — mirrors the web
  // editor's api.createJob / api.patchJob / api.deleteJob.
  createJob: (body: unknown) => request<unknown>('/api/jobs', { method: 'POST', body }),
  patchJob: (id: string, body: unknown) =>
    request<unknown>(`/api/jobs/${id}`, { method: 'PATCH', body }),
  deleteJob: (id: string) => request<unknown>(`/api/jobs/${id}`, { method: 'DELETE' }),
  enableJob: (id: string) => request<unknown>(`/api/jobs/${id}/enable`, { method: 'POST' }),
  disableJob: (id: string) => request<unknown>(`/api/jobs/${id}/disable`, { method: 'POST' }),
  // POST /api/jobs/:id/run (spec/08 ## Manual run) — fires the job's action
  // once, immediately, outside its normal trigger. Mirrors web's api.runJob.
  runJob: (id: string) =>
    request<{ status: 'sent' | 'buffered' | 'queued'; fireId: string }>(`/api/jobs/${id}/run`, {
      method: 'POST',
    }),
  // Host-owned folder list for cold-start (spec/04 § Folders). The host
  // publishes its registry over the WS (`folders.list` / `folders.updated`);
  // this serves the current list to a surface that connected before/without a
  // live socket. The new-chat + job-editor pickers read it via folderStore.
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
  // Host files (spec/03 § Host files, spec/15 § Host files and terminal): a
  // host's filesystem by ABSOLUTE path, with no chat in between. No `path`
  // lists the host user's home, and the answer says where that is.
  hostFilesList: (hostId: string, path?: string) =>
    request<{ path: string; parent: string | null; entries: HostFileEntry[] }>(
      `/api/hosts/${encodeURIComponent(hostId)}/files${
        path ? `?path=${encodeURIComponent(path)}` : ''
      }`,
    ),
  hostFileRead: (hostId: string, path: string) =>
    request<{ path: string; content: string; size: number; version: string }>(
      `/api/hosts/${encodeURIComponent(hostId)}/files/content?path=${encodeURIComponent(path)}`,
    ),
  // Saves only over the version it was opened at: a file changed on disk since
  // is a 409 `conflict`, and nothing is written.
  hostFileWrite: (hostId: string, body: { path: string; content: string; baseVersion: string }) =>
    request<{ path: string; size: number; version: string }>(
      `/api/hosts/${encodeURIComponent(hostId)}/files/content`,
      { method: 'PUT', body },
    ),
  // Chat folder files (spec/14 § File browser): the folder a chat is pinned to,
  // by path relative to it ('' lists the folder itself). Writing goes over the
  // socket (`file.write`), not here — the server has no HTTP write.
  chatFilesList: (chatId: string, path = '') =>
    request<{
      path: string;
      entries: Array<{ name: string; type: 'file' | 'dir'; dirty?: boolean }>;
    }>(`/api/chats/${encodeURIComponent(chatId)}/files?path=${encodeURIComponent(path)}`),
  chatFileRead: (chatId: string, path: string) =>
    request<{ path: string; content: string; size: number }>(
      `/api/chats/${encodeURIComponent(chatId)}/files?path=${encodeURIComponent(path)}&content=1`,
    ),
  // Document editor (spec/14 § Document editor): mode, suggestions, threads and
  // versions of one `.md`. Every change is one `docAction`, and the host's
  // answer is the updated view.
  getDoc: (chatId: string, path: string) =>
    request<DocView>(
      `/api/chats/${encodeURIComponent(chatId)}/doc?path=${encodeURIComponent(path)}`,
    ),
  docAction: (chatId: string, path: string, action: DocAction) =>
    request<DocView>(`/api/chats/${encodeURIComponent(chatId)}/doc/action`, {
      method: 'POST',
      body: { path, action },
    }),
  // Opening a `.docx` converts it to the `.md` the editor opens; `warnings`
  // names whatever the conversion could not carry over.
  convertDocx: (chatId: string, path: string) =>
    request<{ mdPath: string; warnings: string[]; reused: boolean }>(
      `/api/chats/${encodeURIComponent(chatId)}/doc/convert`,
      { method: 'POST', body: { path } },
    ),
  // The export's bytes as base64 (the phone writes them to a file), with the
  // name the host gave it and any images it could not embed.
  exportDoc: async (
    chatId: string,
    path: string,
    format: 'docx' | 'pdf' | 'md',
  ): Promise<{ base64: string; filename: string; warnings: string[] }> => {
    const headers = new Headers({ 'content-type': 'application/json' });
    const cred = loadCredential();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const res = await fetch(apiUrl(`/api/chats/${encodeURIComponent(chatId)}/doc/export`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ path, format }),
    });
    if (!res.ok) {
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // A non-JSON body is reported as the text it is.
      }
      throw new ApiError(res.status, errorMessageFrom(parsed, res.status), parsed);
    }
    const exported = res.headers.get('x-patch-doc-path');
    if (exported === null) throw new Error('export: the host named no file');
    const warnings = JSON.parse(res.headers.get('x-patch-doc-warnings') ?? '[]') as string[];
    return {
      base64: bytesToBase64(new Uint8Array(await res.arrayBuffer())),
      filename: exported.split('/').pop() ?? exported,
      warnings,
    };
  },
  // Read aloud: the chat's host speaks `text` with its AI voice; the WAV clip
  // comes back as base64 for the phone to write to a file and play.
  ttsClip: async (chatId: string, text: string): Promise<string> => {
    const headers = new Headers({ 'content-type': 'application/json' });
    const cred = loadCredential();
    if (cred) headers.set('authorization', `Bearer ${cred}`);
    const res = await fetch(apiUrl(`/api/chats/${encodeURIComponent(chatId)}/tts`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      const body = await res.text();
      let parsed: unknown = body;
      try {
        parsed = JSON.parse(body);
      } catch {
        // A non-JSON body is reported as the text it is.
      }
      throw new ApiError(res.status, errorMessageFrom(parsed, res.status), parsed);
    }
    return bytesToBase64(new Uint8Array(await res.arrayBuffer()));
  },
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
    body: { token?: string; apiKey?: string; label?: string },
  ) => request<SharedState>(`/api/accounts/${backendId}`, { method: 'POST', body }),
  /** Add a Claude on Amazon Bedrock account; its host checks the profile first (spec/10 § Signing in). */
  addBedrockAccount: (bedrock: BedrockAccountFields & { label: string; auto: boolean }) =>
    request<SharedState>('/api/accounts/claude-code', { method: 'POST', body: { bedrock } }),
  /** Start a Claude sign-in; the server keeps the secret (spec/10 § Signing in). */
  claudeSignInStart: () =>
    request<{ signInId: string; url: string }>('/api/accounts/claude-code/signin', {
      method: 'POST',
    }),
  claudeSignInComplete: (body: {
    signInId: string;
    code: string;
    label?: string;
    accountId?: string;
  }) => request<SharedState>('/api/accounts/claude-code/signin/complete', { method: 'POST', body }),
  /** Start a ChatGPT device sign-in; the server holds the code. */
  chatgptSignInStart: (body: { accountId?: string; label?: string } = {}) =>
    request<ChatGPTSignInStarted>('/api/accounts/codex/signin', { method: 'POST', body }),
  chatgptSignInStatus: (signInId: string) =>
    request<ChatGPTSignInStatus>(`/api/accounts/codex/signin/${encodeURIComponent(signInId)}`),
  chatgptSignInCancel: (signInId: string) =>
    request<{ ok: true }>(`/api/accounts/codex/signin/${encodeURIComponent(signInId)}`, {
      method: 'DELETE',
    }),
  updateAccount: (
    backendId: SharedBackendId,
    accountId: string,
    /** `auto` on any account; the Bedrock fields on a Bedrock one. */
    body: { token?: string; label?: string; auto?: boolean } & Partial<BedrockAccountFields>,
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
  // Skills available in a folder's `.claude/skills` (job-editor Skill picker
  // and its Edit link, the composer's `/` menu and skill chips). `paths`
  // names the absolute file each skill is defined in, keyed by name; absent
  // when the host doesn't report it, in which case nothing may link to a
  // skill's source (spec/01 § GET /api/skills). `descriptions`/`frontmatter`
  // are the same per-skill data web reads for its preview panel — optional so
  // an older host that answers without them still reads as "none" rather than
  // throwing (spec/15 § Skill autocomplete).
  // PER HOST, same as `models` below: skills are per-host, so the caller
  // must say which — omitting it let the request fall through to "whichever
  // host last attached" and come back missing a skill real on the caller's
  // actual host.
  skills: (folder: string, hostId: string) =>
    request<{
      skills: string[];
      paths?: Record<string, string>;
      descriptions?: Record<string, string>;
      frontmatter?: Record<string, Record<string, string>>;
    }>(`/api/skills?folder=${encodeURIComponent(folder)}&hostId=${encodeURIComponent(hostId)}`),
  // The models a chat can run on (job-editor Model picker, spec/15 § Job
  // editor). PER HOST (spec/02 § Model catalogue) — the endpoint rejects a
  // call naming no host — and live, never a constant: a hand-kept list here
  // would go stale the next time Anthropic ships a model.
  models: (hostId: string) =>
    request<{ models: Array<{ id: string; label: string }>; fetchedAt?: string }>(
      `/api/models?hostId=${encodeURIComponent(hostId)}`,
    ),
  // spec/15 § Batch view — one account-wide batch, held server-side (same
  // routes as web).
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
};

/** spec/15 § Batch view — the check-in choice `Batch` offers. */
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
