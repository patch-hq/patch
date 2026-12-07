import { useEffect, useState, type JSX, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { errorCopy } from '@patch/wire';
import { api } from '../../api/rest.js';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';
import { activeBangToken, filterJobs, removeBangToken } from '../../lib/jobToken.js';
import { useUiStore } from '../../stores/uiStore.js';

type Job = { id: string; name: string };

export interface JobMenuState {
  jobs: Job[];
  size: number;
  noJobs: boolean;
  activeIndex: number;
  error: string | null;
  setIndex(i: number): void;
  move(delta: number): void;
  /** Runs the highlighted job. */
  pick(): void;
  run(job: Job): void;
  dismiss(): void;
}

interface Options {
  body: string;
  cursorPos: number;
  formRef: RefObject<HTMLElement | null>;
  /** Writes the text with the `#token` removed back into the draft and parks the caret. */
  applyBody(text: string, cursor: number): void;
}

/** The `#` menu: picking a job runs it now and removes the token; no chat turn is sent. */
export function useJobMenu({ body, cursorPos, formRef, applyBody }: Options) {
  const pushError = useUiStore((s) => s.pushError);
  const token = activeBangToken(body, cursorPos);
  const [dismissed, setDismissed] = useState(false);
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [token?.query]);
  const { data, error } = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.listJobs() as Promise<{ jobs: Job[] }>,
    enabled: token !== null && !dismissed,
  });

  let menu: JobMenuState | null = null;
  if (token !== null && !dismissed && (data !== undefined || error !== null)) {
    const jobs = filterJobs(data?.jobs ?? [], token.query);
    const activeIndex = Math.min(index, Math.max(0, jobs.length - 1));
    const active = jobs[activeIndex];
    const run = (job: Job): void => {
      const { text, cursor } = removeBangToken(body, token, cursorPos);
      applyBody(text, cursor);
      setDismissed(true);
      void api.runJob(job.id).catch((err) => {
        pushError(errorCopy.title('jobNotRun'), { detail: (err as Error).message });
      });
    };
    menu = {
      jobs,
      size: jobs.length,
      noJobs: data?.jobs.length === 0,
      activeIndex,
      error: error ? (error as Error).message : null,
      setIndex,
      move: (delta) => setIndex((i) => (i + delta + jobs.length) % jobs.length),
      dismiss: () => setDismissed(true),
      pick: () => active && run(active),
      run,
    };
  }
  useDismissOnClickOff(menu !== null, [formRef], () => setDismissed(true));
  return { menu, reopen: () => setDismissed(false) };
}

export function JobMenu({ menu }: { menu: JobMenuState }): JSX.Element {
  return (
    <div className="composer-skill-popover">
      <div className="composer-skill-menu" data-testid="composer-job-menu" role="listbox">
        {menu.error ? (
          <p className="composer-skill-error" data-testid="composer-job-error">
            {menu.error}
          </p>
        ) : menu.jobs.length === 0 ? (
          <p className="composer-skill-empty" data-testid="composer-job-empty">
            {menu.noJobs ? 'No jobs' : 'No matching job'}
          </p>
        ) : (
          menu.jobs.map((job, i) => (
            <button
              key={job.id}
              type="button"
              role="option"
              aria-selected={i === menu.activeIndex}
              className={`composer-skill-option${i === menu.activeIndex ? ' active' : ''}`}
              data-testid={`composer-job-option-${job.id}`}
              onMouseMove={() => menu.setIndex(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                menu.run(job);
              }}
            >
              <span className="composer-skill-option-row">
                <span className="composer-skill-slash" aria-hidden>
                  !
                </span>
                {job.name}
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
