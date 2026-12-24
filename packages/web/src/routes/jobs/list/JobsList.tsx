// The Jobs tab: search, one Filter menu, New job, then the jobs grouped by
// their group, the sequences, and links to what is archived or finished.
// The jobs query is the one source; the filter and sort live in uiStore so
// they survive leaving the tab.

import { jobsCopy, useLoad } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { webhookPreset } from '@patch/wire/jobs';
import { useAddresses } from '../editor/useAddresses.js';
import { useCallback, useDeferredValue, useMemo, useState, type JSX, type MouseEvent } from 'react';
import { ContextMenu, useContextMenu } from '../../../components/ContextMenu.js';
import { LoadState } from '../../../components/LoadState.js';
import { hasUnsetModelJob, jobModels } from '../../../lib/jobFilter.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { ArchivedLinks } from './ArchivedLinks.js';
import { JobRow } from './JobRow.js';
import { JobsToolbar } from './JobsToolbar.js';
import { buildView, sequencesOf } from './jobsView.js';
import { SequencesSection } from './SequencesSection.js';
import { useJobsQuery } from './useJobsQuery.js';
import { useRowActions } from './useRowActions.js';

export function JobsList(): JSX.Element {
  const sort = useUiStore((s) => s.jobsSort);
  const setSort = useUiStore((s) => s.setJobsSort);
  const filter = useUiStore((s) => s.jobsFilter);
  const setFilter = useUiStore((s) => s.setJobsFilter);
  const [query, setQuery] = useState('');
  const actions = useRowActions();
  const menu = useContextMenu();
  const [menuId, setMenuId] = useState<string | null>(null);

  const { data } = useJobsQuery();
  const { view: load, retry } = useLoad(jobsCopy());

  const jobs = useMemo(() => data?.jobs ?? [], [data]);
  const set = useMemo(() => sequencesOf(jobs), [jobs]);
  // Typing stays responsive on a long list: the rows catch up when the input is idle.
  const needle = useDeferredValue(query);
  const { addresses } = useAddresses();
  const senders = useMemo(
    () =>
      new Map(
        addresses.flatMap((a) => {
          const label = webhookPreset(a.preset)?.label;
          return label ? [[a.id, label] as const] : [];
        }),
      ),
    [addresses],
  );
  const view = useMemo(
    () => buildView(jobs, set, needle, filter, sort, senders),
    [jobs, set, needle, filter, sort, senders],
  );

  const { openAt, close } = menu;
  const onMenu = useCallback(
    (id: string, e: MouseEvent<HTMLElement>): void => {
      setMenuId(id);
      openAt(e);
    },
    [openAt],
  );
  const menuJob = menuId === null ? undefined : jobs.find((j) => j.id === menuId);

  const row = { onToggle: actions.toggle, onMenu };
  const headed =
    view.groups.length > 1 || view.groups[0]?.group != null || view.sequences.length > 0;
  const nothing = view.matched === 0 ? (jobs.length === 0 ? 'No jobs' : 'No matches') : null;

  return (
    <main className="jl-page" data-testid="jobs-route">
      <JobsToolbar
        query={query}
        setQuery={setQuery}
        filter={filter}
        setFilter={setFilter}
        sort={sort}
        setSort={setSort}
        models={jobModels(jobs)}
        hasUnsetModel={hasUnsetModelJob(jobs)}
      />
      {load === 'shown' ? null : (
        <LoadState
          view={load}
          failed={errorCopy.title('loadListFailed')}
          onRetry={() => void retry()}
        />
      )}
      {nothing && load === 'shown' ? (
        <p className="jl-empty" data-testid={jobs.length === 0 ? 'jobs-empty' : 'jobs-no-matches'}>
          {nothing}
        </p>
      ) : null}
      {view.groups.map((g) => (
        <section key={g.group ?? '\u0000'} data-testid={`jobs-group-${g.group ?? 'ungrouped'}`}>
          {headed ? <h2 className="jl-group">{g.group ?? 'Ungrouped'}</h2> : null}
          <ul className="jl" data-testid="jobs-list">
            {g.jobs.map((job) => (
              <JobRow key={job.id} job={job} {...row} />
            ))}
          </ul>
        </section>
      ))}
      <SequencesSection sequences={view.sequences} broken={view.broken} {...row} />
      <ArchivedLinks archived={view.archived} finished={view.finished} {...row} />
      <ContextMenu
        anchor={menuJob ? menu.anchor : null}
        items={menuJob ? actions.menu(menuJob, set.membership.has(menuJob.id)) : []}
        onClose={close}
        label="Job actions"
        testId="job-menu"
      />
    </main>
  );
}
