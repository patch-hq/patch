import type { JSX } from 'react';
import type { JobListEntry } from '@patch/wire/jobs';
import { formatDateTime } from '../../../lib/formatDateTime.js';
import { useSenderLabel } from '../editor/useAddresses.js';
import { shortSchedule } from '../model/schedule.js';

function facts(job: JobListEntry, sender: string | undefined): Array<[string, string]> {
  const { action } = job;
  const out: Array<[string, string]> = [
    ['Schedule', shortSchedule(job.trigger, undefined, sender)],
  ];
  // Absent for event-triggered and switched-off jobs; null when a schedule has nothing due.
  if (job.nextFireAt !== undefined) {
    out.push(['Next run', job.nextFireAt === null ? 'None' : formatDateTime(job.nextFireAt)]);
  }
  if (action.type === 'script') out.push(['Skill', 'Script']);
  else if ('skill' in action && action.skill) out.push(['Skill', action.skill]);
  if ('folder' in action && action.folder)
    out.push(['Folder', action.folder.split('/').pop() ?? action.folder]);
  return out;
}

export function JobFacts({ job }: { job: JobListEntry }): JSX.Element {
  const sender = useSenderLabel(job.trigger);
  return (
    <dl className="job-facts" data-testid="job-facts">
      {facts(job, sender).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
