// What a surface may filter, sort and group a lifecycle view by (spec/04 §
// Lifecycle views). One table read by the desktop and the phone, so a view's
// menus, chips and group headings agree everywhere. Pure data and helpers; no
// surface draws anything here.
import { CHAT_STATUS_STATES } from './events.js';
import type {
  BulkAction,
  ChatQuery,
  ChatQueryFilters,
  ChatSection,
  ChatSortKey,
  CountRange,
  TimeRange,
} from './chat-query.js';

export type FilterKey = keyof ChatQueryFilters;

/** How a filter is edited: pick from options, a time range, a count range, or yes/no. */
export type FilterKind = 'choice' | 'time' | 'count' | 'flag';

export const FILTER_FIELDS: Record<FilterKey, { label: string; kind: FilterKind }> = {
  folders: { label: 'Project', kind: 'choice' },
  hostIds: { label: 'Host', kind: 'choice' },
  statuses: { label: 'Status', kind: 'choice' },
  automation: { label: 'Automation', kind: 'choice' },
  pinned: { label: 'Pinned', kind: 'flag' },
  messages: { label: 'Messages', kind: 'count' },
  archivedAt: { label: 'Archived', kind: 'time' },
  deletedAt: { label: 'Deleted', kind: 'time' },
  lastUserActivity: { label: 'Last activity', kind: 'time' },
  createdAt: { label: 'Created', kind: 'time' },
};

/** The fixed options of the choice filters that have them (projects, hosts and jobs come from the install). */
export const FILTER_OPTIONS: Partial<
  Record<FilterKey, ReadonlyArray<{ id: string; label: string }>>
> = {
  statuses: CHAT_STATUS_STATES.map((id) => ({ id, label: id.replaceAll('_', ' ') })),
  automation: [
    { id: 'any', label: 'From a job' },
    { id: 'none', label: 'Not from a job' },
  ],
};

/** How a sort key's values are bucketed under group headings. */
export type GroupRule = 'month' | 'letter' | 'project' | 'wake' | 'none';

export type SortDir = 'asc' | 'desc';

/** A sort in force: the key and which way it runs. */
export interface SortOrder {
  by: ChatSortKey;
  dir: SortDir;
}

export const SORT_FIELDS: Record<
  ChatSortKey,
  {
    label: string;
    group: GroupRule;
    firstDir: SortDir;
    /** Null when the key runs one way only. */
    dirLabels: Record<SortDir, string> | null;
  }
> = {
  relevance: { label: 'Relevance', group: 'none', firstDir: 'desc', dirLabels: null },
  archivedAt: {
    label: 'Archived',
    group: 'month',
    firstDir: 'desc',
    dirLabels: { desc: 'Newest', asc: 'Oldest' },
  },
  deletedAt: {
    label: 'Deleted',
    group: 'month',
    firstDir: 'desc',
    dirLabels: { desc: 'Newest', asc: 'Oldest' },
  },
  snoozedUntil: {
    label: 'Wakes',
    group: 'wake',
    firstDir: 'asc',
    dirLabels: { desc: 'Latest', asc: 'Soonest' },
  },
  updated: {
    label: 'Updated',
    group: 'month',
    firstDir: 'desc',
    dirLabels: { desc: 'Newest', asc: 'Oldest' },
  },
  lastActivity: {
    label: 'Last activity',
    group: 'month',
    firstDir: 'desc',
    dirLabels: { desc: 'Newest', asc: 'Oldest' },
  },
  created: {
    label: 'Created',
    group: 'month',
    firstDir: 'desc',
    dirLabels: { desc: 'Newest', asc: 'Oldest' },
  },
  name: {
    label: 'Name',
    group: 'letter',
    firstDir: 'asc',
    dirLabels: { desc: 'Z to A', asc: 'A to Z' },
  },
  messages: {
    label: 'Messages',
    group: 'none',
    firstDir: 'desc',
    dirLabels: { desc: 'Most', asc: 'Fewest' },
  },
  project: {
    label: 'Project',
    group: 'project',
    firstDir: 'asc',
    dirLabels: { desc: 'Z to A', asc: 'A to Z' },
  },
};

export interface DateQuickPick {
  id: string;
  label: string;
  range: (now: number) => TimeRange;
}

const startOfDay = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);
const DAY_MS = 86_400_000;

export const DATE_QUICK_PICKS: readonly DateQuickPick[] = [
  { id: 'today', label: 'Today', range: (now) => ({ from: startOfDay(now) }) },
  { id: '7d', label: 'Last 7 days', range: (now) => ({ from: startOfDay(now) - 6 * DAY_MS }) },
  { id: '30d', label: 'Last 30 days', range: (now) => ({ from: startOfDay(now) - 29 * DAY_MS }) },
  {
    id: 'year',
    label: 'This year',
    range: (now) => ({ from: new Date(new Date(now).getFullYear(), 0, 1).getTime() }),
  },
];

export const BULK_ACTION_LABELS: Record<BulkAction, string> = {
  archive: 'Archive',
  unarchive: 'Unarchive',
  delete: 'Delete',
  restore: 'Restore',
  hide: 'Hide',
  show: 'Show',
};

export type ViewKind = 'hidden' | 'archived' | 'snoozed' | 'deleted';

export interface SectionView {
  title: string;
  section: ChatSection;
  /** The order a view opens in, and what the sort menu's first entry is. */
  defaultSort: SortOrder;
  /** What the bulk bar offers; none means rows cannot be selected. */
  bulk: readonly BulkAction[];
  filters: readonly FilterKey[];
  sorts: ReadonlyArray<Exclude<ChatSortKey, 'relevance'>>;
}

const COMMON_FILTERS = [
  'folders',
  'hostIds',
  'lastUserActivity',
  'createdAt',
  'statuses',
  'automation',
  'messages',
  'pinned',
] as const satisfies readonly FilterKey[];
const COMMON_SORTS = ['updated', 'lastActivity', 'created', 'name', 'messages', 'project'] as const;

export const SECTION_VIEWS: Record<ViewKind, SectionView> = {
  archived: {
    title: 'Archived',
    section: 'archived',
    defaultSort: { by: 'archivedAt', dir: 'desc' },
    bulk: ['unarchive', 'delete'],
    filters: ['folders', 'hostIds', 'archivedAt', ...COMMON_FILTERS.slice(2)],
    sorts: ['archivedAt', ...COMMON_SORTS.slice(1)],
  },
  deleted: {
    title: 'Deleted',
    section: 'deleted',
    defaultSort: { by: 'deletedAt', dir: 'desc' },
    bulk: ['restore'],
    filters: ['folders', 'hostIds', 'deletedAt', ...COMMON_FILTERS.slice(2)],
    sorts: ['deletedAt', ...COMMON_SORTS.slice(1)],
  },
  hidden: {
    title: 'Hidden',
    section: 'hidden',
    defaultSort: { by: 'updated', dir: 'desc' },
    bulk: ['show', 'archive', 'delete'],
    filters: COMMON_FILTERS,
    sorts: COMMON_SORTS,
  },
  snoozed: {
    title: 'Snoozed',
    section: 'snoozed',
    defaultSort: { by: 'snoozedUntil', dir: 'asc' },
    bulk: [],
    filters: COMMON_FILTERS,
    sorts: ['snoozedUntil', ...COMMON_SORTS],
  },
};

/** What the chat search across every section can be ordered by, its opening order first. */
export const SEARCH_SORTS: readonly ChatSortKey[] = ['relevance', ...COMMON_SORTS];
export const SEARCH_DEFAULT_SORT: SortOrder = { by: 'relevance', dir: 'desc' };

/** The kinds in the order the sidebar draws their icons. */
export const VIEW_KINDS: readonly ViewKind[] = ['hidden', 'archived', 'snoozed', 'deleted'];

export function isViewKind(v: string | undefined): v is ViewKind {
  return v !== undefined && Object.hasOwn(SECTION_VIEWS, v);
}

/**
 * The order a view's query is in: its own sort, else relevance when there is
 * text to rank by, else the view's default.
 */
export function sortOfView(kind: ViewKind, q: ChatQuery): SortOrder {
  if (q.sort !== undefined) return { by: q.sort.by, dir: q.sort.dir ?? 'desc' };
  return q.text !== undefined ? { by: 'relevance', dir: 'desc' } : SECTION_VIEWS[kind].defaultSort;
}

/** The sort in force as one phrase: "Archived, newest". */
export function sortLabel({ by, dir }: SortOrder): string {
  const { label, dirLabels } = SORT_FIELDS[by];
  return dirLabels === null ? label : `${label}, ${dirLabels[dir].toLowerCase()}`;
}

/** `q` as the server is asked it: the view's default order written out when the user has not chosen one. */
export function viewQuery(kind: ViewKind, q: ChatQuery): ChatQuery {
  if (q.sort !== undefined || q.text !== undefined) return q;
  return { ...q, sort: SECTION_VIEWS[kind].defaultSort };
}

// ---- filters on a query ----

export function withFilter<K extends FilterKey>(
  q: ChatQuery,
  key: K,
  value: NonNullable<ChatQueryFilters[K]>,
): ChatQuery {
  return { ...q, filters: { ...q.filters, [key]: value } };
}

export function withoutFilter(q: ChatQuery, key: FilterKey): ChatQuery {
  const { [key]: _gone, ...rest } = q.filters ?? {};
  const { filters: _old, ...base } = q;
  return Object.keys(rest).length === 0 ? base : { ...base, filters: rest };
}

type Automation = ChatQueryFilters['automation'];
const isAnyOrNone = (id: string): id is 'any' | 'none' => id === 'any' || id === 'none';

/** The options an automation editor ticks for a filter value: `any`, `none`, or each job named. */
export function automationTicks(v: Automation): string[] {
  if (v === undefined) return [];
  return typeof v === 'string' ? [v] : v.jobIds;
}

/**
 * The automation filter made by the ticked options, the latest last. `any` and
 * `none` stand alone and jobs combine, so the latest tick says which it is.
 */
export function automationOfTicks(ids: readonly string[]): Automation {
  const last = ids.at(-1);
  if (last === undefined) return undefined;
  if (isAnyOrNone(last)) return last;
  return { jobIds: ids.filter((id) => !isAnyOrNone(id)) };
}

export interface ActiveFilter {
  key: FilterKey;
  label: string;
  value: string;
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const DAY_YEAR = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long' });
const MONTH_YEAR = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });

export function timeRangeText(r: TimeRange, now: number): string {
  const year = new Date(now).getFullYear();
  const fmt = (ms: number): string =>
    (new Date(ms).getFullYear() === year ? DAY : DAY_YEAR).format(ms);
  if (r.from !== undefined && r.to !== undefined) return `${fmt(r.from)} – ${fmt(r.to)}`;
  return r.from !== undefined ? `From ${fmt(r.from)}` : `Until ${fmt(r.to as number)}`;
}

export function countRangeText(r: CountRange): string {
  if (r.min !== undefined && r.max !== undefined) {
    return r.min === r.max ? `${r.min}` : `${r.min} – ${r.max}`;
  }
  return r.min !== undefined ? `${r.min}+` : `up to ${r.max as number}`;
}

/** The chips for a query's filters, in the table's order. `optionLabel` names a host, project or job id; null (a host not yet named) leaves it out. */
export function activeFilters(
  q: ChatQuery,
  now: number,
  optionLabel: (key: FilterKey, id: string) => string | null = (k, id) =>
    FILTER_OPTIONS[k]?.find((o) => o.id === id)?.label ?? id,
): ActiveFilter[] {
  const f = q.filters;
  if (f === undefined) return [];
  const out: ActiveFilter[] = [];
  for (const key of Object.keys(FILTER_FIELDS) as FilterKey[]) {
    const v = f[key];
    if (v === undefined) continue;
    const { label, kind } = FILTER_FIELDS[key];
    let value: string;
    if (kind === 'time') value = timeRangeText(v as TimeRange, now);
    else if (kind === 'count') value = countRangeText(v as CountRange);
    else if (kind === 'flag') value = v === true ? 'Yes' : 'No';
    else {
      const ids = key === 'automation' ? automationTicks(v as Automation) : (v as string[]);
      value = ids.flatMap((id) => optionLabel(key, id) ?? []).join(', ');
    }
    out.push({ key, label, value });
  }
  return out;
}

// ---- grouping ----

/** The slice of a row a group is worked out from. */
export interface GroupableRow {
  archivedAt?: number;
  deletedAt?: number;
  snoozedUntil?: number | null;
  lastUpdated: number;
  lastUserActivity?: number;
  createdAt?: number;
  name: string | null;
  folder: string;
}

function timeOf(row: GroupableRow, by: ChatSortKey): number | undefined {
  switch (by) {
    case 'archivedAt':
      return row.archivedAt;
    case 'deletedAt':
      return row.deletedAt;
    case 'lastActivity':
      return row.lastUserActivity;
    case 'created':
      return row.createdAt;
    default:
      return row.lastUpdated;
  }
}

const WAKE_GROUPS = ['Today', 'Tomorrow', 'Later'] as const;

/** The group a row sits under when the list is sorted by `by`; `null` is a row with no value. `''` when the sort has no groups. */
export function groupKey(
  row: GroupableRow,
  by: ChatSortKey,
  now: number = Date.now(),
): string | null {
  const rule = SORT_FIELDS[by].group;
  switch (rule) {
    case 'none':
      return '';
    case 'letter': {
      const first = row.name?.trim().charAt(0).toUpperCase();
      if (!first) return null;
      return /[A-Z]/.test(first) ? first : '#';
    }
    case 'project':
      return row.folder;
    case 'wake': {
      const until = row.snoozedUntil;
      if (until === undefined || until === null) return null;
      const day = startOfDay(now);
      return until < day + DAY_MS
        ? WAKE_GROUPS[0]
        : until < day + 2 * DAY_MS
          ? WAKE_GROUPS[1]
          : WAKE_GROUPS[2];
    }
    case 'month': {
      const t = timeOf(row, by);
      if (t === undefined) return null;
      const d = new Date(t);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    }
  }
}

/** What a row with no value for the sort is headed: unrecorded dates predate recording. */
const NULL_GROUP_LABEL: Record<GroupRule, string> = {
  month: 'Earlier',
  letter: 'Unnamed',
  wake: 'Unknown',
  project: 'Unknown',
  none: 'Unknown',
};

/** The heading for a group key; the current year is left off a month. */
export function groupLabel(key: string | null, by: ChatSortKey, now: number): string {
  const rule = SORT_FIELDS[by].group;
  if (key === null) return NULL_GROUP_LABEL[rule];
  if (rule === 'project') {
    return key.split('/').filter(Boolean).pop() ?? key;
  }
  if (!/^\d{4}-\d{2}$/.test(key)) return key;
  const d = new Date(Number(key.slice(0, 4)), Number(key.slice(5)) - 1, 1);
  return (d.getFullYear() === new Date(now).getFullYear() ? MONTH : MONTH_YEAR).format(d);
}
