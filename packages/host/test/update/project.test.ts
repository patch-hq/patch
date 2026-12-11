import { describe, expect, it } from 'vitest';
import {
  describeUpdateRefusal,
  failureText,
  legacyUpdateFields,
  projectStatus,
} from '../../src/update/project.js';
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

describe('legacyUpdateFields, for surfaces that predate the record', () => {
  it('an available update with nothing wrong', () => {
    expect(legacyUpdateFields({ ...emptyRecord(), wanted: '2' }, 0)).toEqual({
      updateAvailable: true,
    });
  });
  it('a build that is not ready yet is pending, not refused', () => {
    const f = legacyUpdateFields(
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
      1,
    );
    expect(f.updatePending).toBe(true);
    expect(f.updateRefused).toBeUndefined();
  });
  it('a failure is a refusal with words', () => {
    expect(legacyUpdateFields(failed(), 1).updateRefused).toBe('Update failed: boom');
  });
  it('an outcome for an older wish is ignored', () => {
    expect(legacyUpdateFields(failed({ wanted: '3.0.0' }), 1).updateRefused).toBeUndefined();
  });
  it('a hold is waiting for calls, and stuck by call when it drags on', () => {
    const rec = failed({
      outcome: {
        result: 'held',
        message: 'a call is live',
        at: 1,
        version: '2.0.0',
        attemptId: 'a',
      },
    });
    const f = legacyUpdateFields(rec, STUCK_AFTER_MS + 1);
    expect(f.updateWaitingForCalls).toBe(true);
    expect(f.updateStuck).toMatchObject({ reason: 'call', latestVersion: '2.0.0' });
    expect(f.updateStuck?.error).toBeUndefined();
  });
  it('an install failure that drags on is stuck with its error', () => {
    expect(legacyUpdateFields(failed(), STUCK_AFTER_MS + 1).updateStuck).toMatchObject({
      reason: 'install',
      error: 'boom',
    });
  });
});

describe('words for a person', () => {
  it('out of disk', () => {
    expect(failureText('write failed: ENOSPC')).toBe('this computer is out of disk space');
    expect(describeUpdateRefusal('No space left on device')).toContain('out of disk space');
  });
  it('a missing build', () => {
    expect(describeUpdateRefusal('no artifact for darwin-arm64')).toContain(
      "hasn't finished building",
    );
  });
  it('long text is cut to one line', () => {
    expect(failureText(`a\n${'b'.repeat(300)}`).length).toBeLessThanOrEqual(200);
  });
});
