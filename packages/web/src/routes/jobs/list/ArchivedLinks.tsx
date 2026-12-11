import type { JSX, MouseEvent } from 'react';
import { useUiStore } from '../../../stores/uiStore.js';
import { JobRow } from './JobRow.js';
import type { ListJob } from './jobsView.js';

interface Props {
  archived: ListJob[];
  finished: ListJob[];
  onToggle(id: string, enabled: boolean): void;
  onMenu(id: string, e: MouseEvent<HTMLElement>): void;
}

/** Archived and finished one-off jobs: counted links at the bottom that open their rows in place. */
export function ArchivedLinks({ archived, finished, ...row }: Props): JSX.Element | null {
  const archivedOpen = useUiStore((s) => s.archivedJobsOpen);
  const setArchivedOpen = useUiStore((s) => s.setArchivedJobsOpen);
  const finishedOpen = useUiStore((s) => s.expiredJobsOpen);
  const setFinishedOpen = useUiStore((s) => s.setExpiredJobsOpen);
  if (archived.length === 0 && finished.length === 0) return null;

  const part = (
    key: string,
    label: string,
    jobs: ListJob[],
    open: boolean,
    set: (v: boolean) => void,
  ): JSX.Element | null =>
    jobs.length === 0 ? null : (
      <div key={key} data-testid={`jobs-${key}`}>
        <button
          type="button"
          className="jl-link"
          aria-expanded={open}
          data-testid={`jobs-${key}-toggle`}
          onClick={() => set(!open)}
        >
          {label} ({jobs.length})
        </button>
        {open ? (
          <ul className="jl" data-testid={`jobs-list-${key}`}>
            {jobs.map((job) => (
              <JobRow key={job.id} job={job} {...row} />
            ))}
          </ul>
        ) : null}
      </div>
    );

  return (
    <footer className="jl-footer">
      {part('archived', 'Archived', archived, archivedOpen, setArchivedOpen)}
      {part('finished', 'Finished one-offs', finished, finishedOpen, setFinishedOpen)}
    </footer>
  );
}
