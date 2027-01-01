// Finding and reading other chats from a voice call (spec/07 § The voice agent
// and the chat's agent). One implementation for every call, on every provider:
// the listing and the reads come from the Patch server, so a chat on another
// host is found and read like one on this host, and hidden, snoozed and
// archived chats are included, grouped after the active ones and labelled.

import { stripVoiceTag } from '../chat/voiceBridge.js';
import { GoalSetView, folderName, goalSetOpen, spokenTime } from '@patch/wire';
import type { MessageSender } from '@patch/wire/rows';
import { accountTimeZone } from '../accountTime.js';

/** The voice tool that lists the open chats, paged. */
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

/** What find_chats searches: the active chats, or every chat. */
export type FindScope = 'active' | 'all';

/** Chats in one page of the open-chats list, when the caller names no size. */
export const OPEN_CHATS_PAGE = 40;

/** Where a chat is kept: what a voice says about it and where it ranks. */
export type Shelf = 'active' | 'snoozed' | 'hidden' | 'archived';

/** Shelves in the order a list shows them: active chats first. */
export const SHELVES: readonly Shelf[] = ['active', 'snoozed', 'hidden', 'archived'];

/** The fields of a chat that say where it is kept. */
interface ShelfFields {
  status?: unknown;
  hidden?: unknown;
  snoozed?: unknown;
}

export function shelfOf(c: object): Shelf {
  const f = c as ShelfFields;
  if (f.status === 'archived') return 'archived';
  if (f.hidden === true) return 'hidden';
  if (f.snoozed === true) return 'snoozed';
  return 'active';
}

/** Active chats, then snoozed, hidden, archived; newest activity first within each. The one order every chat list uses. */
export function rankChats<T extends object>(chats: readonly T[]): T[] {
  const at = (c: T): number => {
    const v = (c as { lastUpdated?: unknown }).lastUpdated;
    return typeof v === 'number' ? v : 0;
  };
  return [...chats].sort(
    (a, b) => SHELVES.indexOf(shelfOf(a)) - SHELVES.indexOf(shelfOf(b)) || at(b) - at(a),
  );
}

/** Narrow the open chats: `hidden` keeps only the hidden ones when true, and leaves them out otherwise; `jobs` keeps only the true ones, only the false ones, or (omitted) both. */
export interface OpenFilter {
  hidden?: boolean | undefined;
  jobs?: boolean | undefined;
}

export function filterOpen<T extends object>(chats: readonly T[], f: OpenFilter): T[] {
  const flag = (c: T, k: 'hidden' | 'job'): boolean => (c as Record<string, unknown>)[k] === true;
  return chats.filter(
    (c) =>
      flag(c, 'hidden') === (f.hidden ?? false) &&
      (f.jobs === undefined || flag(c, 'job') === f.jobs),
  );
}

/**
 * One page of the open chats {@link filterOpen} kept, ranked by {@link rankChats}, each carrying its `state`. The one paging every surface of the list
 * shares: the Patch tool, the voice tool and an empty find_chats.
 */
export function pageOpenChats<T extends object>(
  chats: readonly T[],
  offset: number,
  limit: number,
): { total: number; offset: number; chats: Array<T & { state: Shelf }>; nextOffset?: number } {
  const sorted = rankChats(chats);
  const page = sorted.slice(offset, offset + limit).map((c) => ({ ...c, state: shelfOf(c) }));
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

/** The project a chat belongs to: the folder's name, which is what the sidebar groups it under. */
export function projectOf(c: ChatEntry): string {
  return folderName(c.folder);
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

/** The chats a call lists: not the Manager itself, nothing deleted (hidden, snoozed and archived ones are listed too). */
export function nameableChats(all: ChatEntry[]): ChatEntry[] {
  return all.filter((c) => c.chatId !== MANAGER_CHAT_ID && c.status !== 'deleted');
}

/**
 * The chats a call may name or search for by words: the listed ones, and the
 * Manager by name, so a call can move to it or send it a message, except from
 * a call already on it.
 */
export function namedChats(all: ChatEntry[], callerChatId?: string): ChatEntry[] {
  const manager =
    callerChatId === MANAGER_CHAT_ID ? undefined : all.find((c) => c.chatId === MANAGER_CHAT_ID);
  return manager ? [manager, ...nameableChats(all)] : nameableChats(all);
}

/** Of several chats a name fits, the one that is active, when only one is. */
function onlyCurrent(matches: ChatEntry[]): ChatEntry | undefined {
  const current = matches.filter((c) => shelfOf(c) === 'active');
  return current.length === 1 ? current[0] : undefined;
}

const CHAT_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** A chat known only by its id. Whether the caller may use it is asked when it does. */
const unlisted = (chatId: string): ChatEntry => ({
  chatId,
  name: null,
  folder: '',
  status: 'active',
  hidden: false,
  snoozed: false,
  job: false,
});

const calledExactly = (all: readonly ChatEntry[], name: string): ChatEntry[] =>
  all.filter((c) => displayName(c).toLowerCase() === name.toLowerCase());

/** The one chat with this id or exactly this name, if there is one. */
function exactChat(all: readonly ChatEntry[], wanted: string): ChatEntry | undefined {
  const byId = all.find((c) => c.chatId === wanted);
  if (byId) return byId;
  const exact = calledExactly(all, wanted);
  return exact.length === 1 ? exact[0] : onlyCurrent(exact);
}

/**
 * The one chat a call means by an id or a spoken name (spec/07 § A call to the
 * Manager, § A call stays on its chat): an id or an exact name wins, otherwise
 * the words must pick out one chat. A name that fits none or several is a
 * {@link ChatLookupError} naming the choices, for the voice to ask about.
 */
export function resolveChat(listing: ChatEntry[], chat: string, callerChatId?: string): ChatEntry {
  const all = namedChats(listing, callerChatId);
  const wanted = chat.trim();
  if (wanted === '') throw new ChatLookupError('Say which chat.');
  const found = exactChat(all, wanted);
  if (found) return found;
  const exact = calledExactly(all, wanted);
  const terms = words(wanted);
  const partial =
    exact.length > 1
      ? exact
      : all.filter((c) => {
          const hay = words(`${displayName(c)} ${projectOf(c)}`);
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
      .map((c) => `"${displayName(c)}"${shelfOf(c) !== 'active' ? ` (${shelfOf(c)})` : ''}`)
      .join(', ')}. Ask the user which one.`,
  );
}

/** Where a chat stands, from `patch_peek`'s `chat_state` (built by the server's agent-reads). */
interface ChatDetail {
  status: string | null;
  goal: string | null;
  openTodos: string[];
  messages: Array<{ by: string; text: string; at: number | null }>;
}

/** The title of the goal a chat is on, from its `goalSet`; null once the set has ended or when there is none. */
function goalSetLine(value: unknown): string | null {
  const parsed = GoalSetView.safeParse(value);
  if (!parsed.success || !goalSetOpen(parsed.data)) return null;
  const goal = parsed.data.goals[parsed.data.current];
  return goal ? goal.title : null;
}

/** Who said a message, as the voice reads it. A server from before `sender` does not say who a user message is from. */
function senderName(role: 'user' | 'assistant', sender: MessageSender | undefined): string {
  if (sender === undefined) return role === 'assistant' ? 'Agent' : 'Sender unknown';
  switch (sender.kind) {
    case 'person':
      return 'User';
    case 'agent':
      return 'Agent';
    case 'chat':
      return sender.title === null ? 'Another chat' : `Chat "${sender.title}"`;
    case 'patch':
      return 'Patch';
  }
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
    goal: goalSetLine(st['goalSet']),
    openTodos: todos.flatMap((t) =>
      t['status'] !== 'completed' && typeof t['text'] === 'string' ? [t['text']] : [],
    ),
    messages: messages.flatMap((m) =>
      (m['role'] === 'user' || m['role'] === 'assistant') && typeof m['content'] === 'string'
        ? [
            {
              by: senderName(m['role'], m['sender'] as MessageSender | undefined),
              text: m['content'],
              at: typeof m['ts'] === 'number' ? m['ts'] : null,
            },
          ]
        : [],
    ),
  };
}

/** One chat on one line: its name, then in brackets its project, where it is kept (active, snoozed, hidden, archived), what it is doing and when it was last active. Never an id: the voice reads this aloud. */
export function chatLine(c: ChatEntry, now: number): string {
  const kept = shelfOf(c);
  const parts: string[] = [projectOf(c), kept];
  if (kept !== 'archived') parts.push(statusWords(c.chatStatus));
  if (c.lastUpdated !== undefined)
    parts.push(`last active ${spokenTime(c.lastUpdated, now, accountTimeZone())}`);
  return `"${displayName(c)}" (${parts.join(', ')})`;
}

const SHELF_HEADINGS: Record<Shelf, string> = {
  active: 'Active chats:',
  snoozed: 'Snoozed chats:',
  hidden: 'Hidden chats:',
  archived: 'Archived chats:',
};

/** Ids for calling a tool back, in a block of their own that the voice is told never to say. */
function idBlock(chats: readonly ChatEntry[]): string[] {
  return chats.length === 0
    ? []
    : [
        'Ids for calling a tool back, never to be said aloud:',
        ...chats.map((c) => `${displayName(c)} = ${c.chatId}`),
      ];
}

/**
 * The one place a voice-facing list of chats is formatted: the chats in the
 * order given, grouped under a plain heading per shelf (active, snoozed,
 * hidden, archived) with a line per chat by name, then the ids in a separate
 * block the tools can be called back with (`chat` takes a name or an id).
 */
export function chatListText(
  chats: readonly ChatEntry[],
  now: number,
  trailer: readonly string[] = [],
): string {
  const groups = SHELVES.flatMap((shelf) => {
    const members = chats.filter((c) => shelfOf(c) === shelf);
    return members.length === 0
      ? []
      : [SHELF_HEADINGS[shelf], ...members.map((c) => chatLine(c, now))];
  });
  return [...groups, ...idBlock(chats), ...trailer].join('\n');
}

/** "3 hidden and 1 archived", for the shelves chats sit on. */
function shelfCounts(chats: readonly ChatEntry[]): string {
  return SHELVES.flatMap((shelf) => {
    const n = chats.filter((c) => shelfOf(c) === shelf).length;
    return n === 0 ? [] : [`${n} ${shelf}`];
  }).join(' and ');
}

/**
 * The chats a call or a Manager session starts with: the active ones (not
 * hidden, not snoozed, not archived), one line each, newest first, then one
 * line counting the snoozed and hidden ones, no titles, pointing at the tools.
 */
export function openChatsRoster(open: readonly ChatEntry[], now: number): string {
  const all = nameableChats([...open]);
  const active = rankChats(all.filter((c) => shelfOf(c) === 'active'));
  const snoozed = all.filter((c) => shelfOf(c) === 'snoozed').length;
  const hidden = all.filter((c) => shelfOf(c) === 'hidden').length;
  const head = `ACTIVE CHATS (${active.length}), newest activity first:`;
  const foot = `Also ${snoozed} snoozed and ${hidden} hidden chats. Use ${LIST_OPEN_CHATS_TOOL_NAME} (hidden true for the hidden ones) or ${FIND_CHATS_TOOL_NAME} to look them up.`;
  return [head, ...active.map((c) => chatLine(c, now)), ...idBlock(active), foot].join('\n');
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
      ? `Open chats ${page.offset + 1}-${to} of ${page.total}, active chats first, then snoozed. For more call ${LIST_OPEN_CHATS_TOOL_NAME} with ${[...args, `offset ${page.nextOffset}`].join(', ')}.`
      : `Open chats ${page.offset + 1}-${to} of ${page.total}: that is the last page.`;
  return chatListText(page.chats, now, [paging]);
}

type ListScope = 'all' | 'open';

export interface ChatLookupDeps {
  /**
   * The account's chats on every host, hidden and snoozed included, from the server (`patch_list_chats`): `all`, or
   * `open`, which leaves archived ones out. The person is asked for the caller to see them.
   */
  listChats(callerChatId: string, scope: ListScope): Promise<ChatEntry[]>;
  /** The same, of the chats the caller is shown without anyone being asked. */
  chatsUnasked(callerChatId: string, scope: ListScope): Promise<ChatEntry[]>;
  /** A chat as the server's record holds it, on any host (`patch_peek`'s `chat_state`), read on behalf of `callerChatId`. */
  peekChat(chatId: string, callerChatId: string): Promise<unknown>;
  now?: () => number;
}

export interface ChatLookup {
  /** Chats matching a few words; `scope` `active` (default) leaves out snoozed, hidden and archived chats but says when they match, `all` includes them. */
  findChats(query: string, callerChatId: string, scope?: FindScope): Promise<string>;
  /** A page of the open chats, newest activity first; hidden ones only when the filter asks. */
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

const ROSTER_CACHE_MS = 30_000;

export function createChatLookup(deps: ChatLookupDeps): ChatLookup {
  const now = deps.now ?? Date.now;
  // The start roster only orients a call, so a list read in the last few seconds
  // is reused: a call start does not wait on the server round trip every time.
  // Only a successful read is kept; a failed one throws and is not cached.
  const rosterCache = new Map<string, { at: number; entries: ChatEntry[] }>();

  // A name or an id that is exactly one of the caller's own is that chat, and an id says which chat by itself:
  // only a name that is neither needs every chat.
  const resolve = async (chat: string, callerChatId: string): Promise<ChatEntry> => {
    const own = namedChats(await deps.chatsUnasked(callerChatId, 'all'), callerChatId);
    const wanted = chat.trim();
    const found = exactChat(own, wanted);
    if (found) return found;
    if (CHAT_ID.test(wanted)) return unlisted(wanted);
    return resolveChat(await deps.listChats(callerChatId, 'all'), chat, callerChatId);
  };

  return {
    resolve,

    async listOpenChats(callerChatId, offset = 0, limit = OPEN_CHATS_PAGE, filter = {}) {
      return openChatsPageText(
        await deps.listChats(callerChatId, 'open'),
        offset,
        limit,
        now(),
        filter,
      );
    },

    async openChatsRoster(callerChatId) {
      const t = now();
      const hit = rosterCache.get(callerChatId);
      if (hit && t - hit.at < ROSTER_CACHE_MS) return openChatsRoster(hit.entries, t);
      const entries = await deps.chatsUnasked(callerChatId, 'open');
      rosterCache.set(callerChatId, { at: t, entries });
      return openChatsRoster(entries, t);
    },

    async findChats(query, callerChatId, scope = 'active') {
      const wantedShelf = (c: ChatEntry): boolean => scope === 'all' || shelfOf(c) === 'active';
      if (words(query).length === 0) {
        const open = nameableChats(await deps.listChats(callerChatId, 'open'));
        const firstPage = (chats: readonly ChatEntry[], filter?: OpenFilter): string =>
          openChatsPageText(chats, 0, OPEN_CHATS_PAGE, now(), filter);
        if (scope === 'all') {
          const visible = firstPage(open);
          return open.some((c) => c.hidden)
            ? `${visible}\n${firstPage(open, { hidden: true })}`
            : visible;
        }
        const others = open.filter((c) => !wantedShelf(c));
        const list = firstPage(open.filter(wantedShelf));
        return others.length === 0
          ? list
          : `${list}\nAlso ${shelfCounts(others)} open chats: call ${FIND_CHATS_TOOL_NAME} with scope all, or ${LIST_OPEN_CHATS_TOOL_NAME} (hidden true for the hidden ones) to page them.`;
      }
      const terms = words(query);
      const scored = namedChats(await deps.listChats(callerChatId, 'all'), callerChatId)
        .map((c) => {
          const hay = words(`${displayName(c)} ${projectOf(c)}`);
          const inProject = words(projectOf(c));
          return {
            c,
            score: terms.filter((t) => hay.some((w) => w.startsWith(t))).length,
            project: terms.some((t) => inProject.some((w) => w.startsWith(t))),
          };
        })
        .filter((x) => x.score > 0);
      const rank = (xs: typeof scored): ChatEntry[] =>
        xs
          .sort(
            (a, b) =>
              SHELVES.indexOf(shelfOf(a.c)) - SHELVES.indexOf(shelfOf(b.c)) ||
              Number(b.project) - Number(a.project) ||
              b.score - a.score ||
              (b.c.lastUpdated ?? 0) - (a.c.lastUpdated ?? 0),
          )
          .map((x) => x.c);
      if (scored.length === 0) return `No chat matches "${query}".`;
      const shown = scored.filter((x) => wantedShelf(x.c));
      const others = scored.map((x) => x.c).filter((c) => !wantedShelf(c));
      if (shown.length === 0) {
        // Hidden, snoozed and archived chats are named only when asked for.
        const verb = others.length === 1 ? 'one does' : 'ones do';
        return `No active chats match "${query}"; ${shelfCounts(others)} ${verb}: call ${FIND_CHATS_TOOL_NAME} with scope all to list them.`;
      }
      return chatListText(
        rank(shown),
        now(),
        others.length > 0
          ? [
              `Also ${shelfCounts(others)} chats match: call ${FIND_CHATS_TOOL_NAME} with scope all.`,
            ]
          : [],
      );
    },

    async chatStatus(chat, callerChatId) {
      const target = await resolve(chat, callerChatId);
      const d = chatDetail(await deps.peekChat(target.chatId, callerChatId));
      const out = [chatLine(target, now())];
      if (d.status) out.push(`Where it stands: ${d.status}`);
      if (d.goal) out.push(`Goal: ${d.goal}`);
      if (d.openTodos.length > 0) out.push(`Still to do: ${d.openTodos.join('; ')}`);
      const recent = d.messages.map((m) => {
        const flat = stripVoiceTag(m.text).replace(/\s+/g, ' ').trim();
        const when = m.at === null ? '' : `[${spokenTime(m.at, now(), accountTimeZone())}] `;
        return `${when}${m.by}: ${flat}`;
      });
      if (recent.length > 0) out.push(`Last messages:\n${recent.join('\n')}`);
      return out.join('\n');
    },
  };
}
