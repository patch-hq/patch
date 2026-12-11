// The Chats tab's list as one flat array (spec/15 ## Chats tab). Which chat is
// in which section and in what order is the roster index's; this keeps the chats
// the view wants, groups them and lays them out, in one pass. Pure, so the whole
// layout is a table of inputs and outputs.
//
// Chats of one group are drawn as one card: each row, and the project's
// "snoozed" line, carries its place in the card (first, middle, last) rather
// than being nested, so the list stays flat and the FlatList can virtualise it.

import { projectLabel } from '@patch/wire';
import { byProject, roster, type Project } from '../stores/rosterIndex';
import type { ChatRow } from '../stores/types';
import { matchesQuery } from './chatFilter';
import { groupByStatus } from './statusGroups';
import { matchesStateFilter, type ChatStateFilter } from './stateFilter';
import { buildTaskEntries, taskEntryKey, type TaskListEntry } from './tasksGrouping';

export type CardPos = 'only' | 'first' | 'middle' | 'last';

/** The place of item `i` of `n` in its card. */
export function cardPos(i: number, n: number): CardPos {
  return n === 1 ? 'only' : i === 0 ? 'first' : i === n - 1 ? 'last' : 'middle';
}

export type ListEntry =
  | { kind: 'manager'; chatId: string }
  | { kind: 'drafts' }
  /** A project's header carries the project, for the actions that act on the whole of it. */
  | { kind: 'header'; key: string; label: string; project?: Project }
  | { kind: 'row'; chatId: string; pos: CardPos }
  | { kind: 'snoozed-line'; project: Project; count: string; back: string; pos: CardPos }
  | { kind: 'tasks'; entry: TaskListEntry }
  /** Recent folders, less the `shown` ones that already have a card. */
  | { kind: 'recent'; shown: readonly string[] }
  | { kind: 'empty'; reason: 'chats' | 'search' | 'unread' | 'state' };

/** What the Tasks grouping reads besides the rows (spec/15 § Tasks grouping). */
export type TasksInput = Omit<Parameters<typeof buildTaskEntries>[0], 'chatIds' | 'narrowed'>;

export type Grouping = { by: 'project' } | { by: 'status' } | { by: 'tasks'; input: TasksInput };

export interface ListInput {
  rows: Readonly<Record<string, ChatRow>>;
  /** The search field's text; empty when not searching. */
  query: string;
  /** The Unread view's predicate (the row being read is held in it), or null when that view is off. */
  unread: ((row: ChatRow) => boolean) | null;
  stateFilter: ChatStateFilter;
  grouping: Grouping;
  /** Whether the Manager card is on. It answers the search and nothing else. */
  manager: boolean;
  /** Whether any new-chat draft has text. */
  drafts: boolean;
  /** Host names by host id, for the host a project name needs to tell it from another host's. */
  hostNames: Record<string, string>;
}

export function buildList(input: ListInput): ListEntry[] {
  const { rows, query, unread, stateFilter, grouping } = input;
  const filtering = query.trim() !== '' || unread !== null || stateFilter !== 'all';
  const keep = (id: string): boolean => {
    const row = rows[id]!;
    return (
      matchesQuery(row, query) &&
      (unread === null || unread(row)) &&
      matchesStateFilter(row, stateFilter)
    );
  };

  const out: ListEntry[] = [];
  const card = (
    ids: readonly string[],
    line?: { project: Project; count: string; back: string },
  ): void => {
    const n = ids.length + (line === undefined ? 0 : 1);
    ids.forEach((chatId, i) => out.push({ kind: 'row', chatId, pos: cardPos(i, n) }));
    if (line !== undefined) out.push({ kind: 'snoozed-line', ...line, pos: cardPos(n - 1, n) });
  };

  const managerId = roster.manager();
  if (input.manager && managerId !== null && matchesQuery(rows[managerId]!, query)) {
    out.push({ kind: 'manager', chatId: managerId });
  }
  if (input.drafts && !filtering) out.push({ kind: 'drafts' });

  const pinned = roster.pinned().filter(keep);
  if (pinned.length > 0) {
    out.push({ kind: 'header', key: 'pinned', label: 'Pinned' });
    card(pinned);
  }

  const folders = roster
    .folders()
    .map(([project, ids]): [Project, string[]] => [project, ids.filter(keep)])
    .filter(([, ids]) => ids.length > 0);
  let shown = pinned.length;
  for (const [, ids] of folders) shown += ids.length;
  const carded: string[] = [];

  switch (grouping.by) {
    case 'project': {
      // A project whose chats are all snoozed has no rows of its own, but keeps its card.
      const snoozedOnly = filtering
        ? []
        : roster
            .snoozedFolders()
            .filter((p) => !folders.some(([{ key }]) => key === p.key))
            .map((p): [Project, string[]] => [p, []]);
      const projects = [...folders, ...snoozedOnly].sort(([a], [b]) => byProject(a, b));
      const shownProjects = projects.map(([p]) => p);
      for (const [project, ids] of projects) {
        const line = filtering ? null : roster.projectSnooze(project);
        out.push({
          key: `p:${project.key}`,
          kind: 'header',
          label:
            project.folder === ''
              ? '(no folder)'
              : projectLabel(project.folder, project.hostId, shownProjects, input.hostNames),
          ...(project.folder === '' ? {} : { project }),
        });
        card(ids, line === null ? undefined : { project, ...line });
        carded.push(project.key);
      }
      break;
    }
    case 'status':
      for (const g of groupByStatus(folders.flatMap(([, ids]) => ids.map((id) => rows[id]!)))) {
        out.push({ kind: 'header', key: g.key, label: g.label });
        card(g.rows.map((r) => r.chatId));
      }
      break;
    case 'tasks':
      for (const entry of buildTaskEntries({
        ...grouping.input,
        chatIds: folders.flatMap(([, ids]) => ids),
        narrowed: filtering,
      })) {
        out.push({ kind: 'tasks', entry });
      }
      break;
  }

  if (shown === 0 && !out.some((e) => e.kind === 'snoozed-line')) {
    out.push({
      kind: 'empty',
      reason:
        query.trim() !== '' ? 'search' : unread !== null ? 'unread' : filtering ? 'state' : 'chats',
    });
  }
  if (!filtering && grouping.by === 'project') out.push({ kind: 'recent', shown: carded });
  return out;
}

export function entryKey(e: ListEntry): string {
  switch (e.kind) {
    case 'row':
    case 'manager':
      return `r-${e.chatId}`;
    case 'header':
      return `h-${e.key}`;
    case 'snoozed-line':
      return `sl-${e.project.key}`;
    case 'tasks':
      return taskEntryKey(e.entry);
    default:
      return e.kind;
  }
}
