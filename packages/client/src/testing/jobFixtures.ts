import type { Job } from '@patch/wire/jobs';

export function makeJob(over: Partial<Job> & { id: string }): Job {
  return {
    name: over.id,
    enabled: true,
    trigger: { type: 'cron', expression: '0 7 * * 1' },
    filter: null,
    action: { type: 'spawn', hostId: 'h1', folder: '/work', prompt: 'do it' },
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

export function follows(id: string, target: string, over: Partial<Job> = {}): Job {
  return makeJob({ id, trigger: { type: 'follows', jobId: target }, ...over });
}
