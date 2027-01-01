// `patch_peek` and `patch_history`, answered by the server (spec/03 § Cross-chat
// tools, spec/06 § Cross-chat toolset). Both read the server's record of the
// chat (`record-store.ts`) and the status the server derives for it
// (`chat-status.ts`), never a host, so a chat whose host is offline reads the
// same as any other.

import type { ChatErrorCode, ChatSummary, WireEvent } from '@patch/wire';
import type { AppItemStore } from './app-items/store.js';
import { senderOf, type MessageSender } from '@patch/wire/rows';
import type { ChatState } from './chat-state.js';
import { pendingRequests } from './pending-requests.js';
import { inFlightOf, type ChatSubscriptions } from './pending-work.js';
import type { RecordStore, TrackAsk } from './record-store.js';

export const PEEK_DEFAULT_LIMIT = 50;
export const READ_HARD_CAP = 200;
export const HISTORY_DEFAULT_LIMIT = 50;
/** How many of a chat's latest messages `chat_state.lastMessages` carries. */
export const LAST_MESSAGES = 20;

export interface AgentReadDeps {
  chatState: Pick<ChatState, 'open'>;
  subscriptions: ChatSubscriptions;
  records: Pick<RecordStore, 'page' | 'lastMessages' | 'lastReply' | 'openRequests'>;
  appItems: Pick<AppItemStore, 'waitingPosts'>;
}

export type ReadOutcome<T> =
  | { ok: true; result: T }
  | { ok: false; error: { code: ChatErrorCode; message: string } };

const notFound = (chatId: string): ReadOutcome<never> => ({
  ok: false,
  error: { code: 'chat_not_found', message: `no such chat: ${chatId}` },
});

/** The track a read is laid out on: the chat's active branch. */
export function trackOf(row: ChatSummary): { track: TrackAsk } {
  return { track: { branches: row.branches, branchId: row.activeBranchId } };
}

const clamp = (limit: number | undefined, fallback: number): number =>
  Math.min(Math.max(Math.trunc(limit ?? fallback), 1), READ_HARD_CAP);

/** The chat's latest user and assistant messages, so an agent sees at a glance what it has been saying. */
async function latestMessages(deps: AgentReadDeps, chatId: string, track?: TrackAsk) {
  const messages = await deps.records.lastMessages(chatId, LAST_MESSAGES, track);
  return messages.map((e) => ({
    role: e.role,
    sender: senderOf(e),
    content: e.content as string,
    seq: e.seq,
    ts: typeof e.createdAt === 'number' ? e.createdAt : null,
  }));
}

/** Everything the chat waits on a person for: its open requests, its decision cards, and its posts to an app that still ask. */
async function waitingOnPerson(deps: AgentReadDeps, row: ChatSummary): Promise<unknown[]> {
  return [
    ...(await pendingRequests(deps.records, row.chatId, row, row.activeBranchId)),
    // A row written before decision cards has no list of them.
    ...(row.decisions ?? []).map((card) => ({ type: 'decision', ...card })),
    ...deps.appItems.waitingPosts(row).map((post) => ({ type: 'post', ...post })),
  ];
}

/** Record entries as an agent reads them: each message says who sent it. */
const withSenders = (entries: WireEvent[]): AgentEntry[] =>
  entries.map((e) => (e.type === 'chat.message' ? { ...e, sender: senderOf(e) } : e));

type AgentEntry = WireEvent & { sender?: MessageSender };

type Peek = {
  chat_state: Record<string, unknown>;
  events: unknown[];
  truncated: boolean;
  pending: unknown[];
};

export async function peekChat(
  deps: AgentReadDeps,
  chatId: string,
  limit?: number,
): Promise<ReadOutcome<Peek>> {
  const row = await deps.chatState.open(chatId);
  if (!row) return notFound(chatId);
  const [page, lastMessages, lastReply, pending] = await Promise.all([
    deps.records.page(chatId, { limit: clamp(limit, PEEK_DEFAULT_LIMIT), ...trackOf(row) }),
    latestMessages(deps, chatId, trackOf(row).track),
    deps.records.lastReply(chatId, trackOf(row).track),
    waitingOnPerson(deps, row),
  ]);
  const chat_state: Record<string, unknown> = {
    chatId: row.chatId,
    name: row.name,
    folder: row.folder,
    chatStatus: row.chatStatus ?? null,
    status: row.status,
    ...(row.subagentOf !== undefined ? { subagentOf: row.subagentOf } : {}),
    // Where the chat says it stands: its one-line status, goals and to-dos.
    statusSummary: row.statusSummary,
    statusItems: row.statusItems,
    goalSet: row.goalSet,
    inFlight: inFlightOf(row, deps.subscriptions),
    todos: row.todos,
    pinned: row.pinned,
    pinnedAt: row.pinnedAt,
    snoozedUntil: row.snoozedUntil,
    model: row.model,
    lastUpdated: row.lastUpdated,
    // When the user last sent it a message (chat creation if never).
    lastUserActivity: row.lastUserActivity,
    lastMessages,
    // The latest thing the chat's agent said.
    lastMessage: lastReply?.content,
    // How much the chat has ever said: true whether or not any of it is in `events`.
    eventCount: page.through + 1,
  };
  return {
    ok: true,
    result: trimForAgent({
      chat_state,
      events: withSenders(page.entries),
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
): Promise<ReadOutcome<{ events: AgentEntry[]; pending: unknown[]; nextFromSeq?: number }>> {
  const row = await deps.chatState.open(chatId);
  if (!row) return notFound(chatId);
  const from = fromSeq ?? 0;
  const [page, pending] = await Promise.all([
    deps.records.page(chatId, {
      after: from - 1,
      limit: clamp(limit, HISTORY_DEFAULT_LIMIT),
      ...trackOf(row),
    }),
    waitingOnPerson(deps, row),
  ]);
  const result: { events: AgentEntry[]; pending: unknown[]; nextFromSeq?: number } = {
    events: withSenders(page.entries),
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
  return { ok: true, result: trimForAgent(result) };
}

const MAX_STRING = 8_000;

/**
 * Peek/history are read by agents, so what only a surface can use costs them context for
 * nothing: an inlined image (a screenshot tool result is base64 in the wire event) and the
 * manifest of a `chat.context` capture (hashes the context panel looks up). Each is replaced
 * with a size marker, and any other oversized string is truncated. Returns a copy; the record
 * is untouched.
 */
export function trimForAgent<T>(value: T): T {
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
    const manifest = o['manifest'] as { items: unknown[] } | undefined;
    if (o['type'] === 'chat.context' && manifest) {
      return { ...o, manifest: { ...manifest, items: `[${manifest.items.length} items omitted]` } };
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) out[k] = strip(val);
    return out;
  }
  return v;
}
