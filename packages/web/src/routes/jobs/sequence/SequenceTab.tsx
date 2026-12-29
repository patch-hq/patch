// The Sequence tab: a chain's steps in order, the condition before each, and
// the ways to change it. A sequence is not stored; saving rewrites the
// `follows` triggers of its step jobs (edit.ts, useSequenceSave).

import { NotSentChanges } from '../../../chat/timeline/DeliveryStatus.js';
import { useMemo, useState, type JSX } from 'react';
import { indents } from '../list/jobsView.js';
import { useJobsQuery } from '../list/useJobsQuery.js';
import { openNewJob } from '../list/useRowActions.js';
import {
  applyEdit,
  canSwap,
  NO_EDIT,
  planSave,
  removeStep,
  setCondition,
  swapWithNext,
} from './edit.js';
import { useTabDirty } from '../useTabDirty.js';
import { LoadState } from '../../../components/LoadState.js';
import { useQueryView } from '../../../lib/useQueryView.js';
import { StepRow } from './StepRow.js';
import { useSequenceSave } from './useSequenceSave.js';
import { followsDraft, shortSchedule } from '@patch/client';
import { buildSequences } from '../model/sequences.js';

export function SequenceTab({ head, tabId }: { head: string; tabId: string }): JSX.Element {
  const read = useJobsQuery();
  const { data } = read;
  const { view, retry } = useQueryView(read, read.retry);
  const [edit, setEdit] = useState(NO_EDIT);
  const { saving, save } = useSequenceSave(head, () => setEdit(NO_EDIT));

  const jobs = useMemo(() => data?.jobs ?? [], [data]);
  const shown = useMemo(() => applyEdit(jobs, edit), [jobs, edit]);
  const headJob = shown.find((j) => j.id === head);
  const steps = useMemo(
    () => buildSequences(shown).sequences.find((s) => s.head.id === head)?.steps ?? [],
    [shown, head],
  );
  const indent = useMemo(() => indents(steps), [steps]);
  const plan = planSave(jobs, steps, edit);
  const dirty = plan.patches.length + plan.deletes.length > 0;
  useTabDirty(tabId, dirty);

  if (!headJob) {
    return data === undefined ? (
      <LoadState view={view} failed={{ text: read.error?.message ?? '' }} onRetry={retry} />
    ) : (
      <p className="seq-page">Job not found</p>
    );
  }
  const last = steps[steps.length - 1];

  return (
    <main className="seq-page" data-testid="job-sequence-tab" data-head={head}>
      <NotSentChanges lane={head} />
      <h1 className="seq-title">{headJob.name} sequence</h1>
      <ol className="seq-list">
        <li className="seq-item">
          <div className="seq-step" data-testid={`step-${head}`}>
            <span className="seq-n">1</span>
            <strong className="seq-name">{headJob.name}</strong>
            <span className="seq-when">{shortSchedule(headJob.trigger)}</span>
          </div>
        </li>
        {steps.map((step, i) => (
          <StepRow
            key={step.job.id}
            step={step}
            indent={indent.get(step.job.id) ?? 0}
            canUp={i > 0 && canSwap(steps, i - 1)}
            canDown={canSwap(steps, i)}
            onCondition={(on) => setEdit(setCondition(edit, step, on))}
            onMove={(d) => setEdit(swapWithNext(edit, steps, d < 0 ? i - 1 : i))}
            onRemove={() => setEdit(removeStep(edit, steps, step))}
          />
        ))}
      </ol>
      <button
        type="button"
        className="btn btn-lg"
        data-testid="sequence-add-step"
        onClick={() => openNewJob(followsDraft(last?.job ?? headJob))}
      >
        Add step
      </button>
      <footer className="seq-bar">
        <button
          type="button"
          className="btn btn-primary btn-lg"
          data-testid="sequence-save"
          disabled={!dirty || saving}
          onClick={() => void save(plan)}
        >
          Save
        </button>
      </footer>
    </main>
  );
}
