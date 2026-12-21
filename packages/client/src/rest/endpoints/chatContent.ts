import type {
  BackgroundTaskStat,
  ChatJudgeRulingEvent,
  ContextManifest,
  DocAction,
  DocView,
} from '@patch/wire';
import { request, requestResponse } from '../request.js';

/** What a chat's agent was handed: the capture in force, every capture, and the goal judge's rulings. */
export interface ChatContextAnswer {
  chatId: string;
  context: { seq: number; hash: string; manifest: ContextManifest } | null;
  captures: { seq: number; hash: string; capturedAt: number }[];
  judgeRulings: Omit<ChatJudgeRulingEvent, 'type'>[];
}

export const chatContentApi = {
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
  // spec/14 § Side threads panel — pulls a side thread's own track (a side
  // branch's content is not broadcast live, spec/04 § Parallel branches).
  getChatHistory: (chatId: string, opts: { branchId: string }) =>
    request<{ events: Array<Record<string, unknown>>; nextFromSeq?: number }>(
      `/api/chats/${encodeURIComponent(chatId)}/history?branchId=${encodeURIComponent(opts.branchId)}`,
    ),
  // spec/14 § Main chat panel — Delegate tool row: the parent tool row's
  // "Open transcript" action. A subagent is never in the chat registry
  // (spec/02 § Native subagent dispatch), so this reads its history through
  // the PARENT instead of the ordinary /api/chats/:id/history route.
  // `since` returns only events with seq >= since, so a poll fetches the new
  // tail rather than the whole transcript.
  getDelegateHistory: (parentId: string, delegateId: string, since?: number) =>
    request<{ events: Array<Record<string, unknown>>; nextFromSeq?: number }>(
      `/api/chats/${encodeURIComponent(parentId)}/delegates/${encodeURIComponent(delegateId)}/history${
        since === undefined ? '' : `?since=${since}`
      }`,
    ),
  // GET /api/chats/:id/context — what the chat's agent was handed, at `atSeq` or now.
  chatContext: (chatId: string, atSeq?: number) =>
    request<ChatContextAnswer>(
      `/api/chats/${encodeURIComponent(chatId)}/context${atSeq === undefined ? '' : `?atSeq=${atSeq}`}`,
    ),
  /** The text behind one item of a capture, relayed from the chat's host. */
  chatContextText: async (chatId: string, sha: string): Promise<string> =>
    (
      await requestResponse(
        `/api/chats/${encodeURIComponent(chatId)}/context/blob/${encodeURIComponent(sha)}`,
      )
    ).text(),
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
    }>(`/api/chats/${encodeURIComponent(chatId)}/files?recursive=1&maxEntries=${maxEntries}`),
  getFileContent: (chatId: string, path: string) =>
    request<{ path: string; content: string; size: number }>(
      `/api/chats/${encodeURIComponent(chatId)}/files?path=${encodeURIComponent(path)}&content=1`,
    ),
  // The file browser's create / rename / delete (spec/14 § File browser). One
  // call per operation, and it is awaited: these destroy or move real files, so
  // the tree is only refreshed once the host says what happened. A rejection
  // throws with the host's own reason.
  fileOp: (
    chatId: string,
    body: { op: 'create' | 'create_dir' | 'delete' | 'rename'; path: string; to?: string },
  ) =>
    request<{ path: string }>(`/api/chats/${encodeURIComponent(chatId)}/files`, {
      method: 'POST',
      body,
    }),
  // G3: git HEAD blob for "view diff vs HEAD". Untracked files → empty content.
  getFileContentAtHead: (chatId: string, path: string) =>
    request<{ path: string; content: string; size: number }>(
      `/api/chats/${encodeURIComponent(chatId)}/files?path=${encodeURIComponent(path)}&content=1&ref=head`,
    ),
  /** The raw bytes of a file (images, PDF) for a preview: a plain `<img src>` cannot carry the credential. */
  getFileRawBlob: async (chatId: string, path: string): Promise<Blob> =>
    (
      await requestResponse(
        `/api/chats/${encodeURIComponent(chatId)}/files/raw?path=${encodeURIComponent(path)}`,
      )
    ).blob(),
  // spec/14 § Document editor, step 2 of 3 — mode, suggestions, threads,
  // versions for one `.md` file.
  getDoc: (chatId: string, path: string) =>
    request<DocView>(
      `/api/chats/${encodeURIComponent(chatId)}/doc?path=${encodeURIComponent(path)}`,
    ),
  // Every mode switch, accept/reject (one or all), comment/reply/resolve and
  // restore goes through this one call — the host returns the updated view
  // so the caller never needs a second fetch to see what it just did.
  docAction: (chatId: string, path: string, action: DocAction) =>
    request<DocView>(`/api/chats/${encodeURIComponent(chatId)}/doc/action`, {
      method: 'POST',
      body: { path, action },
    }),
  // spec/14 § Document editor, step 3 of 3 — opening a `.docx` converts it to
  // the `.md` the editor actually opens. `warnings` names anything the
  // conversion couldn't carry over, for the open-time banner.
  convertDocx: (chatId: string, path: string) =>
    request<{ mdPath: string; warnings: string[]; reused: boolean }>(
      `/api/chats/${encodeURIComponent(chatId)}/doc/convert`,
      { method: 'POST', body: { path } },
    ),
  /** The document as `docx`, `pdf` or `md`: its bytes and the name and warnings the host sent. The host also writes the file beside the `.md`. */
  exportDoc: async (
    chatId: string,
    path: string,
    format: 'docx' | 'pdf' | 'md',
  ): Promise<{ bytes: ArrayBuffer; filename: string; warnings: string[] }> => {
    const res = await requestResponse(`/api/chats/${encodeURIComponent(chatId)}/doc/export`, {
      method: 'POST',
      body: { path, format },
    });
    const exported = res.headers.get('x-patch-doc-path');
    if (exported === null) throw new Error('export: the host named no file');
    return {
      bytes: await res.arrayBuffer(),
      filename: exported.slice(exported.lastIndexOf('/') + 1),
      warnings: JSON.parse(res.headers.get('x-patch-doc-warnings') ?? '[]') as string[],
    };
  },
  // What this chat's running background tasks are costing its host (spec/14
  // § Main chat panel — Background task bar). NO FALLBACK: `stats` carries an
  // entry only for a task the host could actually measure, so an id that comes
  // back missing renders nothing rather than a zero.
  backgroundTaskStats: (chatId: string, taskIds: string[]) =>
    request<{ stats: BackgroundTaskStat[] }>(
      `/api/chats/${encodeURIComponent(chatId)}/background-task-stats?taskIds=${encodeURIComponent(taskIds.join(','))}`,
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
      `/api/chats/${encodeURIComponent(chatId)}/delegates/${encodeURIComponent(delegateId)}/${action}`,
      { method: 'POST' },
    ),
  // Change how often a running task's owning agent is checked in with. The
  // next check-in is one new interval from now.
  watchCheckIn: (chatId: string, taskId: string, checkInSec: number) =>
    request<{ updated: boolean }>(
      `/api/chats/${encodeURIComponent(chatId)}/watch/${encodeURIComponent(taskId)}/check-in`,
      { method: 'POST', body: JSON.stringify({ checkInSec }) },
    ),
  // Last lines of a task's combined stdout+stderr, for the detail sheet's log.
  watchOutput: (chatId: string, taskId: string, tail = 200) =>
    request<{ output: string }>(
      `/api/chats/${encodeURIComponent(chatId)}/watch/${encodeURIComponent(taskId)}/output?tail=${tail}`,
    ),
  // Chat folder files (spec/14 § File browser): the folder a chat is pinned to,
  // by path relative to it ('' lists the folder itself). Writing goes over the
  // socket (`file.write`), not here — the server has no HTTP write.
  chatFilesList: (chatId: string, path = '') =>
    request<{
      path: string;
      entries: Array<{ name: string; type: 'file' | 'dir'; dirty?: boolean }>;
    }>(`/api/chats/${encodeURIComponent(chatId)}/files?path=${encodeURIComponent(path)}`),
};
