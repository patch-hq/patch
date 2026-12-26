// The host file service (spec/03 § Files): a host's files by absolute path, no chat in between.

import type { HostFileChange, HostFilePlace, HostFilesEntry } from '@patch/wire';
import { ApiError, request, requestResponse } from '../request.js';

export interface HostFileList {
  path: string;
  parent: string | null;
  entries: HostFilesEntry[];
}

export interface HostFileContent {
  path: string;
  content: string;
  size: number;
  version: string;
}

export interface HostFileHead {
  path: string;
  hasBaseline: boolean;
  content?: string;
  version?: string;
}

export interface HostFileStatus {
  path: string;
  repo: boolean;
  changed?: string[];
  truncated?: boolean;
}

const base = (hostId: string): string => `/api/hosts/${encodeURIComponent(hostId)}`;
const at = (url: string, path: string): string => `${url}?path=${encodeURIComponent(path)}`;

export const filesApi = {
  /** No `path` lists the host user's home; the answer says where that is. */
  hostFilesList: (hostId: string, path?: string) =>
    request<HostFileList>(path ? at(`${base(hostId)}/files`, path) : `${base(hostId)}/files`),
  hostFileRead: (hostId: string, path: string) =>
    request<HostFileContent>(at(`${base(hostId)}/files/content`, path)),
  /** Saves only over the version it was opened at: a file changed on disk since is a 409 `conflict`. */
  hostFileWrite: (
    hostId: string,
    body: { path: string; content: string; baseVersion: string },
    opts: { keepalive?: boolean } = {},
  ) =>
    request<{ path: string; size: number; version: string }>(`${base(hostId)}/files/content`, {
      method: 'PUT',
      body,
      ...(opts.keepalive ? { keepalive: true } : {}),
    }),
  hostFileCreate: (hostId: string, path: string) =>
    request<{ path: string }>(`${base(hostId)}/files/create`, { method: 'POST', body: { path } }),
  hostFileMkdir: (hostId: string, path: string) =>
    request<{ path: string }>(`${base(hostId)}/files/mkdir`, { method: 'POST', body: { path } }),
  /** Sent again after a drop it may find the rename already made: the source gone and the new name there is the rename done. */
  hostFileRename: async (hostId: string, path: string, to: string): Promise<{ path: string }> => {
    try {
      return await request<{ path: string }>(`${base(hostId)}/files/rename`, {
        method: 'POST',
        body: { path, to },
        repeatable: true,
      });
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 404) throw e;
      const cut = Math.max(to.lastIndexOf('/'), to.lastIndexOf('\\'));
      const { entries } = await request<HostFileList>(
        at(`${base(hostId)}/files`, cut <= 0 ? '/' : to.slice(0, cut)),
      );
      if (entries.some((entry) => entry.name === to.slice(cut + 1))) return { path: to };
      throw e;
    }
  },
  /** Sent again after a drop it may find the file already gone, which is what was asked. */
  hostFileDelete: async (hostId: string, path: string): Promise<{ path: string }> => {
    try {
      return await request<{ path: string }>(`${base(hostId)}/files/delete`, {
        method: 'POST',
        body: { path },
        repeatable: true,
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return { path };
      throw e;
    }
  },
  /** An image or PDF's bytes (the route refuses other types); the credential rides the request, so a surface cannot point `<img>` at the URL. */
  hostFileRaw: async (hostId: string, path: string): Promise<Blob> =>
    (await requestResponse(at(`${base(hostId)}/files/raw`, path))).blob(),
  /** The path's content at git HEAD; `hasBaseline` is false outside a repository or when HEAD lacks it. */
  hostFileHead: (hostId: string, path: string) =>
    request<HostFileHead>(at(`${base(hostId)}/files/head`, path)),
  /** The paths under `path` that differ from HEAD. */
  hostFileStatus: (hostId: string, path: string) =>
    request<HostFileStatus>(at(`${base(hostId)}/files/status`, path)),
  hostFilePlaces: (hostId: string) =>
    request<{ home: string; places: HostFilePlace[] }>(`${base(hostId)}/files/places`),
  /** The paths agents last edited, newest first. */
  hostFileRecent: (hostId: string) =>
    request<{ changes: HostFileChange[] }>(`${base(hostId)}/files/recent`),
};
