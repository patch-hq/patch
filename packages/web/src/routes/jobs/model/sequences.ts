// Sequences are not stored. A job whose trigger is `follows` is a step after
// the job it follows; a chain is read off those triggers in one pass. A job
// followed by several others branches, and its children keep a stable order
// so the steps do not shuffle between renders.

import type { Job } from '@patch/wire/jobs';
import type { FollowCondition } from '@patch/client';

export interface SequenceStep {
  job: Job;
  on: FollowCondition;
  /** The job this step follows. */
  parentId: string;
  /** Position in the chain, from 1, in reading order (a branch continues the count). */
  number: number;
  depth: number;
}

export interface Sequence {
  head: Job;
  /** Every step after the head, parents before children. */
  steps: SequenceStep[];
}

export type BrokenReason = 'missing-target' | 'cycle';

export interface SequenceSet {
  sequences: Sequence[];
  /** Follows jobs that no head leads to, and why. */
  broken: Map<string, BrokenReason>;
  /** Where each job sits in its sequence, head included (number 0). */
  membership: Map<string, { head: Job; number: number; on: FollowCondition | null }>;
}

const byAge = (a: Job, b: Job): number => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

export function buildSequences(jobs: readonly Job[]): SequenceSet {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const children = new Map<string, Job[]>();
  const broken = new Map<string, BrokenReason>();
  const followers: Job[] = [];

  for (const job of jobs) {
    if (job.trigger.type !== 'follows') continue;
    followers.push(job);
    const target = job.trigger.jobId;
    if (target === job.id || !byId.has(target)) {
      broken.set(job.id, target === job.id ? 'cycle' : 'missing-target');
      continue;
    }
    const list = children.get(target);
    if (list) list.push(job);
    else children.set(target, [job]);
  }
  for (const list of children.values()) list.sort(byAge);

  const sequences: Sequence[] = [];
  const membership: SequenceSet['membership'] = new Map();
  const heads = jobs.filter((j) => j.trigger.type !== 'follows' && children.has(j.id)).sort(byAge);

  for (const head of heads) {
    const steps: SequenceStep[] = [];
    membership.set(head.id, { head, number: 0, on: null });
    const stack = [...(children.get(head.id) ?? [])].reverse().map((job) => ({ job, depth: 1 }));
    for (let next = stack.pop(); next; next = stack.pop()) {
      const { job, depth } = next;
      if (job.trigger.type !== 'follows') continue;
      const step: SequenceStep = {
        job,
        on: job.trigger.on ?? 'success',
        parentId: job.trigger.jobId,
        number: steps.length + 1,
        depth,
      };
      steps.push(step);
      membership.set(job.id, { head, number: step.number, on: step.on });
      for (const c of [...(children.get(job.id) ?? [])].reverse()) {
        stack.push({ job: c, depth: depth + 1 });
      }
    }
    sequences.push({ head, steps });
  }

  // What a head did not reach is a cycle, or hangs off a broken link.
  for (const job of followers) {
    if (!membership.has(job.id) && !broken.has(job.id)) markBroken(job, byId, broken);
  }
  return { sequences, broken, membership };
}

/** Walk up from `job` and give every job on the way the same verdict, so the total work stays linear. */
function markBroken(
  job: Job,
  byId: ReadonlyMap<string, Job>,
  broken: Map<string, BrokenReason>,
): void {
  const path: Job[] = [];
  const seen = new Set<string>();
  let reason: BrokenReason = 'missing-target';
  for (let cur: Job | undefined = job; cur; ) {
    const known = broken.get(cur.id);
    if (known) {
      reason = known;
      break;
    }
    if (seen.has(cur.id)) {
      reason = 'cycle';
      break;
    }
    seen.add(cur.id);
    path.push(cur);
    cur = cur.trigger.type === 'follows' ? byId.get(cur.trigger.jobId) : undefined;
  }
  for (const j of path) broken.set(j.id, reason);
}
