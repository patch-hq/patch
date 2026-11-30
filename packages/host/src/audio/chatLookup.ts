// Finding and reading other chats from a voice call (spec/07 § The voice agent
// and the chat's agent). One implementation for every call, on every provider:
// the listing and the reads come from the Patch server, so a chat on another
// host is found and read like one on this host, and hidden, snoozed and
// archived chats are included and labelled.

import { stripVoiceTag } from '../chatRunner.js';
import { spokenTime } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';

/** The voice tool that lists every open chat, paged. */
export const LIST_OPEN_CHATS_TOOL_NAME = 'list_open_chats';
const FIND_CHATS_TOOL_NAME = 'find_chats';

/** The chat a call must be on to be a Manager call. */
export const MANAGER_CHAT_ID = 'thread_manager';

export function isManagerCall(chatId: string): boolean {
  return chatId === MANAGER_CHAT_ID;
}

/** A name that matches no chat, or more than one: the voice asks the user, nothing failed. */
export class ChatLookupError extends Error {}

/** One chat as a voice call sees it in a listing. */
export interface ChatEntry {
  chatId: string;
  name: string | null;
  folder: string;
  status: string;
  hidden: boolean;
  snoozed: boolean;
  /** Started by a job rather than by the user. */
  job: boolean;
  /** The chat's status as the server decided it (spec/12 § Chat status). */
  chatStatus?: string;
  lastUpdated?: number;
}

export const LIST_LIMIT = 8;

/** Chats in one page of the open-chats list, when the caller names no size. */
export const OPEN_CHATS_PAGE = 40;
/** The most chats one page may hold. */
export const OPEN_CHATS_MAX_PAGE = 200;
/** The most characters the open-chats roster in a start context may take (cost and latency at every call start); the rest is counted, never dropped silently. */
export const ROSTER_MAX_CHARS = 4_000;

/** Newest activity first, whatever else a list is sorted on. */
export function newestFirst<T extends object>(chats: readonly T[]): T[] {
  const at = (c: T): number => {
    const v = (c as { lastUpdated?: unknown }).lastUpdated;
    return typeof v === 'number' ? v : 0;
  };
  return [...chats].sort((a, b) => at(b) - at(a));
}

/** Narrow the open chats: `hidden` and `jobs` each keep only the true ones, only the false ones, or (omitted) both. */
export interface OpenFilter {
  hidden?: boolean | undefined;
  jobs?: boolean | undefined;
}

export function filterOpen<T extends object>(chats: readonly T[], f: OpenFilter): T[] {
  const flag = (c: T, k: 'hidden' | 'job'): boolean => (c as Record<string, unknown>)[k] === true;
  return chats.filter(
    (c) =>
      (f.hidden === undefined || flag(c, 'hidden') === f.hidden) &&
      (f.jobs === undefined || flag(c, 'job') === f.jobs),
  );
}

/**
 * One page of the open chats (not archived, not deleted; hidden and snoozed
 * included), newest activity first. The one paging every surface of the list
 * shares: the Patch tool, the voice tool and an empty find_chats.
 */
export function pageOpenChats<T extends object>(
  chats: readonly T[],
  offset: number,
  limit: number,
): { total: number; offset: number; chats: T[]; nextOffset?: number } {
  const sorted = newestFirst(chats);
  const page = sorted.slice(offset, offset + limit);
  const next = offset + page.length;
  return {
    total: sorted.length,
    offset,
    chats: page,
    ...(next < sorted.length ? { nextOffset: next } : {}),
  };
}

/** The server's status in words the voice can say. */
export function statusWords(state: string | undefined): string {
  switch (state) {
    case 'running':
      return 'working';
    case 'waiting_for_user':
      return 'waiting for you';
    case 'failed':
      return 'stopped on an error';
    case 'interrupted':
      return 'interrupted';
    case 'paused':
      return 'paused on a limit';
    case 'waiting_for_sign_in':
      return 'waiting for sign-in';
    case 'host_offline':
      return 'its host is offline';
    case 'host_restarting':
      return 'its host is restarting';
    case 'queued_offline':
      return 'queued for its offline host';
    case 'idle':
      return 'idle';
    default:
      return 'status unknown';
  }
}

export function displayName(c: ChatEntry): string {
  return c.name?.trim() || c.folder.split('/').filter(Boolean).pop() || c.chatId;
}

export function words(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);
}

/** The chats a call may name: not the Manager itself, nothing deleted (hidden, snoozed and archived ones are named too). */
export function nameableChats(all: ChatEntry[]): ChatEntry[] {
  return all.filter((c) => c.chatId !== MANAGER_CHAT_ID && c.status !== 'deleted');
}

/** Where a chat is kept, for the voice to say: nothing for an active chat. */
export function shelf(c: ChatEntry): 'archived' | 'hidden' | 'snoozed' | null {
  if (c.status === 'archived') return 'archived';
  if (c.hidden) return 'hidden';
  if (c.snoozed) return 'snoozed';
  return null;
}

/** Of several chats a name fits, the one that is active, when only one is. */
function onlyCurrent(matches: ChatEntry[]): ChatEntry | undefined {
  const current = matches.filter((c) => shelf(c) === null);
  return current.length === 1 ? current[0] : undefined;
}

/**
 * The one chat a call means by an id or a spoken name (spec/07 § A call to the
 * Manager, § A call stays on its chat): an id or an exact name wins, otherwise
 * the words must pick out one chat. A name that fits none or several is a
 * {@link ChatLookupError} naming the choices, for the voice to ask about.
 */
export function resolveChat(listing: ChatEntry[], chat: string): ChatEntry {
  const all = nameableChats(listing);
  const wanted = chat.trim();
  if (wanted === '') throw new ChatLookupError('Say which chat.');
  const byId = all.find((c) => c.chatId === wanted);
  if (byId) return byId;
  const lower = wanted.toLowerCase();
  const exact = all.filter((c) => displayName(c).toLowerCase() === lower);
  if (exact.length === 1) return exact[0]!;
  const exactCurrent = onlyCurrent(exact);
  if (exactCurrent) return exactCurrent;
  const terms = words(wanted);
  const partial =
    exact.length > 1
      ? exact
      : all.filter((c) => {
          const hay = words(`${displayName(c)} ${c.folder}`);
          return terms.every((t) => hay.some((w) => w.startsWith(t)));
        });
  if (partial.length === 1) return partial[0]!;
  const partialCurrent = onlyCurrent(partial);
  if (partialCurrent) return partialCurrent;
  if (partial.length === 0) {
    throw new ChatLookupError(`No chat matches "${wanted}".`);
  }
  throw new ChatLookupError(
    `Several chats match "${wanted}": ${partial
      .slice(0, LIST_LIMIT)
      .map((c) => `"${displayName(c)}"${shelf(c) ? ` (${shelf(c)})` : ''}`)
      .join(', ')}. Ask the user which one.`,
  );
}

/** Where a chat stands, from `patch_peek`'s `chat_state` (built by the server's agent-reads). */
interface ChatDetail {
  status: string | null;
  goal: string | null;
  openTodos: string[];
  messages: Array<{ role: 'user' | 'assistant'; text: string; at: number | null }>;
}

function chatDetail(chatState: unknown): ChatDetail {
  if (chatState === null || typeof chatState !== 'object') {
    throw new Error('The Patch server sent no state for the chat.');
  }
  const st = chatState as Record<string, unknown>;
  const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
  const todos = Array.isArray(st['todos']) ? (st['todos'] as Array<Record<string, unknown>>) : [];
  const messages = Array.isArray(st['lastMessages'])
    ? (st['lastMessages'] as Array<Record<string, unknown>>)
    : [];
  return {
    status: text(st['statusSummary']),
    goal: text(st['goal']),
    openTodos: todos.flatMap((t) =>
      t['status'] !== 'completed' && typeof t['text'] === 'string' ? [t['text']] : [],
    ),
    messages: messages.flatMap((m) =>
      (m['role'] === 'user' || m['role'] === 'assistant') && typeof m['content'] === 'string'
        ? [
            {
              role: m['role'],
              text: m['content'],
              at: typeof m['ts'] === 'number' ? m['ts'] : null,
            },
          ]
        : [],
    ),
  };
}

/** One chat on one line: its name, where it stands (hidden/snoozed say so) and when it was last active. Never an id: the voice reads this aloud. */
export function chatLine(c: ChatEntry, now: number): string {
  const kept = shelf(c);
  const parts = kept === 'archived' ? [kept] : [statusWords(c.chatStatus)];
  if (kept === 'hidden' || kept === 'snoozed') parts.push(kept);
  if (c.lastUpdated !== undefined)
    parts.push(`last active ${spokenTime(c.lastUpdated, now, accountTimeZone())}`);
  return `"${displayName(c)}" — ${parts.join(', ')}`;
}

/**
 * The one place a voice-facing list of chats is formatted: a line per chat by
 * name, then the ids in a separate block the tools can be called back with
 * (`chat` takes a name or an id). The voice is told not to say them.
 */
export function chatListText(
  chats: readonly ChatEntry[],
  now: number,
  trailer: readonly string[] = [],
): string {
  const lines = chats.map((c) => chatLine(c, now));
  const refs =
    chats.length === 0
      ? []
      : [
          'Ids for calling a tool back, never to be said aloud:',
          ...chats.map((c) => `${displayName(c)} = ${c.chatId}`),
        ];
  return [...lines, ...refs, ...trailer].join('\n');
}

/** How many open chats are hidden, and how many of those a job started. */
function hiddenCounts(open: readonly ChatEntry[]): { hidden: number; jobs: number } {
  const hidden = filterOpen(open, { hidden: true });
  return { hidden: hidden.length, jobs: filterOpen(hidden, { jobs: true }).length };
}

/**
 * The chats a call or a Manager session starts with: the active ones (not
 * hidden, not snoozed, not archived), one line each, newest first, then one
 * line counting the snoozed and hidden ones, no titles, pointing at the tools.
 * Over `maxChars` and the cut is counted in the text.
 */
export function openChatsRoster(
  open: readonly ChatEntry[],
  now: number,
  maxChars: number = ROSTER_MAX_CHARS,
): string {
  const all = nameableChats([...open]);
  const active = newestFirst(all.filter((c) => shelf(c) === null));
  const snoozed = all.filter((c) => shelf(c) === 'snoozed').length;
  const hidden = all.filter((c) => shelf(c) === 'hidden').length;
  const head = `ACTIVE CHATS (${active.length}), newest activity first:`;
  const foot = `Also ${snoozed} snoozed and ${hidden} hidden chats. Use ${LIST_OPEN_CHATS_TOOL_NAME} or ${FIND_CHATS_TOOL_NAME} to look them up.`;
  const shown: ChatEntry[] = [];
  let used = head.length + foot.length + 2;
  for (const c of active) {
    const l = chatLine(c, now) + `\n${displayName(c)} = ${c.chatId}`;
    if (used + l.length + 1 > maxChars) break;
    shown.push(c);
    used += l.length + 1;
  }
  const more = active.length - shown.length;
  const trailer = more > 0 ? [`${more} more active chats: use ${LIST_OPEN_CHATS_TOOL_NAME}`] : [];
  return [head, chatListText(shown, now, trailer), foot].join('\n');
}

/** A page of the open chats for a voice: lines, then how to get the next page. */
export function openChatsPageText(
  open: readonly ChatEntry[],
  offset: number,
  limit: number,
  now: number,
  filter: OpenFilter = {},
): string {
  const page = pageOpenChats(filterOpen(nameableChats([...open]), filter), offset, limit);
  if (page.total === 0) return 'No open chats match.';
  if (page.chats.length === 0) return `Only ${page.total} open chats: nothing at offset ${offset}.`;
  const to = page.offset + page.chats.length;
  const args = [
    ...(filter.hidden !== undefined ? [`hidden ${filter.hidden}`] : []),
    ...(filter.jobs !== undefined ? [`jobs ${filter.jobs}`] : []),
  ];
  const paging =
    page.nextOffset !== undefined
      ? `Open chats ${page.offset + 1}-${to} of ${page.total}, newest first. For more call ${LIST_OPEN_CHATS_TOOL_NAME} with ${[...args, `offset ${page.nextOffset}`].join(', ')}.`
      : `Open chats ${page.offset + 1}-${to} of ${page.total}: that is all of them.`;
  return chatListText(page.chats, now, [paging]);
}

export interface ChatLookupDeps {
  /** Every chat the account has, on every host, hidden, snoozed and archived included, from the server (`patch_list_chats`). */
  listChats(callerChatId: string): Promise<ChatEntry[]>;
  /** Every open chat (not archived, not deleted; hidden and snoozed included) on every host, from the server's chat registry. */
  listOpenChats(callerChatId: string): Promise<ChatEntry[]>;
  /** A chat as the server's record holds it, on any host (`patch_peek`'s `chat_state`), read on behalf of `callerChatId`. */
  peekChat(chatId: string, callerChatId: string): Promise<unknown>;
  now?: () => number;
}

export interface ChatLookup {
  findChats(query: string, callerChatId: string): Promise<string>;
  /** A page of the open chats, newest activity first. */
  listOpenChats(
    callerChatId: string,
    offset?: number,
    limit?: number,
    filter?: OpenFilter,
  ): Promise<string>;
  /** The open-chats roster a start context carries. */
  openChatsRoster(callerChatId: string): Promise<string>;
  /** Where `chat` (a name or id) stands. `callerChatId` is the chat the call is on; the server reads on its behalf. */
  chatStatus(chat: string, callerChatId: string): Promise<string>;
  /** The one chat a name or id means; rejects with {@link ChatLookupError} for none or several. */
  resolve(chat: string, callerChatId: string): Promise<ChatEntry>;
}

export function createChatLookup(deps: ChatLookupDeps): ChatLookup {
  const now = deps.now ?? Date.now;

  const resolve = async (chat: string, callerChatId: string): Promise<ChatEntry> =>
    resolveChat(await deps.listChats(callerChatId), chat);

  return {
    resolve,

    async listOpenChats(callerChatId, offset = 0, limit = OPEN_CHATS_PAGE, filter = {}) {
      return openChatsPageText(
        await deps.listOpenChats(callerChatId),
        offset,
        limit,
        now(),
        filter,
      );
    },

    async openChatsRoster(callerChatId) {
      return openChatsRoster(await deps.listOpenChats(callerChatId), now());
    },

    async findChats(query, callerChatId) {
      if (words(query).length === 0) {
        // The chats the user can see first; the hidden ones are paged with list_open_chats.
        const open = nameableChats(await deps.listOpenChats(callerChatId));
        const visible = openChatsPageText(open, 0, OPEN_CHATS_PAGE, now(), { hidden: false });
        const { hidden, jobs } = hiddenCounts(open);
        return hidden === 0
          ? visible
          : `${visible}\nAlso ${hidden} hidden open chats (${jobs} of them job chats): call ${LIST_OPEN_CHATS_TOOL_NAME} with hidden true to page them.`;
      }
      const all = nameableChats(await deps.listChats(callerChatId));
      const terms = words(query);
      const scored = all
        .map((c) => {
          const hay = words(`${displayName(c)} ${c.folder}`);
          return { c, score: terms.filter((t) => hay.some((w) => w.startsWith(t))).length };
        })
        .filter((x) => terms.length === 0 || x.score > 0)
        .sort((a, b) => b.score - a.score || (b.c.lastUpdated ?? 0) - (a.c.lastUpdated ?? 0));
      if (scored.length === 0) return `No chat matches "${query}".`;
      return chatListText(
        scored.slice(0, LIST_LIMIT).map((x) => x.c),
        now(),
      );
    },

    async chatStatus(chat, callerChatId) {
      const target = await resolve(chat, callerChatId);
      const d = chatDetail(await deps.peekChat(target.chatId, callerChatId));
      const out = [chatLine(target, now())];
      if (d.status) out.push(`Where it stands: ${d.status}`);
      if (d.goal) out.push(`Goal: ${d.goal}`);
      if (d.openTodos.length > 0) out.push(`Still to do: ${d.openTodos.slice(0, 6).join('; ')}`);
      const recent = d.messages.slice(-4).map((m) => {
        const flat = stripVoiceTag(m.text).replace(/\s+/g, ' ').trim();
        const short = flat.length > 300 ? `${flat.slice(0, 299).trimEnd()}…` : flat;
        const when = m.at === null ? '' : `[${spokenTime(m.at, now(), accountTimeZone())}] `;
        return `${when}${m.role === 'user' ? 'User' : 'Agent'}: ${short}`;
      });
      if (recent.length > 0) out.push(`Last messages:\n${recent.join('\n')}`);
      return out.join('\n');
    },
  };
}
