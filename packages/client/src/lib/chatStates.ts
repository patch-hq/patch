import { deriveBadge } from '@patch/wire';
import type { ChatRow } from '../chat/row.js';

/** How the sidebar's active chats are grouped: by project, by status, or under the user's tasks. */
export type SidebarGrouping = 'project' | 'status' | 'tasks';

export const SIDEBAR_GROUPINGS: ReadonlyArray<{ value: SidebarGrouping; label: string }> = [
  { value: 'project', label: 'Project' },
  { value: 'status', label: 'Status' },
  { value: 'tasks', label: 'Tasks' },
];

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
 * Re-bucket rows by status — Failed, Waiting on you, Ready
 * to review (finished, unread), Working, Done (finished, read). Each row lands
 * in exactly one bucket, driven off the same `deriveBadge` as the row's own
 * icon; empty buckets are dropped. Order within a bucket is the order the rows
 * arrived in.
 */
export function groupByStatus(rows: readonly ChatRow[]): StatusGroup[] {
  const buckets = new Map<string, ChatRow[]>(STATUS_GROUP_DEFS.map((d) => [d.key, []]));
  for (const row of rows) {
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
