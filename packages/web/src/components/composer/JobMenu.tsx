import type { JSX, RefObject } from 'react';
import { useJobs } from '../../lib/jobs.js';
import { errorCopy, activeToken, filterJobs, removeBangToken } from '@patch/wire';
import { api } from '../../api/rest.js';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';
import { useUiStore } from '../../stores/uiStore.js';
import { type MenuKeys, useMenuState } from './useMenuState.js';

type Job = { id: string; name: string };

export interface JobMenuState extends MenuKeys {
  jobs: Job[];
  noJobs: boolean;
  error: string | null;
  run(job: Job): void;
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
  const token = activeToken(body, cursorPos, '#');
  const { open, keys, dismiss, reopen } = useMenuState(token?.query ?? null);
  const { data, error } = useJobs<Job>(undefined, open);

  let menu: JobMenuState | null = null;
  if (token !== null && open && (data !== undefined || error !== null)) {
    const jobs = filterJobs(data?.jobs ?? [], token.query);
    const run = (job: Job): void => {
      const { text, cursor } = removeBangToken(body, token, cursorPos);
      applyBody(text, cursor);
      dismiss();
      void api.runJob(job.id).catch((err) => {
        pushError(errorCopy.title('jobNotRun'), { detail: err as Error });
      });
    };
    menu = {
      ...keys(jobs, run),
      jobs,
      noJobs: data?.jobs.length === 0,
      error: error ? (error as Error).message : null,
      run,
    };
  }
  useDismissOnClickOff(menu !== null, [formRef], dismiss);
  return { menu, reopen };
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
