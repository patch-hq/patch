// Sequences are read off `follows` triggers (model/sequences), never stored:
// each chain is its first job and its numbered steps. A step whose chain does
// not reach a first job is shown beside them with the reason.

import type { JSX, MouseEvent } from 'react';
import type { Sequence } from '../model/sequences.js';
import { JobRow, type RowStep } from './JobRow.js';
import { indents, type JobsView, type ListJob } from './jobsView.js';

interface Props {
  sequences: JobsView['sequences'];
  broken: JobsView['broken'];
  onToggle(id: string, enabled: boolean): void;
  onMenu(id: string, e: MouseEvent<HTMLElement>): void;
}

const CONDITION = { success: 'On success', any: 'Always' } as const;
const REASON = { 'missing-target': 'Parent missing', cycle: 'Loop' } as const;

function stepOf(
  { number, on, job }: Sequence['steps'][number],
  indent: Map<string, number>,
): RowStep {
  return { number: number + 1, on: CONDITION[on], indent: indent.get(job.id) ?? 0 };
}

export function SequencesSection({
  sequences,
  broken,
  onToggle,
  onMenu,
}: Props): JSX.Element | null {
  if (sequences.length === 0 && broken.length === 0) return null;
  return (
    <section data-testid="jobs-sequences">
      <h2 className="jl-group">Sequences</h2>
      {sequences.map((s) => {
        const indent = indents(s.steps);
        return (
          <ul key={s.head.id} className="jl sq" data-testid={`sequence-${s.head.id}`}>
            <JobRow job={s.head as ListJob} onToggle={onToggle} onMenu={onMenu} />
            {s.steps.map((st) => (
              <JobRow
                key={st.job.id}
                job={st.job as ListJob}
                step={stepOf(st, indent)}
                onToggle={onToggle}
                onMenu={onMenu}
              />
            ))}
          </ul>
        );
      })}
      {broken.length > 0 ? (
        <ul className="jl sq" data-testid="sequences-broken">
          {broken.map(({ job, reason }) => (
            <JobRow
              key={job.id}
              job={job}
              note={REASON[reason as keyof typeof REASON]}
              onToggle={onToggle}
              onMenu={onMenu}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
