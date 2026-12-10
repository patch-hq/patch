import { describe, expect, it } from 'vitest';
import {
  jobsDescriptor,
  jobsPath,
  parseJobsPath,
  runFromSearch,
  type JobsTarget,
} from '../routes.js';
import { tabKey } from '../../../stores/layoutStore.js';

const targets: JobsTarget[] = [
  { tab: 'list' },
  { tab: 'editor', jobId: 'j 1' },
  { tab: 'runs', jobId: 'j1' },
  { tab: 'prompt', jobId: 'new' },
  { tab: 'sequence', headId: 'h1' },
];

describe('job routes', () => {
  it.each(targets)('round-trips %o', (t) => {
    expect(parseJobsPath(jobsPath(t))).toEqual(t);
  });
  it('lands a ?run= link on the runs tab', () => {
    expect(jobsPath({ tab: 'runs', jobId: 'j1' }, 42)).toBe('/jobs/j1/runs?run=42');
    expect(runFromSearch('?run=42')).toBe(42);
    expect(runFromSearch('')).toBeNull();
    expect(runFromSearch('?run=x')).toBeNull();
  });
  it('rejects paths that are not a job tab', () => {
    expect(parseJobsPath('/chats/c1')).toBeNull();
    expect(parseJobsPath('/jobs/j1/other')).toBeNull();
    expect(parseJobsPath('/jobs/a/runs/extra')).toBeNull();
  });
  it('gives every target its own tab identity', () => {
    const keys = targets.map((t) => tabKey(jobsDescriptor(t)));
    expect(new Set(keys).size).toBe(targets.length);
  });
});
