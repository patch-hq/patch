// Editing a sequence is editing the `follows` triggers of its step jobs and
// nothing else. An edit is a set of replacement triggers plus the steps taken
// out; the page shows the jobs with the edit laid over them, and a save writes
// only what differs from the server.

import type { FollowsTrigger, Job } from '@patch/wire/jobs';
import type { FollowCondition } from '@patch/client';
import { type SequenceStep } from '../model/sequences.js';

export interface Edit {
  triggers: Readonly<Record<string, FollowsTrigger>>;
  /** Step jobs the save deletes. */
  removed: readonly string[];
}

export const NO_EDIT: Edit = { triggers: {}, removed: [] };

const follow = (jobId: string, on: FollowCondition): FollowsTrigger => ({
  type: 'follows',
  jobId,
  on,
});

export function applyEdit(jobs: readonly Job[], edit: Edit): Job[] {
  const gone = new Set(edit.removed);
  return jobs.flatMap((job) => {
    if (gone.has(job.id)) return [];
    const trigger = edit.triggers[job.id];
    return [trigger ? { ...job, trigger } : job];
  });
}

export function setCondition(edit: Edit, step: SequenceStep, on: FollowCondition): Edit {
  return { ...edit, triggers: { ...edit.triggers, [step.job.id]: follow(step.parentId, on) } };
}

const childrenOf = (steps: readonly SequenceStep[], id: string): SequenceStep[] =>
  steps.filter((s) => s.parentId === id);

/**
 * Two neighbouring steps can trade places only inside a straight stretch: the
 * first has no other follower and the second leads on to at most one. Anything
 * else is a branch, and branches keep their order.
 */
export function canSwap(steps: readonly SequenceStep[], i: number): boolean {
  const a = steps[i];
  const b = steps[i + 1];
  if (!a || !b || b.parentId !== a.job.id) return false;
  return childrenOf(steps, a.job.id).length === 1 && childrenOf(steps, b.job.id).length <= 1;
}

/** Steps `i` and `i + 1` trade places. The conditions stay with their positions. */
export function swapWithNext(edit: Edit, steps: readonly SequenceStep[], i: number): Edit {
  const a = steps[i];
  const b = steps[i + 1];
  if (!a || !b || !canSwap(steps, i)) throw new Error(`steps ${i} and ${i + 1} cannot swap`);
  const triggers = {
    ...edit.triggers,
    [b.job.id]: follow(a.parentId, a.on),
    [a.job.id]: follow(b.job.id, b.on),
  };
  for (const c of childrenOf(steps, b.job.id)) triggers[c.job.id] = follow(a.job.id, c.on);
  return { ...edit, triggers };
}

/** The step is deleted and whatever followed it follows what it followed. */
export function removeStep(edit: Edit, steps: readonly SequenceStep[], step: SequenceStep): Edit {
  const triggers = { ...edit.triggers };
  for (const c of childrenOf(steps, step.job.id)) triggers[c.job.id] = follow(step.parentId, c.on);
  return { triggers, removed: [...edit.removed, step.job.id] };
}

export interface SavePlan {
  /** Jobs to re-point, head outwards, so no write ever leaves a loop behind it. */
  patches: { job: Job; trigger: FollowsTrigger }[];
  deletes: Job[];
}

const same = (a: Job['trigger'], b: Job['trigger']): boolean =>
  a.type === 'follows' &&
  b.type === 'follows' &&
  a.jobId === b.jobId &&
  (a.on ?? 'success') === (b.on ?? 'success');

/** What has to be written: `steps` are the edited steps, `original` the jobs as the server has them. */
export function planSave(
  original: readonly Job[],
  steps: readonly SequenceStep[],
  edit: Edit,
): SavePlan {
  const byId = new Map(original.map((j) => [j.id, j]));
  const patches = steps.flatMap((s) => {
    const was = byId.get(s.job.id);
    const trigger = edit.triggers[s.job.id];
    return was && trigger && !same(was.trigger, trigger) ? [{ job: was, trigger }] : [];
  });
  const deletes = edit.removed.flatMap((id) => byId.get(id) ?? []);
  return { patches, deletes };
}
