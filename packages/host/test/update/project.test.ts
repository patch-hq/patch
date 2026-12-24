import { describe, expect, it } from 'vitest';
import { describeUpdateRefusal, updateFlags, projectStatus } from '../../src/update/project.js';
import { emptyRecord, type UpdateRecord } from '../../src/update/record.js';
import { UPDATE_STUCK_AFTER_MS as STUCK_AFTER_MS } from '@patch/wire';

const failed = (over: Partial<UpdateRecord> = {}): UpdateRecord => ({
  ...emptyRecord(),
  wanted: '2.0.0',
  since: 0,
  outcome: {
    result: 'failed',
    kind: 'transient',
    code: 'installer',
    message: 'boom',
    at: 1,
    version: '2.0.0',
    attemptId: 'a',
  },
  ...over,
});

describe('projectStatus', () => {
  it('is empty for a host with nothing to say', () => {
    expect(projectStatus(emptyRecord(), 0)).toEqual({});
  });
  it('carries the wish, phase, outcome and retry', () => {
    const s = projectStatus(
      failed({
        nextRetryAt: 9,
        attempt: { id: 'a', from: '1', to: '2.0.0', startedAt: 0, phase: 'restart' },
      }),
      1,
    );
    expect(s).toMatchObject({
      wanted: '2.0.0',
      phase: 'restart',
      nextRetryAt: 9,
      outcome: { code: 'installer', message: 'boom' },
    });
    expect(s.stuck).toBeUndefined();
  });
  it('flags stuck once the wish has gone unmet long enough', () => {
    expect(projectStatus(failed(), STUCK_AFTER_MS + 1).stuck).toBe(true);
  });
  it('lists the tasks that failed and no others', () => {
    const s = projectStatus(
      {
        ...emptyRecord(),
        tasks: { skill: { ok: true, at: 1 }, cli: { ok: false, at: 1, message: 'read-only' } },
      },
      0,
    );
    expect(s.failedTasks).toEqual([{ id: 'cli', message: 'read-only' }]);
  });
});

describe('updateFlags', () => {
  it('an available update with nothing wrong', () => {
    expect(updateFlags({ ...emptyRecord(), wanted: '2' })).toEqual({
      updateAvailable: true,
    });
  });
  it('a build that is not ready yet is pending, not refused', () => {
    const f = updateFlags(
      failed({
        outcome: {
          result: 'failed',
          kind: 'transient',
          code: 'artifact-pending',
          message: 'no artifact for darwin',
          at: 1,
          version: '2.0.0',
          attemptId: 'a',
        },
      }),
    );
    expect(f.updatePending).toBe(true);
    expect(f.updateRefused).toBeUndefined();
  });
  it('a failure is a refusal with words', () => {
    expect(updateFlags(failed()).updateRefused).toBe('Update failed: boom');
  });
  it('a build that was put back is a refusal with words, until a newer one is wanted', () => {
    const rec = failed();
    const back = { ...rec, outcome: { ...rec.outcome!, result: 'rolled-back' as const } };
    expect(updateFlags(back).updateRefused).toBe('Update failed: boom');
    expect(updateFlags({ ...back, wanted: '3.0.0' }).updateRefused).toBeUndefined();
  });
  it('an outcome for an older wish is ignored', () => {
    expect(updateFlags(failed({ wanted: '3.0.0' })).updateRefused).toBeUndefined();
  });
  it('a hold is waiting for calls', () => {
    const rec = failed({
      outcome: {
        result: 'held',
        message: 'a call is live',
        at: 1,
        version: '2.0.0',
        attemptId: 'a',
      },
    });
    const f = updateFlags(rec);
    expect(f.updateWaitingForCalls).toBe(true);
  });
});

describe('words for a person', () => {
  it('out of disk', () => {
    expect(describeUpdateRefusal('No space left on device')).toContain('out of disk space');
  });
  it('a missing build', () => {
    expect(describeUpdateRefusal('no artifact for darwin-arm64')).toContain(
      "hasn't finished building",
    );
  });
});
