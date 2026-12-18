// `patch_peek` and `patch_history`, answered by the server (spec/03 § Cross-chat
// tools, spec/06 § Cross-chat toolset). Both read the server's record of the
// chat (`record-store.ts`) and the status the server derives for it
// (`chat-status.ts`), never a host, so a chat whose host is offline reads the
// same as any other.

import type { ChatErrorCode, WireEvent } from '@patch/wire';
import type { ChatState } from './chat-state.js';
import type { ChatSummary } from './chat-summary.js';
import { pendingRequests } from './pending-requests.js';
import { pendingWork } from './pending-work.js';
import type { RecordStore, TrackAsk } from './record-store.js';

export const PEEK_DEFAULT_LIMIT = 50;
export const READ_HARD_CAP = 200;
export const HISTORY_DEFAULT_LIMIT = 50;
/** How many of a chat's latest messages `chat_state.lastMessages` carries. */
export const LAST_MESSAGES = 20;

export interface AgentReadDeps {
  chatState: Pick<ChatState, 'open'>;
  records: Pick<RecordStore, 'page' | 'lastMessages' | 'facts' | 'openRequests'>;
}

export type ReadOutcome<T> =
  | { ok: true; result: T }
  | { ok: false; error: { code: ChatErrorCode; message: string } };

const notFound = (chatId: string): ReadOutcome<never> => ({
  ok: false,
  error: { code: 'chat_not_found', message: `no such chat: ${chatId}` },
});

/** The track a read is laid out on: the chat's active branch. */
function trackOf(row: ChatSummary): { track?: TrackAsk } {
  const branchId = row.activeBranchId ?? undefined;
  return branchId !== undefined ? { track: { branches: row.branches, branchId } } : {};
}

const clamp = (limit: number | undefined, fallback: number): number =>
  Math.min(Math.max(Math.trunc(limit ?? fallback), 1), READ_HARD_CAP);

/**
 * A `patch_agent` subagent is never in the roster (spec/02 § Native subagent
 * dispatch) but its record is kept against its parent. It is readable by
 * anyone who could read the parent: the parent row must be a known chat.
 */
async function subagentParent(
  deps: AgentReadDeps,
  chatId: string,
): Promise<ChatSummary | undefined> {
  const { parent } = await deps.records.facts(chatId);
  return parent === null ? undefined : deps.chatState.open(parent);
}

/** The chat's latest user and assistant messages, so an agent sees at a glance what it has been saying. */
async function latestMessages(deps: AgentReadDeps, chatId: string, track?: TrackAsk) {
  const messages = await deps.records.lastMessages(chatId, LAST_MESSAGES, track);
  return messages.map((e) => ({
    role: e.role,
    content: e.content as string,
    seq: e.seq,
    ts: typeof e.createdAt === 'number' ? e.createdAt : null,
  }));
}

const lastAssistant = (messages: Array<{ role: string; content: string }>): string | undefined =>
  [...messages].reverse().find((m) => m.role === 'assistant')?.content;

type Peek = {
  chat_state: Record<string, unknown>;
  events: unknown[];
  truncated: boolean;
  pending: WireEvent[];
};

async function peekSubagent(
  deps: AgentReadDeps,
  chatId: string,
  limit?: number,
): Promise<ReadOutcome<Peek>> {
  const parent = await subagentParent(deps, chatId);
  if (!parent) return notFound(chatId);
  const [page, lastMessages, pending] = await Promise.all([
    deps.records.page(chatId, { limit: clamp(limit, PEEK_DEFAULT_LIMIT) }),
    latestMessages(deps, chatId),
    pendingRequests(deps.records, chatId, undefined),
  ]);
  return {
    ok: true,
    result: stripBinaryPayloads({
      chat_state: {
        chatId,
        subagentOf: parent.chatId,
        folder: parent.folder,
        lastMessages,
        lastMessage: lastAssistant(lastMessages),
        eventCount: page.through + 1,
      },
      events: page.entries,
      truncated: page.more,
      pending,
    }),
  };
}

export async function peekChat(
  deps: AgentReadDeps,
  chatId: string,
  limit?: number,
): Promise<ReadOutcome<Peek>> {
  const row = await deps.chatState.open(chatId);
  if (!row) return peekSubagent(deps, chatId, limit);
  const [page, lastMessages, pending] = await Promise.all([
    deps.records.page(chatId, { limit: clamp(limit, PEEK_DEFAULT_LIMIT), ...trackOf(row) }),
    latestMessages(deps, chatId, trackOf(row).track),
    pendingRequests(deps.records, chatId, row),
  ]);
  const chat_state: Record<string, unknown> = {
    chatId: row.chatId,
    name: row.name,
    folder: row.folder,
    chatStatus: row.chatStatus ?? null,
    status: row.status,
    // Where the chat says it stands: its one-line status, goals and to-dos.
    statusSummary: row.statusSummary,
    statusItems: row.statusItems,
    goalSet: row.goalSet,
    inFlight: pendingWork(row),
    todos: row.todos,
    pinned: row.pinned,
    pinnedAt: row.pinnedAt,
    snoozedUntil: row.snoozedUntil,
    snoozeShown: row.snoozeShown === true,
    model: row.model,
    lastUpdated: row.lastUpdated,
    // When the user last sent it a message (chat creation if never).
    lastUserActivity: row.lastUserActivity,
    lastMessages,
    // The latest thing the chat's agent said.
    lastMessage: lastAssistant(lastMessages),
    // How much the chat has ever said: true whether or not any of it is in `events`.
    eventCount: page.through + 1,
  };
  return {
    ok: true,
    result: stripBinaryPayloads({
      chat_state,
      events: page.entries,
      truncated: page.more,
      pending,
    }),
  };
}

export async function chatHistory(
  deps: AgentReadDeps,
  chatId: string,
  fromSeq?: number,
  limit?: number,
): Promise<ReadOutcome<{ events: WireEvent[]; pending: WireEvent[]; nextFromSeq?: number }>> {
  const row = await deps.chatState.open(chatId);
  if (!row && !(await subagentParent(deps, chatId))) return notFound(chatId);
  const from = fromSeq ?? 0;
  const [page, pending] = await Promise.all([
    deps.records.page(chatId, {
      after: from - 1,
      limit: clamp(limit, HISTORY_DEFAULT_LIMIT),
      ...(row ? trackOf(row) : {}),
    }),
    pendingRequests(deps.records, chatId, row),
  ]);
  const result: { events: WireEvent[]; pending: WireEvent[]; nextFromSeq?: number } = {
    events: page.entries,
    pending,
  };
  if (page.more) {
    let last = from - 1;
    for (const e of page.entries) {
      const seq = (e as { seq?: unknown }).seq;
      if (typeof seq === 'number' && seq > last) last = seq;
    }
    result.nextFromSeq = last + 1;
  }
  return { ok: true, result: stripBinaryPayloads(result) };
}

const MAX_STRING = 8_000;

/**
 * Peek/history are read by agents, so an inlined image (a screenshot tool
 * result is base64 in the wire event) costs megabytes of context for nothing.
 * Replace base64 image sources with a size marker and truncate any other
 * oversized string. Returns a copy; the record is untouched.
 */
export function stripBinaryPayloads<T>(value: T): T {
  return strip(value) as T;
}

function strip(v: unknown): unknown {
  if (typeof v === 'string') {
    return v.length > MAX_STRING
      ? `${v.slice(0, MAX_STRING)}…[truncated ${v.length - MAX_STRING} chars]`
      : v;
  }
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const src = o['source'] as { type?: unknown; data?: unknown; media_type?: unknown } | undefined;
    if (o['type'] === 'image' && src && src.type === 'base64' && typeof src.data === 'string') {
      const media = typeof src.media_type === 'string' ? src.media_type : 'image';
      return { type: 'image', omitted: `[${media} omitted, ${src.data.length} base64 chars]` };
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) out[k] = strip(val);
    return out;
  }
  return v;
}
