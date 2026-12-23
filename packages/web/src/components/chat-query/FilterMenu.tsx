// The Filter menu: each filter the view offers, with what it is set to; picking
// one opens its editor in place (spec/14 § Lifecycle views).
import { hostNameOf, usePresenceStore } from '@patch/client';
import { useMemo, useState, type JSX } from 'react';
import { useSidebarStore } from '../../stores/sidebarStore.js';
import { ChevronLeft } from 'lucide-react';
import {
  FILTER_FIELDS,
  FILTER_OPTIONS,
  activeFilters,
  automationOfTicks,
  automationTicks,
  folderName,
  withFilter,
  withoutFilter,
  type ChatQuery,
  type CountRange,
  type FilterKey,
  type SectionView,
  type TimeRange,
} from '@patch/wire';
import { useJobs } from '../../lib/jobs.js';
import { CountEditor, ChoiceEditor, DateRangeEditor, type Option } from './FilterEditors.js';
import { QueryMenu } from './QueryMenu.js';

/** The automation options after `any` and `none`: every job, by name. */
function useJobOptions(): Option[] {
  const jobs = useJobs().data?.jobs;
  return useMemo(
    () =>
      (jobs ?? [])
        .map((j) => ({ id: j.id, label: j.name }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [jobs],
  );
}

/** What a filter's chips and editor call a project, a host or a job. */
export function useOptionLabels(): (key: FilterKey, id: string) => string {
  const hosts = usePresenceStore((s) => s.hosts);
  const jobs = useJobOptions();
  return (key, id) => {
    if (key === 'folders') return folderName(id);
    if (key === 'hostIds') return hostNameOf(hosts[id], id);
    const options =
      key === 'automation' ? [...(FILTER_OPTIONS.automation ?? []), ...jobs] : FILTER_OPTIONS[key];
    return options?.find((o) => o.id === id)?.label ?? id;
  };
}

function useChoiceOptions(key: FilterKey): readonly Option[] {
  const roster = useSidebarStore((s) => s.folderRoster);
  const hosts = usePresenceStore((s) => s.hosts);
  const jobs = useJobOptions();
  return useMemo(() => {
    if (key === 'folders') {
      return [...new Set(roster.map((r) => r.folder))]
        .sort((a, b) => folderName(a).localeCompare(folderName(b)))
        .map((id) => ({ id, label: folderName(id) }));
    }
    if (key === 'hostIds') {
      return Object.values(hosts).map((h) => ({
        id: h.hostId,
        label: hostNameOf(h, h.hostId),
      }));
    }
    if (key === 'pinned') {
      return [
        { id: 'true', label: 'Pinned' },
        { id: 'false', label: 'Not pinned' },
      ];
    }
    if (key === 'automation') return [...(FILTER_OPTIONS.automation ?? []), ...jobs];
    return FILTER_OPTIONS[key] ?? [];
  }, [key, roster, hosts, jobs]);
}

const SINGLE: readonly FilterKey[] = ['pinned'];

function choiceOf(q: ChatQuery, key: FilterKey): string[] {
  if (key === 'automation') return automationTicks(q.filters?.automation);
  const v = q.filters?.[key];
  if (v === undefined) return [];
  if (typeof v === 'boolean') return [String(v)];
  return Array.isArray(v) ? v : [];
}

function withChoice(q: ChatQuery, key: FilterKey, ids: string[]): ChatQuery {
  if (ids.length === 0) return withoutFilter(q, key);
  if (key === 'pinned') return withFilter(q, 'pinned', ids[0] === 'true');
  if (key === 'automation') return withFilter(q, 'automation', automationOfTicks(ids)!);
  return withFilter(q, key as 'folders' | 'hostIds' | 'statuses', ids);
}

function Editor({
  field,
  query,
  onChange,
  now,
}: {
  field: FilterKey;
  query: ChatQuery;
  onChange: (q: ChatQuery) => void;
  now: number;
}): JSX.Element {
  const options = useChoiceOptions(field);
  const kind = FILTER_FIELDS[field].kind;
  const set = (value: unknown): void =>
    onChange(
      value === undefined
        ? withoutFilter(query, field)
        : withFilter(query, field as 'createdAt', value as TimeRange),
    );
  if (kind === 'time') {
    return (
      <DateRangeEditor
        value={query.filters?.[field] as TimeRange | undefined}
        now={now}
        onChange={set}
      />
    );
  }
  if (kind === 'count') {
    return <CountEditor value={query.filters?.messages as CountRange | undefined} onChange={set} />;
  }
  return (
    <ChoiceEditor
      options={options}
      selected={choiceOf(query, field)}
      multi={!SINGLE.includes(field)}
      onChange={(ids) => onChange(withChoice(query, field, ids))}
    />
  );
}

/** The menu's content: the list of filters, or one filter's editor. Closing the menu forgets which. */
function FilterPanel({
  view,
  query,
  onChange,
  close,
}: {
  view: SectionView;
  query: ChatQuery;
  onChange: (q: ChatQuery) => void;
  close: () => void;
}): JSX.Element {
  const [editing, setEditing] = useState<FilterKey | null>(null);
  const label = useOptionLabels();
  const now = Date.now();
  const set = new Map(activeFilters(query, now, label).map((f) => [f.key, f.value]));
  if (editing !== null) {
    return (
      <>
        <button
          type="button"
          className="cq-item cq-back"
          data-testid="cq-filter-back"
          onClick={() => setEditing(null)}
        >
          <ChevronLeft size={14} aria-hidden />
          <span>{FILTER_FIELDS[editing].label}</span>
        </button>
        <Editor field={editing} query={query} onChange={onChange} now={now} />
      </>
    );
  }
  return (
    <>
      {view.filters.map((key) => (
        <button
          key={key}
          type="button"
          className="cq-item"
          data-testid={`cq-filter-${key}`}
          onClick={() => setEditing(key)}
        >
          <span>{FILTER_FIELDS[key].label}</span>
          <span className="cq-item-value">{set.get(key) ?? 'Any'}</span>
        </button>
      ))}
      <div className="cq-foot">
        <button
          type="button"
          className="cq-link"
          data-testid="cq-filter-clear"
          disabled={set.size === 0}
          onClick={() => {
            const { filters: _f, ...rest } = query;
            onChange(rest);
          }}
        >
          Clear all
        </button>
        <button type="button" className="cq-link" onClick={close}>
          Done
        </button>
      </div>
    </>
  );
}

export function FilterMenu({
  view,
  query,
  onChange,
}: {
  view: SectionView;
  query: ChatQuery;
  onChange: (q: ChatQuery) => void;
}): JSX.Element {
  return (
    <QueryMenu label="Filter" testId="cq-filter" active={query.filters !== undefined}>
      {(close) => <FilterPanel view={view} query={query} onChange={onChange} close={close} />}
    </QueryMenu>
  );
}
