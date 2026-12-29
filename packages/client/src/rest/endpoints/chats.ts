import {
  CHAT_SEARCH_MAX_LIMIT,
  type ArchiveCancelled,
  type BulkRequest,
  type BulkResponse,
  type ChatQueryRequest,
  type ChatQueryResponse,
  type ChatSearchFilter,
  type ChatSearchResponse,
  type DecisionAction,
  type GoalSetInput,
  type PermissionMode,
  type ReminderEvery,
  type TodoItem,
  type ChatSummaryRow,
  type SortOrder,
} from '@patch/wire';
import { request } from '../request.js';

/** A server-drafted linked chat (spec/04 § Provider switches): a new-chat draft naming the chat it continues. */
export type LinkedChatDraft = import('@patch/wire').NewChatDraftBody & {
  continuedFrom: string;
  updatedAt: number;
};

export const chatsApi = {
  createChat: (
    body: {
      /** The host to run on: the same folder string on two hosts is two different directories (spec/04 § Spawn). */
      hostId: string;
      folder: string;
      prompt?: string;
      name?: string;
      /** A repeat spawn naming it is answered with the chat it made. */
      localId?: string;
      /** From the named host's catalogue; omitted, the chat takes that host's last-used model. */
      model?: string;
      permissionMode?: PermissionMode;
      /** The shared account the chat's turns start on (spec/10 — preferred account). */
      preferredAccountId?: string;
      /** The chat this one continues, when the draft was a linked chat's (spec/04 § Provider switches). */
      continuedFrom?: string;
      /** The id the device chose for the chat, so a spawn sent again does not make a second chat. */
      chatId?: string;
    },
    signal?: AbortSignal,
  ) =>
    request<{ chatId: string; folder: string; status: 'pending' }>('/api/chats', {
      method: 'POST',
      repeatable: true,
      body,
      signal,
    }),
  // Recoverable soft-delete (spec/04 § Lifecycle): the chat moves to the
  // sidebar's Deleted section and can be restored. NOT a hard removal.
  deleteChat: (chatId: string, signal?: AbortSignal) =>
    request<{ ok: true }>(`/api/chats/${encodeURIComponent(chatId)}`, { method: 'DELETE', signal }),
  restoreChat: (chatId: string, signal?: AbortSignal) =>
    request<{ ok: true }>(`/api/chats/${encodeURIComponent(chatId)}/restore`, {
      method: 'POST',
      repeatable: true,
      signal,
    }),
  /** The active roster; `snoozed: 'include'` also carries snoozed chats, for a surface that draws them in their own section. */
  listChats: (opts: { snoozed?: 'include' } = {}) =>
    request<{ chats: ChatSummaryRow[] }>(`/api/chats${opts.snoozed ? '?snoozed=include' : ''}`),
  // Global chat search (spec/03 § Chat search): names and full transcript text
  // across every chat. The caller trims and enforces CHAT_SEARCH_MIN_QUERY first —
  // the server answers a shorter query with 400. One page of hits in the order asked for; no paging.
  searchChats: (
    q: string,
    opts: { exclude: readonly ChatSearchFilter[]; sort: SortOrder; signal: AbortSignal },
  ) => {
    const params = new URLSearchParams({
      q,
      limit: String(CHAT_SEARCH_MAX_LIMIT),
      sort: opts.sort.by,
      dir: opts.sort.dir,
    });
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
  getChat: (chatId: string) => request<ChatSummaryRow>(`/api/chats/${encodeURIComponent(chatId)}`),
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
    }>('/api/chats/counts'),
  // spec/04 § Provider switches — draft a new chat linked to this one: on
  // another model (a provider switch), or as it is (its session is gone). The
  // server answers with the new-chat draft, first message drafted, for the
  // user to read, edit and send.
  continueChat: (chatId: string, body: { model?: string } = {}) =>
    request<{ draft: LinkedChatDraft }>(`/api/chats/${encodeURIComponent(chatId)}/continue`, {
      method: 'POST',
      body,
    }),
  // spec/04 § Moving to another host — the same linked-chat draft, on another
  // host or folder. Nothing is copied; every refusal is an ApiError naming why.
  moveChat: (chatId: string, hostId: string, folder: string) =>
    request<{ draft: LinkedChatDraft }>(`/api/chats/${encodeURIComponent(chatId)}/move`, {
      method: 'POST',
      body: { hostId, folder },
    }),
  // spec/04 § Chat query — one page of the chats a query selects; `limit: 0` is the count.
  queryChats: (req: ChatQueryRequest, signal?: AbortSignal) =>
    request<ChatQueryResponse<ChatSummaryRow>>('/api/chats/query', {
      method: 'POST',
      repeatable: true,
      body: req,
      ...(signal !== undefined ? { signal } : {}),
    }),
  // spec/04 § Bulk actions — a refused `expectedTotal` is an ApiError 409 whose body carries the current `total`.
  bulkChats: (req: BulkRequest) =>
    request<BulkResponse>('/api/chats/bulk', { method: 'POST', repeatable: true, body: req }),
  // spec/05 § Chat status — the server reads to its own newest agent message; the caller sends no seq.
  readChats: (ids: string[], signal?: AbortSignal) =>
    request<BulkResponse>('/api/chats/read', {
      method: 'POST',
      repeatable: true,
      body: { target: { ids } },
      signal,
    }),
  unreadChats: (ids: string[]) =>
    request<BulkResponse>('/api/chats/unread', {
      method: 'POST',
      repeatable: true,
      body: { target: { ids } },
    }),
  archiveChat: (chatId: string, archived: boolean, signal?: AbortSignal) =>
    request<{ ok: true; cancelled?: ArchiveCancelled }>(
      `/api/chats/${encodeURIComponent(chatId)}/archive`,
      {
        method: 'POST',
        repeatable: true,
        body: { archived },
        signal,
      },
    ),
  // spec/06 § Disabled — the special-thread "off" switch archive is refused for.
  disableChat: (chatId: string, disabled: boolean) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/disable`, {
      method: 'POST',
      repeatable: true,
      body: { disabled },
    }),
  rotateChat: (chatId: string, opts?: { carry: false }) =>
    request<{ ok: true }>(`/api/chats/${encodeURIComponent(chatId)}/rotate`, {
      method: 'POST',
      ...(opts ? { body: opts } : {}),
    }),
  // spec/04 § Snooze — `snoozedUntil` is an ABSOLUTE ms epoch (the preset is
  // resolved here so a slow request can't drift the wake time); null unsnoozes.
  // `setId` names the user action — a project snooze sends one id for every
  // chat — so the host can clear the Back state of the whole set at once.
  snoozeChat: (chatId: string, snoozedUntil: number | null, setId?: string, signal?: AbortSignal) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/snooze`, {
      method: 'POST',
      repeatable: true,
      signal,
      body: setId === undefined ? { snoozedUntil } : { snoozedUntil, setId },
    }),
  // spec/04 § Snooze → Back — the chat was opened; the host clears its whole set.
  clearSnoozeBack: (chatId: string) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/snooze/back-clear`, {
      method: 'POST',
      repeatable: true,
    }),
  // spec/04 § Hidden — `hidden: false` is Show: the chat moves into the active
  // list without anything being sent to it.
  hideChat: (chatId: string, hidden: boolean, signal?: AbortSignal) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/hide`, {
      method: 'POST',
      repeatable: true,
      signal,
      body: { hidden },
    }),
  // spec/04 § Folder trust: a person trusts the chat's folder.
  trustChatFolder: (chatId: string, signal?: AbortSignal) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/trust-folder`, {
      method: 'POST',
      repeatable: true,
      signal,
    }),
  untrustChatFolder: (chatId: string, signal?: AbortSignal) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/untrust-folder`, {
      method: 'POST',
      repeatable: true,
      signal,
    }),
  pinChat: (chatId: string, pinned: boolean, signal?: AbortSignal) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/pin`, {
      method: 'POST',
      repeatable: true,
      signal,
      body: { pinned },
    }),
  // spec/04 § Name — rename: a null clears the name back to the derived label.
  renameChat: (chatId: string, name: string | null, signal?: AbortSignal) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/rename`, {
      method: 'POST',
      repeatable: true,
      signal,
      body: { name },
    }),
  // spec/04 § Goals: set (or clear, with null) the chat's goals.
  setGoal: (chatId: string, goals: GoalSetInput | null) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/goal`, {
      method: 'POST',
      repeatable: true,
      body: { goals },
    }),
  // spec/04 § Snooze — the goal "Snooze until complete" offers a chat with none. Sets nothing.
  draftGoal: (chatId: string) =>
    request<{ goal: string }>(`/api/chats/${encodeURIComponent(chatId)}/goal-draft`, {
      method: 'POST',
      repeatable: true,
      body: {},
    }),
  // spec/02 § Task list — replace the chat's task list with `todos` (the WHOLE
  // list, not a delta). The host adopts it and tells the agent on its next turn.
  setTodos: (chatId: string, todos: TodoItem[]) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/todos`, {
      method: 'POST',
      repeatable: true,
      body: { todos },
    }),
  // spec/09 § `patch_decide` — settle an open decision card: answer it or dismiss it.
  settleDecision: (chatId: string, decisionId: string, action: DecisionAction) =>
    request<unknown>(
      `/api/chats/${encodeURIComponent(chatId)}/decisions/${encodeURIComponent(decisionId)}`,
      {
        method: 'POST',
        repeatable: true,
        body: action,
      },
    ),
  // patch/todo.md — Reminders: set (or clear, with null) the chat's reminder.
  setReminder: (chatId: string, reminder: string | null, every: ReminderEvery | null = null) =>
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/reminder`, {
      method: 'POST',
      repeatable: true,
      body: { reminder, every },
    }),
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
    request<unknown>(`/api/chats/${encodeURIComponent(chatId)}/loop`, {
      method: 'POST',
      repeatable: true,
      body: { loop },
    }),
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
};
