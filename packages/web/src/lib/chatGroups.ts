// Chat grouping + ordering — the single derivation of "the list" the sidebar
// draws (spec/14 § Sidebar), shared with anything that has to reason about that
// order without drawing it (spec/04 § Lifecycle: where archiving the open chat
// takes you next).

import { deriveBadge } from '../stores/chatStore.js';
import type { ChatRow, FolderRosterEntry } from '../stores/types.js';
import { inSnoozedSection } from '@patch/wire';
import { isHidden } from '../stores/types.js';
import { statusOf } from '../stores/types.js';

/**
 * One project in the sidebar. Paths are scoped to their host (spec/04 § Spawn:
 * the same string on two hosts is two directories), so the group is the
 * (host, folder) pair, never the path alone. `key` is that pair as one string,
 * for React keys and the collapsed-state list.
 */
export interface FolderGroup {
  key: string;
  hostId: string;
  folder: string;
  rows: ChatRow[];
  /** The project's chats in the Snoozed section, for its "N snoozed" row. */
  snoozed: ChatRow[];
}

export function folderGroupKey(hostId: string, folder: string): string {
  return `${hostId}\u0000${folder}`;
}

export interface Grouped {
  manager: ChatRow | null;
  pinned: ChatRow[];
  /** Each project's active rows; its snoozed chats are one row under the project, and the Snoozed tab. */
  folders: FolderGroup[];
  archived: ChatRow[];
  /** Soft-deleted chats (spec/04 § Lifecycle → E5). */
  deleted: ChatRow[];
  /** Chats snoozed into the future (spec/04 § Snooze). */
  snoozed: ChatRow[];
  /**
   * Chats running out of the active list (spec/04 § Hidden). Exclusive, like
   * `snoozed`: a hidden chat is drawn here and in none of the active buckets. A
   * chat both hidden and snoozed is drawn here, once — the server's list
   * queries make the same call. FIFO (oldest first), for the same reason as
   * `automations`: these are usually a job's runs, several working at once.
   */
  hidden: ChatRow[];
  /**
   * Every job-spawned chat (spec/08 § Action), regardless of its
   * active/archived/snoozed state — an ADDITIONAL, always-current view, not
   * exclusive with the buckets above (spec/14 § Sidebar — Automations). Soft-
   * deleted chats are excluded (cold storage, same as every other section
   * here). The Manager never appears — they
   * are never job-spawned. FIFO order (oldest first): a run's activity
   * updating while it's already in the list settles it at the BOTTOM rather
   * than jumping it to the top, so watching several runs land doesn't
   * reshuffle everything above them.
   */
  automations: ChatRow[];
  /**
   * Every folder that has ≥1 non-deleted chat — active OR archived — with
   * special-thread folders excluded. Recency-ordered. Backs the Recent folders
   * list (E6): a folder whose chats are ALL archived still appears here as an
   * entry point to start a new chat.
   *
   * Union of `groupChats`'s two inputs: the store's own rows AND the server
   * folder roster passed as the second argument. The roster is what makes the
   * "all archived" half of that promise survive a reload — the store's rows
   * come from `GET /api/chats`, which excludes archived chats.
   */
  recentFolders: Array<{ key: string; hostId: string; folder: string }>;
}

const MANAGER_THREAD_ID = 'thread_manager';

export function isSpecialThread(chatId: string): boolean {
  return chatId === MANAGER_THREAD_ID;
}

/**
 * Every chat in `folder` that an "archive all in project" would move
 * (spec/14 § Sidebar → Folders). Deliberately NOT `grouped.folders[].rows`:
 * `groupChats` buckets pinned and snoozed chats out before the folder list is
 * built, so the drawn rows are only the part of the project that happens to be
 * listed under its header. Archiving just those leaves the pinned and snoozed
 * ones behind — the project looks half-archived, which reads as the archive
 * having silently failed.
 *
 * Excluded: special threads (can't be archived — spec/06), already-archived
 * chats (nothing to do) and soft-deleted chats (cold storage; archiving them
 * would drag them back out of Deleted).
 */
export function chatsInProject(all: ChatRow[], folder: string, hostId: string): ChatRow[] {
  return all
    .filter(
      (c) =>
        c.folder === folder &&
        c.hostId === hostId &&
        !isSpecialThread(c.chatId) &&
        c.status !== 'archived' &&
        c.status !== 'deleted',
    )
    .sort((a, b) => b.lastUpdated - a.lastUpdated || cmpId(a, b));
}

/**
 * How the active list is ordered (spec/14 § Sidebar ordering). `recent` is the
 * time of the last message the user sent (or the chat's creation if they never
 * have) — the only key an agent reply cannot move. `created` is when the chat
 * was made, newest first, and never changes. `name` is case-insensitive A-Z and
 * never changes either.
 */
export type ChatSort = 'recent' | 'created' | 'name' | 'manual';

/** Projects normally follow the chat sort; choosing a concrete value decouples them. */
export type GroupSort = ChatSort | 'same-as-chats';

/** `short` is the sidebar switch's text; `label` is its full name. */
export const CHAT_SORTS: ReadonlyArray<{ value: ChatSort; label: string; short: string }> = [
  { value: 'recent', label: 'Recent', short: 'Recent' },
  { value: 'created', label: 'Created', short: 'Created' },
  { value: 'name', label: 'Name', short: 'Name' },
  { value: 'manual', label: 'Manual', short: 'Manual' },
];

export const DEFAULT_CHAT_SORT: ChatSort = 'recent';

/** Independent choices: how chats order within a project, and how projects order. */
export interface ChatOrdering {
  chatSort: ChatSort;
  groupSort: GroupSort;
  /** Chat ids in the order the user dragged them into; read only by `manual`. */
  manualOrder?: readonly string[];
  /** Folder group keys in the order the user dragged them into; read only by `manual`. */
  folderOrder?: readonly string[];
}

export const DEFAULT_CHAT_ORDERING: ChatOrdering = {
  chatSort: DEFAULT_CHAT_SORT,
  groupSort: 'same-as-chats',
};

function chatLabel(c: ChatRow): string {
  return c.name ?? '';
}

/** Comparator for two chats under `sort`; ends in the chatId tiebreaker. */
function cmpChats(
  sort: ChatSort,
  manualOrder: readonly string[] = [],
): (a: ChatRow, b: ChatRow) => number {
  switch (sort) {
    case 'manual': {
      // Chats the user has never placed (new ones) sit above the placed ones,
      // newest first, so a new chat is never lost at the bottom of the list.
      const pos = new Map(manualOrder.map((id, i) => [id, i] as const));
      return (a, b) => {
        const pa = pos.get(a.chatId);
        const pb = pos.get(b.chatId);
        if (pa === undefined && pb === undefined) {
          return (b.createdAt ?? 0) - (a.createdAt ?? 0) || cmpId(a, b);
        }
        if (pa === undefined) return -1;
        if (pb === undefined) return 1;
        return pa - pb;
      };
    }
    case 'recent':
      return (a, b) => b.lastUserActivity - a.lastUserActivity || cmpId(a, b);
    case 'created':
      return (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || cmpId(a, b);
    case 'name':
      return (a, b) =>
        chatLabel(a).localeCompare(chatLabel(b), undefined, { sensitivity: 'base' }) || cmpId(a, b);
  }
}

/** Comparator for two projects: by the newest row (or, for name, the folder's basename). */
function cmpFolders(
  sort: ChatSort,
  folderOrder: readonly string[] = [],
): (a: FolderGroup, b: FolderGroup) => number {
  const newest = (rows: ChatRow[], key: 'lastUserActivity' | 'createdAt'): number =>
    Math.max(...rows.map((r) => r[key] ?? 0), 0);
  const base = (f: string): string => f.split('/').filter(Boolean).pop() ?? f;
  const pos = new Map(folderOrder.map((k, i) => [k, i] as const));
  const byRecent = (a: FolderGroup, b: FolderGroup): number =>
    newest(b.rows, 'lastUserActivity') - newest(a.rows, 'lastUserActivity') ||
    a.folder.localeCompare(b.folder) ||
    a.hostId.localeCompare(b.hostId);
  return (a, b) => {
    switch (sort) {
      // Projects the user has never placed (new ones) sit above the placed
      // ones, most recent first, so a new project is never lost at the bottom.
      case 'manual': {
        const pa = pos.get(a.key);
        const pb = pos.get(b.key);
        if (pa === undefined && pb === undefined) return byRecent(a, b);
        if (pa === undefined) return -1;
        if (pb === undefined) return 1;
        return pa - pb;
      }
      case 'recent':
        return (
          newest(b.rows, 'lastUserActivity') - newest(a.rows, 'lastUserActivity') ||
          a.folder.localeCompare(b.folder) ||
          a.hostId.localeCompare(b.hostId)
        );
      case 'created':
        return (
          newest(b.rows, 'createdAt') - newest(a.rows, 'createdAt') ||
          a.folder.localeCompare(b.folder) ||
          a.hostId.localeCompare(b.hostId)
        );
      case 'name':
        return (
          base(a.folder).localeCompare(base(b.folder), undefined, { sensitivity: 'base' }) ||
          a.folder.localeCompare(b.folder) ||
          a.hostId.localeCompare(b.hostId)
        );
    }
  };
}

export function groupChats(
  all: ChatRow[],
  folderRoster: FolderRosterEntry[] = [],
  ordering: ChatOrdering = DEFAULT_CHAT_ORDERING,
): Grouped {
  let manager: ChatRow | null = null;
  const pinned: ChatRow[] = [];
  const archived: ChatRow[] = [];
  const deleted: ChatRow[] = [];
  const snoozed: ChatRow[] = [];
  const hidden: ChatRow[] = [];
  const automations: ChatRow[] = [];
  // spec/04 § Snooze: "snoozed" is derived from the clock, so a snooze that
  // lapses simply stops matching — no event needed to bring the chat back.
  const now = Date.now();
  const byFolder = new Map<string, FolderGroup>();
  const folderGroup = (hostId: string, folder: string): FolderGroup => {
    const key = folderGroupKey(hostId, folder);
    let group = byFolder.get(key);
    if (!group) byFolder.set(key, (group = { key, hostId, folder, rows: [], snoozed: [] }));
    return group;
  };
  // Folder → most-recent lastUpdated across its non-deleted chats, for the
  // Recent folders list. Special threads never contribute (E2).
  //
  // Seeded from the server's folder roster BEFORE the store's own rows, because
  // the store alone cannot answer this: the cold-start roster excludes archived
  // chats, so after a reload a folder whose chats are all archived has no row
  // here at all and the folder vanished from Recent projects (Todoist:
  // "archiving the last chat in a project makes the project disappear from the
  // sidebar"). The roster is a FLOOR, not a ceiling — the loop below still
  // raises a folder's recency from a live row, and `deleted` rows still retire
  // a folder outright (handled after the loop).
  const folderRecency = new Map<string, number>();
  const recentRefs = new Map<string, { key: string; hostId: string; folder: string }>();
  const noteRecent = (hostId: string, folder: string, lastUpdated: number): void => {
    const key = folderGroupKey(hostId, folder);
    recentRefs.set(key, { key, hostId, folder });
    folderRecency.set(key, Math.max(folderRecency.get(key) ?? 0, lastUpdated));
  };
  for (const entry of folderRoster) noteRecent(entry.hostId, entry.folder, entry.lastUpdated);
  // Folders retired since the roster was fetched. A soft-delete is the one
  // thing that DOES drop a folder, so a stale roster row must not resurrect it.
  const deletedFolders = new Set<string>();
  const liveFolders = new Set<string>();
  // spec/04 § Provider switches — a thread of linked chats is listed once, as
  // its newest chat; an earlier one is reached from the divider in the chat
  // that continues it. One whose continuation is gone (deleted, or not
  // known here) keeps its own row.
  const continuations = new Set(
    all.filter((c) => c.status !== 'deleted' && c.continuedFrom !== undefined).map((c) => c.chatId),
  );
  for (const c of all) {
    if (c.continuedIn !== undefined && continuations.has(c.continuedIn)) continue;
    // Not drawn until its state says where it belongs (`ChatRow.awaitingState`):
    // a reconnecting host's re-announced archived chats would otherwise flash
    // into the active list and straight back out.
    if (c.awaitingState === true) continue;
    // Special threads are matched by stable chatId — the host emits a
    // lowercase folder-name as `name` and a full filesystem path as `folder`,
    // so neither is a reliable discriminator (spec/06).
    if (c.chatId === MANAGER_THREAD_ID) {
      manager = c;
      continue;
    }
    if (c.status === 'deleted') {
      deleted.push(c);
      if (c.folder) deletedFolders.add(folderGroupKey(c.hostId, c.folder));
      continue;
    }
    // Automations (spec/14 § Sidebar): non-exclusive — deliberately no
    // `continue` here, so a job-spawned chat ALSO falls through to whichever
    // bucket below it belongs in (archived, snoozed, pinned, or a folder).
    if (c.jobId !== null) {
      automations.push(c);
    }
    // A non-deleted chat's folder is a "recent folder" (active or archived).
    if (c.folder) {
      liveFolders.add(folderGroupKey(c.hostId, c.folder));
      noteRecent(c.hostId, c.folder, c.lastUpdated);
    }
    if (c.status === 'archived') {
      archived.push(c);
      continue;
    }
    if (isHidden(c)) {
      hidden.push(c);
      continue;
    }
    if (inSnoozedSection(c, now)) {
      snoozed.push(c);
      if (c.folder) folderGroup(c.hostId, c.folder).snoozed.push(c);
      continue;
    }
    if (c.pinned) {
      pinned.push(c);
      continue;
    }
    folderGroup(c.hostId, c.folder).rows.push(c);
  }
  // Every sort ends in a deterministic tiebreaker (chatId for chats, folder
  // path for folders). Without it, rows that tie on the primary key fall back
  // to Object.values() insertion order, which shifts as the store merges /
  // re-adds rows — so the same data rendered twice could differ (todo Bugs:
  // "Order not consistent in conversation list"). NO FALLBACK to array order.
  // Pinned chats follow the user's drag order whatever the chat sort; a chat
  // pinned since (not yet placed) sits on top, most recently pinned first.
  const pinPos = new Map((ordering.manualOrder ?? []).map((id, i) => [id, i] as const));
  pinned.sort((a, b) => {
    const pa = pinPos.get(a.chatId);
    const pb = pinPos.get(b.chatId);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return 1;
    if (pb !== undefined) return -1;
    return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || cmpId(a, b);
  });
  // Folders ordered by most-recent USER activity within folder (spec/14 §
  // Sidebar ordering) — the user's own last send on each chat, or its
  // creation, never an agent reply, a status change, a job tick or a
  // finished turn. Unread/needs-you is shown by the badge (deriveBadge),
  // not by position, so there is no separate floating rank here any more.
  const folderCmp = cmpFolders(
    ordering.groupSort === 'same-as-chats' ? ordering.chatSort : ordering.groupSort,
    ordering.folderOrder,
  );
  const folders = Array.from(byFolder.values())
    .map((group) => {
      group.rows.sort(cmpChats(ordering.chatSort, ordering.manualOrder));
      return group;
    })
    .sort(folderCmp);
  archived.sort((a, b) => b.lastUpdated - a.lastUpdated || cmpId(a, b));
  deleted.sort((a, b) => b.lastUpdated - a.lastUpdated || cmpId(a, b));
  // Soonest to wake, first.
  snoozed.sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || cmpId(a, b));
  // FIFO — oldest first, so a run updating LANDS AT THE BOTTOM instead of
  // jumping to the top (Todoist: "Load chats bottom up so you don't get a
  // jarring effect as it loads it all in and keeps going down"). Automations
  // is watched live while several webhook/cron-spawned chats are working at
  // once — most-recent-first meant every activity tick reshuffled a run to
  // the top and shoved every row below it down, repeatedly, while a batch was
  // in flight. Same rationale as `sortAttentionQueue` below: a row already in
  // the list rejoining the back of it on update, rather than cutting to the
  // front, is what makes the list stop reshuffling out from under you.
  automations.sort((a, b) => a.lastUpdated - b.lastUpdated || cmpId(a, b));
  // Hidden: chats still working lead (FIFO, as above); settled ones follow,
  // most recent first, so a stale finished run (12 days old) sinks to the
  // bottom instead of heading the list.
  const hiddenLive = (c: ChatRow): boolean =>
    statusOf(c) === 'running' || statusOf(c) === 'waiting_for_user';
  hidden.sort((a, b) => {
    const la = hiddenLive(a);
    const lb = hiddenLive(b);
    if (la !== lb) return la ? -1 : 1;
    return (la ? a.lastUpdated - b.lastUpdated : b.lastUpdated - a.lastUpdated) || cmpId(a, b);
  });
  // Recent folders: most-recently-active first, but ONLY folders that aren't
  // already shown above as an open Folders section or a pinned chat — otherwise
  // the same folder is listed twice. Recent folders then reads as "other
  // folders you could start a chat in" (e.g. folders whose chats are all
  // archived).
  // A folder soft-deleted since the roster was fetched drops out — but only if
  // nothing else still lives in it (deleting ONE chat in a busy folder must not
  // retire the whole folder).
  for (const folder of deletedFolders) {
    if (!liveFolders.has(folder)) folderRecency.delete(folder);
  }
  const shownFolders = new Set<string>(byFolder.keys());
  for (const p of pinned) if (p.folder) shownFolders.add(folderGroupKey(p.hostId, p.folder));
  const recentFolders = Array.from(folderRecency.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key]) => recentRefs.get(key)!)
    .filter((ref) => !shownFolders.has(ref.key));
  return {
    manager,
    pinned,
    folders,
    archived,
    deleted,
    snoozed,
    hidden,
    automations,
    recentFolders,
  };
}

/**
 * "Needs attention" (todo: "Add a mode showing just what needs attention and no
 * other chats — i.e. chats that have finished."). A chat needs attention when
 * its badge is `done` (the agent finished and produced new output you haven't
 * seen) or `permission` (the agent paused on a yes/no). A `working` chat is
 * still going — not yet finished — and a `read` chat has already been seen, so
 * neither needs attention.
 */
export function needsAttention(row: ChatRow): boolean {
  const badge = deriveBadge(row);
  // A thread the agent left on a QUESTION is paused on the user and needs an
  // answer to move — it needs attention even once seen (patch/todo.md § Features
  // to add — "Current status": distinguish a question from a merely-stopped
  // thread). A `complete` thread is just stopped and can be picked up any time,
  // so it only surfaces via the normal done/permission badges.
  // `errored` is here for a reason that would otherwise bite silently: adding
  // the errored badge took failed chats OUT of `done`, and without this line
  // they would have dropped out of the attention queue altogether — the exact
  // opposite of the point. A chat whose work did not happen is the strongest
  // possible claim on attention.
  // `background` and `monitoring` are deliberately NOT here, for the same
  // reason `working` is not: a chat with a background command still running,
  // or a self-wake armed, has not finished, so it is not yet a result to look
  // at. It rejoins the queue as `done` the moment it has something new to show.
  // A `report` is the agent electing to say this chat is worth the user's
  // attention (spec/04 § Current status) — the only sidebar state it chooses
  // for itself. Leaving it out would mean the one thing an overnight job did
  // deliberately to be noticed was the one thing the attention filter hid.
  return (
    badge === 'done' ||
    badge === 'permission' ||
    badge === 'errored' ||
    badge === 'signin' ||
    row.statusKind === 'report'
  );
}

/** How the sidebar's active chats are grouped: by project, by status, or under the user's tasks. */
export type SidebarGrouping = 'project' | 'status' | 'tasks';

export const SIDEBAR_GROUPINGS: ReadonlyArray<{ value: SidebarGrouping; label: string }> = [
  { value: 'project', label: 'Group by project' },
  { value: 'status', label: 'Group by status' },
  { value: 'tasks', label: 'Group by task' },
];

/**
 * The grouping actually drawn. `tasks` needs the experimental switch: with it
 * off a stored `tasks` choice is kept (so turning the switch back on restores
 * it) but the project grouping is what is drawn (spec/14 § Tasks view).
 */
export function effectiveGrouping(stored: SidebarGrouping, tasksOn: boolean): SidebarGrouping {
  return stored === 'tasks' && !tasksOn ? 'project' : stored;
}

export const DEFAULT_SIDEBAR_GROUPING: SidebarGrouping = 'project';

/** One status heading in the by-status grouping. */
export interface StatusGroup {
  key: string;
  label: string;
  /** The badge the heading's icon is drawn from. */
  icon: 'errored' | 'permission' | 'done' | 'working' | 'read';
  rows: ChatRow[];
}

const STATUS_GROUP_DEFS: ReadonlyArray<Pick<StatusGroup, 'key' | 'label' | 'icon'>> = [
  { key: 'status:failed', label: 'Failed', icon: 'errored' },
  { key: 'status:waiting', label: 'Waiting on you', icon: 'permission' },
  { key: 'status:ready', label: 'Ready to review', icon: 'done' },
  { key: 'status:working', label: 'Working', icon: 'working' },
  { key: 'status:done', label: 'Done', icon: 'read' },
];

/**
 * Re-bucket the project groups' rows by status — Failed, Waiting on you, Ready
 * to review (finished, unread), Working, Done (finished, read). Each row lands
 * in exactly one bucket, driven off the same `deriveBadge` as the row's own
 * icon; empty buckets are dropped. Order within a bucket is the order the rows
 * had across the project groups.
 */
export function groupByStatus(folders: readonly FolderGroup[]): StatusGroup[] {
  const buckets = new Map<string, ChatRow[]>(STATUS_GROUP_DEFS.map((d) => [d.key, []]));
  for (const row of folders.flatMap((f) => f.rows)) {
    const badge = deriveBadge(row);
    const key = matchesStateFilter(row, 'failed')
      ? 'status:failed'
      : matchesStateFilter(row, 'waiting')
        ? 'status:waiting'
        : matchesStateFilter(row, 'working')
          ? 'status:working'
          : badge === 'done' || commandsOnlyBackground(row)
            ? 'status:ready'
            : 'status:done';
    buckets.get(key)?.push(row);
  }
  return STATUS_GROUP_DEFS.map((d) => ({ ...d, rows: buckets.get(d.key) ?? [] })).filter(
    (g) => g.rows.length > 0,
  );
}

/**
 * An idle chat whose only background work is commands — no sub-agent among
 * them. It has said its piece, so it is Ready to review; a chat with an agent
 * still going is not. Needs a POSITIVE `runningAgents === 0`: unknown
 * (`null`/absent, an older host) stays Working rather than guessing.
 */
function commandsOnlyBackground(row: ChatRow): boolean {
  return deriveBadge(row) === 'background' && row.runningAgents === 0;
}

/** The states the sidebar can be filtered down to (spec/14 § Sidebar). */
export type ChatStateFilter = 'all' | 'failed' | 'working' | 'waiting' | 'done';

/** Every `ChatStateFilter` value — used to validate a persisted one on load. */
export const CHAT_STATE_FILTERS: readonly ChatStateFilter[] = [
  'all',
  'failed',
  'working',
  'waiting',
  'done',
];

/**
 * Does this row belong in the list under the chosen state filter?
 *
 * Filtering by state exists because a failure used to be invisible: dozens of
 * chats read as finished while their last word was "You've hit your monthly
 * spend limit". Being able to ask the list "show me what failed" is how that
 * stops needing to be noticed by accident.
 *
 * Driven off the same `deriveBadge` the row's own icon uses, so what you filter
 * for and what you see on the row can never disagree.
 */
export function matchesStateFilter(row: ChatRow, filter: ChatStateFilter): boolean {
  if (filter === 'all') return true;
  const badge = deriveBadge(row);
  // A chat the server has not given a status yet is in no state filter: the
  // surface does not assume one (spec/05 § Chat status).
  const pending = row.chatStatus === undefined;
  switch (filter) {
    case 'failed':
      return badge === 'errored';
    case 'working':
      // `background` and `monitoring` both belong here, not under `done`. The
      // chat is idle in the sense that no turn is in flight, but either a
      // sub-agent it launched is still running (a chat with only background
      // COMMANDS running is Ready instead), or it has a self-wake
      // armed and will check back on its own — asking the list for what is
      // working and being shown only mid-turn chats would hide exactly the
      // work that is easiest to forget about, since nothing about it is on
      // screen.
      return (
        badge === 'working' ||
        // Held rather than finished (spec/14 § Status badges).
        badge === 'paused' ||
        badge === 'away' ||
        badge === 'agents' ||
        (badge === 'background' && !commandsOnlyBackground(row)) ||
        badge === 'monitoring'
      );
    case 'waiting':
      // Anything paused ON THE USER, as the server says: a permission prompt or
      // an agent that stopped on a question (both `waiting_for_user`).
      return badge === 'permission' || badge === 'signin';
    case 'done':
      // Waiting-on-you chats are ready too: they have responded and the next
      // move is the user's, so Ready is the whole queue of things to look at.
      return (
        !pending &&
        (badge === 'done' ||
          badge === 'read' ||
          commandsOnlyBackground(row) ||
          badge === 'permission')
      );
  }
}

/**
 * Orders an already-filtered needs-attention list the same way the main chat
 * list is ordered: by the user's own last activity, newest first, chatId as the
 * tiebreak. Nothing an agent does (a reply, a status change, a permission
 * prompt appearing) changes that key, so a row never moves under the pointer
 * while the queue is being worked through.
 */
export function sortAttentionQueue(rows: readonly ChatRow[]): ChatRow[] {
  return [...rows].sort((a, b) => b.lastUserActivity - a.lastUserActivity || cmpId(a, b));
}

/**
 * Stable, data-only tiebreaker for two chat rows — by chatId. Used as the final
 * comparator on every chat sort so ties never resolve to insertion order.
 */
function cmpId(a: ChatRow, b: ChatRow): number {
  return a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0;
}

/**
 * Where to go when `archivedIds` leave the active list while `currentChatId` is
 * the open chat (spec/04 § Lifecycle). Resolved against the order the sidebar
 * draws — pinned first, then each folder group top to bottom — so "next" is the
 * row the user can see below the one they just archived. `null` means nothing
 * active is left to open.
 *
 * Call this BEFORE flipping the rows to archived: the answer is a position in
 * the list as it still stands.
 *
 * `attentionOnly` mirrors the needs-attention filter, so archiving down a
 * filtered list walks that list. The open chat itself is kept in the order even
 * when the filter would drop it — you can open a chat the filter hides, and its
 * position is still where "next" starts from.
 */
export function nextChatAfterArchive(
  all: ChatRow[],
  currentChatId: string,
  archivedIds: readonly string[],
  attentionOnly: boolean,
  ordering: ChatOrdering = DEFAULT_CHAT_ORDERING,
): string | null {
  const { pinned, folders } = groupChats(all, [], ordering);
  const rows = [...pinned, ...folders.flatMap((f) => f.rows)];
  const order = (
    attentionOnly ? rows.filter((c) => needsAttention(c) || c.chatId === currentChatId) : rows
  ).map((c) => c.chatId);
  const leaving = new Set(archivedIds);
  // idx < 0 means the open chat has no row of its own (it is snoozed, hidden,
  // or a special thread): slice(0) then scans the whole list, making "next" its
  // top.
  const idx = order.indexOf(currentChatId);
  const below = order.slice(idx + 1).find((id) => !leaving.has(id));
  if (below !== undefined) return below;
  const above = order
    .slice(0, Math.max(idx, 0))
    .reverse()
    .find((id) => !leaving.has(id));
  return above ?? null;
}

/**
 * ⌘↑ / ⌘↓ — the chat `delta` rows from `currentChatId` in the order the sidebar
 * draws them (`order` is the selection store's drawn order: hidden, snoozed,
 * archived, collapsed and filtered-out rows are not in it). Wraps at the ends.
 * With no open chat in the list, ⌘↓ goes to the first row and ⌘↑ to the last.
 * `null` when nothing is drawn.
 */
export function stepVisibleChat(
  order: readonly string[],
  currentChatId: string | null,
  delta: number,
): string | null {
  if (order.length === 0) return null;
  const idx = currentChatId ? order.indexOf(currentChatId) : -1;
  if (idx < 0) return (delta > 0 ? order[0] : order[order.length - 1]) ?? null;
  return order[(idx + delta + order.length) % order.length] ?? null;
}

/**
 * The drawn order of the Pinned and project lists at one moment, kept so the
 * list can hold still while the pointer is over it.
 */
export interface FrozenOrder {
  pinned: string[];
  folders: string[];
  rows: Record<string, string[]>;
}

export function captureOrder(g: Pick<Grouped, 'pinned' | 'folders'>): FrozenOrder {
  return {
    pinned: g.pinned.map((c) => c.chatId),
    folders: g.folders.map((f) => f.key),
    rows: Object.fromEntries(g.folders.map((f) => [f.key, f.rows.map((r) => r.chatId)])),
  };
}

/** Stable re-order by a frozen id list; ids it never saw (new rows) lead, in their own order. */
function byFrozen<T>(items: T[], id: (t: T) => string, order: readonly string[] | undefined): T[] {
  if (!order) return items;
  const rank = new Map(order.map((k, i) => [k, i]));
  const unseen = items.filter((t) => !rank.has(id(t)));
  const seen = items
    .filter((t) => rank.has(id(t)))
    .sort((a, b) => rank.get(id(a))! - rank.get(id(b))!);
  return [...unseen, ...seen];
}

/**
 * Fresh row data in the frozen order: a row's badge and name keep updating, but
 * nothing moves while the pointer is over the list. The order catches up when
 * it leaves.
 */
export function applyFrozenOrder<G extends Pick<Grouped, 'pinned' | 'folders'>>(
  g: G,
  frozen: FrozenOrder,
): G {
  return {
    ...g,
    pinned: byFrozen(g.pinned, (c) => c.chatId, frozen.pinned),
    folders: byFrozen(g.folders, (f) => f.key, frozen.folders).map((f) => ({
      ...f,
      rows: byFrozen(f.rows, (r) => r.chatId, frozen.rows[f.key]),
    })),
  };
}

/** An open task with the chat rows drawn under it. */
export interface TaskGroup {
  id: string;
  areaId: string;
  name: string;
  rows: ChatRow[];
}

/** An area with its tasks, in the server's order. */
export interface TaskAreaGroup {
  id: string;
  name: string;
  tasks: TaskGroup[];
}

export interface TasksView {
  areas: TaskAreaGroup[];
  /** Active chats in no (open) task, in the order the project groups listed them. */
  unsorted: ChatRow[];
}

/**
 * Re-bucket the active chats under the user's areas and tasks (spec/14 §
 * Tasks view). `pinned` rows that are in a task are drawn under it, so they are
 * returned in `pinnedInTask` for the caller to take out of Pinned; pinned rows
 * in no task stay in Pinned and are not Unsorted. Rows inside a task keep the
 * chat list's order (pinned first, then the folders' own order). A chat id the
 * list does not hold is simply not drawn; a task whose area is missing is not
 * drawn either.
 */
export function groupByTasks(
  pinned: readonly ChatRow[],
  folders: readonly FolderGroup[],
  areas: ReadonlyArray<{ id: string; name: string }>,
  tasks: ReadonlyArray<{ id: string; areaId: string; name: string; chatIds: readonly string[] }>,
): TasksView & { pinnedInTask: Set<string> } {
  const taskOf = new Map<string, string>();
  for (const t of tasks) for (const id of t.chatIds) if (!taskOf.has(id)) taskOf.set(id, t.id);
  const rowsByTask = new Map<string, ChatRow[]>(tasks.map((t) => [t.id, []]));
  const unsorted: ChatRow[] = [];
  const pinnedInTask = new Set<string>();
  for (const row of pinned) {
    const tid = taskOf.get(row.chatId);
    if (tid !== undefined) {
      rowsByTask.get(tid)?.push(row);
      pinnedInTask.add(row.chatId);
    }
  }
  for (const row of folders.flatMap((f) => f.rows)) {
    const tid = taskOf.get(row.chatId);
    if (tid !== undefined) rowsByTask.get(tid)?.push(row);
    else unsorted.push(row);
  }
  return {
    areas: areas.map((a) => ({
      id: a.id,
      name: a.name,
      tasks: tasks
        .filter((t) => t.areaId === a.id)
        .map((t) => ({
          id: t.id,
          areaId: t.areaId,
          name: t.name,
          rows: rowsByTask.get(t.id) ?? [],
        })),
    })),
    unsorted,
    pinnedInTask,
  };
}
