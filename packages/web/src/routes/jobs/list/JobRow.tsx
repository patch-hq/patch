// One aligned row: state dot + name, schedule, what runs, last run, switch, menu.
// A sequence step swaps the schedule, switch and menu for its number and condition.

import { NotSentChanges } from '../../../chat/timeline/DeliveryStatus.js';
import { memo, type JSX, type MouseEvent } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { OpenableLink } from '../../../components/OpenableLink.js';
import { Toggle } from '../../../components/Toggle.js';
import { useSenderLabel } from '../editor/useAddresses.js';
import { jobDot } from '../model/status.js';
import { whatRuns, type ListJob } from './jobsView.js';
import { shortSchedule, relativeTime } from '@patch/client';

export interface RowStep {
  number: number;
  /** "On success" or "Always". */
  on: string;
  /** Levels in, for a step that hangs off a branch. */
  indent: number;
}

interface Props {
  job: ListJob;
  step?: RowStep | undefined;
  /** Shown in place of the schedule, for a job that cannot fire. */
  note?: string | undefined;
  onToggle(id: string, enabled: boolean): void;
  onMenu(id: string, e: MouseEvent<HTMLElement>): void;
}

export const JobRow = memo(function JobRow({
  job,
  step,
  note,
  onToggle,
  onMenu,
}: Props): JSX.Element {
  const sender = useSenderLabel(job.trigger);
  const dot = jobDot(job, job.latestRun);
  const dead = job.archived === true || job.expiredAt !== undefined;
  const last = job.latestRun ? relativeTime(job.latestRun.ts) : 'Never';
  return (
    <li
      className={`jr${job.enabled ? '' : ' off'}${step ? ' step' : ''}`}
      style={step ? { ['--indent' as string]: step.indent } : undefined}
      data-testid={`job-${job.id}`}
      onContextMenuCapture={(e) => {
        e.stopPropagation();
        onMenu(job.id, e);
      }}
    >
      <span className="jr-name">
        <span
          className={`dot ${dot.state}`}
          role="img"
          aria-label={dot.tooltip}
          title={dot.tooltip}
          data-testid={`job-dot-${job.id}`}
        />
        {step ? <span className="jr-n">{step.number}</span> : null}
        <OpenableLink
          opens={{ kind: 'jobRuns', jobId: job.id }}
          className="jr-link"
          data-testid={`job-link-${job.id}`}
        >
          {job.name}
        </OpenableLink>
      </span>
      {step ? (
        <span className="jr-when">{step.on}</span>
      ) : (
        <span className={`jr-when${note ? ' warn' : ''}`} data-testid={`job-trigger-${job.id}`}>
          {note ?? shortSchedule(job.trigger, undefined, sender)}
        </span>
      )}
      <span className="jr-what" data-testid={`job-what-${job.id}`}>
        {step ? '' : whatRuns(job)}
      </span>
      <span className="jr-last" data-testid={`job-last-${job.id}`}>
        {last}
      </span>
      {step ? null : (
        <>
          <Toggle
            checked={job.enabled}
            disabled={dead}
            onChange={(next) => onToggle(job.id, next)}
            ariaLabel={`Enable ${job.name}`}
            testid={`job-toggle-${job.id}`}
          />
          <button
            type="button"
            className="icon-btn jr-more"
            aria-label="Job actions"
            aria-haspopup="menu"
            data-testid={`job-more-${job.id}`}
            onClick={(e) => onMenu(job.id, e)}
          >
            <MoreHorizontal size={18} aria-hidden />
          </button>
        </>
      )}
      <NotSentChanges lane={job.id} />
    </li>
  );
});
