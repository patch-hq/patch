// A stand-in for the server's chat query in the dev harness (`?chats=N`): N
// archived chats answered through POST /api/chats/query, /api/chats/bulk and
// GET /api/chats/counts, with the same shapes, paging and refusals, so the
// lifecycle views can be driven at scale in a real browser. A few hidden chats
// stand beside them for the Hidden view. `window.__chatsServer`
// lets a spec do what another surface would: take chats out of the section.
import type { BulkRequest, ChatQuery, ChatQueryFilters, TimeRange } from '@patch/wire';
import { announceChatsMoved } from './lib/chatsMoved.js';

interface Row {
  chatId: string;
  name: string;
  folder: string;
  status: 'archived' | 'active';
  hidden: boolean;
  pinned: boolean;
  pinnedAt: number | null;
  archivedAt: number;
  createdAt: number;
  lastUpdated: number;
  lastUserActivity: number;
  messageCount: number;
  hostId: string;
  permissionMode: 'auto';
  preview: null;
  jobId: null;
  disabled: false;
}

const DAY = 86_400_000;
const HIDDEN = 5;
const FOLDERS = ['/work/patch', '/work/cadence', '/home/garden', '/home/recipes', '/work/forage'];
const WORDS = [
  'sync',
  'deploy',
  'tidy',
  'spike',
  'flaky',
  'release',
  'plan',
  'fix',
  'ship',
  'trace',
];

function seed(count: number, now: number): Row[] {
  return Array.from({ length: count }, (_v, i) => ({
    chatId: `arch-${i}`,
    name: `${WORDS[i % WORDS.length]} ${WORDS[(i * 7) % WORDS.length]} ${i}`,
    folder: FOLDERS[i % FOLDERS.length]!,
    status: i >= count - HIDDEN ? 'active' : 'archived',
    hidden: i >= count - HIDDEN,
    pinned: i % 50 === 0,
    pinnedAt: i % 50 === 0 ? now - i : null,
    archivedAt: now - i * (DAY / 4),
    createdAt: now - (i + 30) * (DAY / 4),
    lastUpdated: now - i * (DAY / 4),
    lastUserActivity: now - i * (DAY / 4),
    messageCount: (i * 13) % 97,
    hostId: 'h1',
    permissionMode: 'auto',
    preview: null,
    jobId: null,
    disabled: false,
  }));
}

const inRange = (v: number | undefined, r: TimeRange): boolean =>
  v !== undefined && (r.from === undefined || v >= r.from) && (r.to === undefined || v <= r.to);

function passes(r: Row, q: ChatQuery): boolean {
  const sections = Array.isArray(q.section) ? q.section : [q.section];
  const here = r.hidden ? 'hidden' : r.status === 'archived' ? 'archived' : 'active';
  if (!sections.includes(here)) return false;
  if (
    q.text !== undefined &&
    !q.text
      .toLowerCase()
      .split(/\s+/)
      .every((w) => r.name.includes(w))
  ) {
    return false;
  }
  const f: ChatQueryFilters = q.filters ?? {};
  if (f.folders && !f.folders.includes(r.folder)) return false;
  if (f.pinned !== undefined && f.pinned !== r.pinned) return false;
  if (f.messages) {
    if (f.messages.min !== undefined && r.messageCount < f.messages.min) return false;
    if (f.messages.max !== undefined && r.messageCount > f.messages.max) return false;
  }
  if (f.archivedAt && !inRange(r.archivedAt, f.archivedAt)) return false;
  if (f.createdAt && !inRange(r.createdAt, f.createdAt)) return false;
  if (f.lastUserActivity && !inRange(r.lastUserActivity, f.lastUserActivity)) return false;
  return true;
}

function keyOf(r: Row, by: string): number | string {
  switch (by) {
    case 'archivedAt':
      return r.archivedAt;
    case 'created':
      return r.createdAt;
    case 'lastActivity':
      return r.lastUserActivity;
    case 'name':
      return r.name;
    case 'messages':
      return r.messageCount;
    case 'project':
      return r.folder.split('/').pop()!;
    default:
      return r.lastUpdated;
  }
}

function ordered(rows: Row[], q: ChatQuery): Row[] {
  const by = q.sort?.by ?? 'updated';
  const sign = (q.sort?.dir ?? 'desc') === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = keyOf(a, by);
    const y = keyOf(b, by);
    return x === y ? a.chatId.localeCompare(b.chatId) : (x < y ? -1 : 1) * sign;
  });
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function installChatQueryStub(count: number): void {
  const now = Date.now();
  const rows = seed(count, now);
  const select = (q: ChatQuery): Row[] =>
    ordered(
      rows.filter((r) => passes(r, q)),
      q,
    );

  (window as unknown as { __chatsServer: unknown }).__chatsServer = {
    rows,
    /** What another surface does: unarchive `n` chats, then say so. */
    unarchive(n: number): void {
      for (const r of rows.filter((x) => !x.hidden && x.status === 'archived').slice(0, n)) {
        r.status = 'active';
      }
      announceChatsMoved();
    },
  };

  const prev = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, window.location.origin).pathname;
    const body = (): unknown => JSON.parse(String(init?.body ?? 'null'));
    if (path === '/api/chats/folders') {
      return Promise.resolve(
        json({ folders: FOLDERS.map((folder) => ({ folder, hostId: 'h1', lastUpdated: now })) }),
      );
    }
    if (path === '/api/chats/counts') {
      const hidden = rows.filter((r) => r.hidden).length;
      const archived = rows.filter((r) => !r.hidden && r.status === 'archived').length;
      return Promise.resolve(json({ archived, hidden, snoozed: 0, deleted: 0, automations: 0 }));
    }
    if (path === '/api/chats/query' && init?.method === 'POST') {
      const { query, limit, cursor } = body() as {
        query: ChatQuery;
        limit: number;
        cursor?: string;
      };
      const all = select(query);
      const start = Number(cursor ?? 0);
      const end = Math.min(start + limit, all.length);
      return Promise.resolve(
        json({
          chats: limit === 0 ? [] : all.slice(start, end),
          total: all.length,
          nextCursor: limit > 0 && end < all.length ? String(end) : null,
        }),
      );
    }
    if (path === '/api/chats/bulk' && init?.method === 'POST') {
      const { action, target } = body() as BulkRequest;
      let chosen: Row[];
      if ('ids' in target) {
        chosen = rows.filter((r) => target.ids.includes(r.chatId));
      } else {
        const matching = select(target.query);
        if (matching.length !== target.expectedTotal) {
          return Promise.resolve(json({ error: 'total_changed', total: matching.length }, 409));
        }
        const except = new Set(target.except);
        chosen = matching.filter((r) => !except.has(r.chatId));
      }
      if (action === 'unarchive') for (const r of chosen) r.status = 'active';
      else if (action === 'show') for (const r of chosen) r.hidden = false;
      else if (action === 'delete') for (const r of chosen) rows.splice(rows.indexOf(r), 1);
      announceChatsMoved();
      return Promise.resolve(json({ done: chosen.length, skipped: [] }));
    }
    return prev(input, init);
  }) as typeof window.fetch;
}
