// The URL for every job tab, in both directions. One table, so a link, a
// notification, the layout store and handover all agree on where a tab lives.

import type { TabDescriptor } from '../../stores/layoutStore.js';

export type JobsTarget =
  | { tab: 'list' }
  | { tab: 'editor'; jobId: string }
  | { tab: 'runs'; jobId: string }
  | { tab: 'prompt'; jobId: string }
  | { tab: 'sequence'; headId: string };

const enc = encodeURIComponent;

export function jobsPath(t: JobsTarget, runTs?: number): string {
  switch (t.tab) {
    case 'list':
      return '/jobs';
    case 'editor':
      return `/jobs/${enc(t.jobId)}`;
    case 'runs':
      return `/jobs/${enc(t.jobId)}/runs${runTs !== undefined ? `?run=${String(runTs)}` : ''}`;
    case 'prompt':
      return `/jobs/${enc(t.jobId)}/prompt`;
    case 'sequence':
      return `/jobs/sequence/${enc(t.headId)}`;
  }
}

/** The tab a /jobs URL stands for; null when the path is not under /jobs. */
export function parseJobsPath(pathname: string): JobsTarget | null {
  const [head, a, b, ...rest] = pathname.split('/').filter(Boolean);
  if (head !== 'jobs' || rest.length > 0) return null;
  if (a === undefined) return { tab: 'list' };
  const id = decodeURIComponent(a);
  if (id === 'sequence' && b !== undefined)
    return { tab: 'sequence', headId: decodeURIComponent(b) };
  if (b === undefined) return { tab: 'editor', jobId: id };
  if (b === 'runs') return { tab: 'runs', jobId: id };
  if (b === 'prompt') return { tab: 'prompt', jobId: id };
  return null;
}

/** The `?run=` timestamp a notification link carries, or null. */
export function runFromSearch(search: string): number | null {
  const raw = new URLSearchParams(search).get('run');
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function jobsDescriptor(t: JobsTarget): TabDescriptor {
  switch (t.tab) {
    case 'list':
      return { kind: 'page', page: 'jobs' };
    case 'editor':
      return { kind: 'page', page: 'job', jobId: t.jobId };
    case 'runs':
      return { kind: 'page', page: 'job-runs', jobId: t.jobId };
    case 'prompt':
      return { kind: 'page', page: 'job-prompt', jobId: t.jobId };
    case 'sequence':
      return { kind: 'page', page: 'sequence', headId: t.headId };
  }
}
