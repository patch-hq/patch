import { describe, expect, it } from 'vitest';
import { JOB_ID_REGEX, JobCreateBody, jobIdFromUuid } from '../src/jobs.js';

const body = {
  name: 'watch',
  trigger: { type: 'cron', expression: '0 9 * * *' },
  action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
};

describe('job ids', () => {
  it('makes an id the server takes from any uuid, a different one for each', () => {
    const uuids = [
      '00000000-0000-0000-0000-000000000000',
      '00000000-0000-0000-0000-000000000001',
      'ffffffff-ffff-ffff-ffff-ffffffffffff',
      crypto.randomUUID(),
    ];
    const ids = uuids.map(jobIdFromUuid);
    for (const id of ids) expect(id).toMatch(JOB_ID_REGEX);
    expect(new Set(ids).size).toBe(uuids.length);
  });

  it('a create names a job id or none', () => {
    expect(JobCreateBody.safeParse(body).success).toBe(true);
    expect(
      JobCreateBody.safeParse({ ...body, id: jobIdFromUuid(crypto.randomUUID()) }).success,
    ).toBe(true);
    expect(JobCreateBody.safeParse({ ...body, id: crypto.randomUUID() }).success).toBe(false);
    expect(JobCreateBody.safeParse({ ...body, id: '../../etc/passwd' }).success).toBe(false);
  });
});
