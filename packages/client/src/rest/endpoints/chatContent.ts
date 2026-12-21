import type { BackgroundTaskStat, ChatJudgeRulingEvent, ContextManifest } from '@patch/wire';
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
};
