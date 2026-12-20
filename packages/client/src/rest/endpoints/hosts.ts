import {
  assertVersionReport,
  type AuthOkHost,
  type ServerInfo,
  type ServerMovePreflight,
  type ServerMoveRecord,
} from '@patch/wire';
import { request } from '../request.js';

/** One row of a host directory listing (spec/03 § Host files). */
export interface HostFileEntry {
  name: string;
  /** A symlink is listed as what it points at; a dangling one is `other`. */
  type: 'file' | 'dir' | 'other';
  size?: number;
}

export interface HostJoinStart {
  code: string;
  expiresAt: number;
  via: 'public' | 'relay';
  command: string;
}

export interface HostJoinStatus {
  stage: HostJoinStage;
  bytes?: number;
  total?: number;
  hostId?: string;
  name?: string;
  message?: string;
  expiresAt: number;
}

export type HostJoinStage =
  | 'waiting'
  | 'connected'
  | 'download'
  | 'start'
  | 'done'
  | 'failed'
  | 'expired';

export const hostsApi = {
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
  // Remove a host from the account (Settings → Hosts → "Remove this host").
  // Revokes its credential so it cannot reconnect without pairing again. Every
  // connected surface (this one included) is also sent `host.removed
  // {hostId}` and should drop the host from its list; the answer carries the
  // remaining roster. 404 `unknown_host` for an id the account does not hold.
  removeHost: (hostId: string) =>
    request<{ ok: true; hosts: AuthOkHost[] }>(`/api/hosts/${encodeURIComponent(hostId)}`, {
      method: 'DELETE',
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
  // spec/14 `/settings` add-daemon QR: mint a genuine, single-use,
  // server-issued daemon-registration nonce for the QR the host scans.
  hostPairStart: () =>
    request<{ nonce: string; expiresAt: number }>('/api/auth/daemon/pair/start', {
      method: 'POST',
    }),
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
  // What host builds the server has published (Add a host).
  hostManifest: () =>
    request<{ version: string; artifacts: { target: string }[] }>('/api/daemon/host-latest.json'),
  hostInstallCommand: (os: 'macos' | 'linux') =>
    request<{ os: string; version: string; targets: string[]; command: string }>(
      `/api/daemon/install-command?os=${encodeURIComponent(os)}`,
    ),
};
