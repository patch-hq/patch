import {
  type ManagerFinishedStatus,
  type MemoryDetail,
  type MemoryList,
  type PromptOverridesPatch,
  type ScreenMode,
  type ScreenUseStatus,
  type SharedSettings,
} from '@patch/wire';
import { type SpeechEngineReport } from '@patch/wire/direct-call';
import {
  type ProblemReportInfo,
  type ProblemReportLog,
  type ProblemReportLogRequest,
} from '@patch/wire/problem-report';
import type { SharedState } from './types.js';
import { request } from '../request.js';

/**
 * The shared settings (spec/01 § Settings): held on the server, sent to every
 * host, and the same on every surface.
 */
export type AccountPreferences = SharedSettings;

/** A write to the shared settings: `promptOverrides` is a merge by id, `null` deletes one. */
export type PreferencesPatch = Omit<Partial<AccountPreferences>, 'promptOverrides'> & {
  promptOverrides?: PromptOverridesPatch;
};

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

export interface WebBotAuthStatus {
  ready: boolean;
  issue: string | null;
  origin: string;
  agentUrl: string;
  directoryUrl: string;
  keyId: string;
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

export interface FiledIssue {
  number: number;
  url: string;
  title: string | null;
  count: number;
  at: number | null;
}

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
  fwVersion?: string;
  isCurrent: boolean;
  /** What it last reported it can run for a direct call; absent: never reported (spec/05 § Speech engines). */
  speechEngines?: SpeechEngineReport;
  presence?: {
    state: 'active' | 'idle' | 'away' | 'not-reporting';
    idleMs?: number;
    away?: 'locked' | 'asleep';
  };
}

/** GET /api/settings. */
export interface SettingsResponse {
  account: { accountId: string; userPublicKey: string; createdAt: number } | null;
  devices: LinkedDevice[];
  push: { tokenCount: number };
  daemon: { registered: boolean; status: 'online' | 'offline'; lastConnectedAt: number | null };
  projectFolders: string[];
  preferences: AccountPreferences;
  /** Secrets as source and last four only, and each host's applied version. */
  shared?: Omit<SharedState, 'settings'>;
}

export const settingsApi = {
  issueReporting: () => request<IssueReportingStatus>('/api/issue-reporting'),
  setIssueReporting: (enabled: boolean) =>
    request<IssueReportingStatus>('/api/issue-reporting', { method: 'PUT', body: { enabled } }),
  webBotAuthStatus: () => request<WebBotAuthStatus>('/api/web-bot-auth'),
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
  // spec/06 § Session rotation — manual trigger for a reserved special
  // thread: retire its Claude session and start fresh, seeded with a handoff
  // digest. Refused server-side for anything that isn't Manager.
  // `{carry: false}` is Clear (spec/06 § Bounded context): a fresh session with nothing carried.
  // Finished chats → the Manager: what is waiting and the last delivery (spec/06 § Finished chats).
  getManagerFinished: () => request<ManagerFinishedStatus>('/api/manager/finished'),
  /** Report a problem (spec/21): what a report can include. */
  problemReport: () => request<ProblemReportInfo>('/api/problem-report'),
  /** One log for a report, windowed and scrubbed exactly as it will be sent. */
  problemReportLog: (body: ProblemReportLogRequest) =>
    request<ProblemReportLog>('/api/problem-report/log', { method: 'POST', body }),
  /** The account's settings page payload: devices, push, hosts and the shared settings. */
  settings: (signal?: AbortSignal) =>
    request<SettingsResponse>('/api/settings', signal ? { signal } : {}),
  // PATCH /api/settings — write the account-wide preferences. Partial body.
  setPreferences: (patch: PreferencesPatch) =>
    request<{ preferences: AccountPreferences }>('/api/settings', {
      method: 'PATCH',
      body: patch,
    }),
  // spec/01 § Settings — every write below is committed on the server and
  // answered with the committed shared state; hosts get it from the snapshot.
  sharedSettings: () => request<SharedState>('/api/settings/shared'),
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
};
