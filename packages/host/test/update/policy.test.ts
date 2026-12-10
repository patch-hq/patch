import { describe, expect, it } from 'vitest';
import { UPDATE_STUCK_AFTER_MS } from '@patch/wire';
import {
  afterFailure,
  afterHold,
  CHECK_INTERVAL_MS,
  isStuck,
  kindOf,
  MAX_ATTEMPTS,
  nextWakeAt,
  retryDue,
  withWanted,
} from '../../src/update/policy.js';
import { emptyRecord, type UpdateRecord } from '../../src/update/record.js';

const MIN = 60_000;

describe('what kind of failure it is', () => {
  it.each(['signature', 'target', 'selfcheck'] as const)(
    '%s cannot be fixed by trying again',
    (code) => {
      expect(kindOf(code, 1)).toBe('permanent');
    },
  );
  it.each(['network', 'timeout', 'disk', 'service', 'installer', 'interrupted'] as const)(
    '%s is worth another go until the attempts run out',
    (code) => {
      expect(kindOf(code, 1)).toBe('transient');
      expect(kindOf(code, MAX_ATTEMPTS - 1)).toBe('transient');
      expect(kindOf(code, MAX_ATTEMPTS)).toBe('permanent');
    },
  );
  it('a build that failed probation once is tried again, and not a second time', () => {
    expect(kindOf('probation', 1)).toBe('transient');
    expect(kindOf('probation', 2)).toBe('permanent');
  });
  it('a build still being published is never given up on', () => {
    expect(kindOf('artifact-pending', 99)).toBe('transient');
  });
});

describe('the wait after a failure', () => {
  const run = (n: number, code: 'network' | 'artifact-pending' = 'network') => {
    let rec: UpdateRecord = withWanted(emptyRecord(), '2.0.0');
    for (let i = 0; i < n; i += 1)
      rec = afterFailure(rec, `a${i}`, '2.0.0', { code, message: 'x' }, 1000);
    return rec;
  };

  it('is 1 m, 5 m, 15 m, then 1 h, and the fifth failure stops it', () => {
    expect([1, 2, 3, 4].map((n) => run(n).nextRetryAt! - 1000)).toEqual([
      MIN,
      5 * MIN,
      15 * MIN,
      60 * MIN,
    ]);
    const stopped = run(MAX_ATTEMPTS);
    expect(stopped.nextRetryAt).toBeUndefined();
    expect(stopped.outcome).toMatchObject({ result: 'failed', kind: 'permanent' });
  });

  it('keeps the first failure as the start of the stuck clock', () => {
    const first = afterFailure(emptyRecord(), 'a', '2', { code: 'network', message: 'x' }, 1000);
    const second = afterFailure(first, 'b', '2', { code: 'network', message: 'x' }, 9000);
    expect(second.since).toBe(1000);
  });

  it('a build not yet published is asked about every 2 m and does not use up attempts', () => {
    const rec = run(10, 'artifact-pending');
    expect(rec.attempts).toBe(0);
    expect(rec.nextRetryAt).toBe(1000 + 2 * MIN);
    expect(rec.outcome).toMatchObject({ kind: 'transient', code: 'artifact-pending' });
  });

  it('a rollback is recorded as one', () => {
    const rec = afterFailure(
      emptyRecord(),
      'a',
      '2',
      { code: 'probation', message: 'x', result: 'rolled-back' },
      1,
    );
    expect(rec.outcome?.result).toBe('rolled-back');
  });

  it('ends the attempt that was in flight', () => {
    const rec = afterFailure(
      {
        ...emptyRecord(),
        attempt: { id: 'a', from: '1', to: '2', startedAt: 0, phase: 'activate' },
      },
      'a',
      '2',
      { code: 'network', message: 'x' },
      1,
    );
    expect(rec.attempt).toBeUndefined();
  });
});

describe('a newer build', () => {
  it('starts the history again; the same build keeps it', () => {
    const failed = afterFailure(
      withWanted(emptyRecord(), '2'),
      'a',
      '2',
      { code: 'network', message: 'x' },
      1,
    );
    expect(withWanted(failed, '2')).toBe(failed);
    const next = withWanted(failed, '3');
    expect(next).toMatchObject({ wanted: '3', attempts: 0 });
    expect(next.since).toBeUndefined();
    expect(next.outcome).toBeUndefined();
    expect(next.nextRetryAt).toBeUndefined();
  });
  it('nothing newer clears what was wanted', () => {
    expect(withWanted(withWanted(emptyRecord(), '2'), undefined).wanted).toBeUndefined();
  });
});

describe('whether an unprompted check may try now', () => {
  const failed = (code: 'network' | 'signature') =>
    afterFailure(withWanted(emptyRecord(), '2'), 'a', '2', { code, message: 'x' }, 1000);

  it('a fresh build, a held one and a due retry may', () => {
    expect(retryDue(withWanted(emptyRecord(), '2'), 0)).toBe(true);
    expect(retryDue(afterHold(withWanted(emptyRecord(), '2'), 'a', '2', 1), 5)).toBe(true);
    expect(retryDue(failed('network'), 1000 + MIN)).toBe(true);
  });
  it('a retry that is not due, and a permanent failure, may not', () => {
    expect(retryDue(failed('network'), 1000 + MIN - 1)).toBe(false);
    expect(retryDue(failed('signature'), 1e12)).toBe(false);
  });
  it('a failure of an older build says nothing about this one', () => {
    expect(retryDue({ ...failed('signature'), wanted: '3' }, 0)).toBe(true);
  });
});

describe('stuck', () => {
  it('is a function of the record: failing or held for 30 minutes', () => {
    const rec = afterHold(withWanted(emptyRecord(), '2'), 'a', '2', 1000);
    expect(isStuck(rec, 1000 + UPDATE_STUCK_AFTER_MS - 1)).toBe(false);
    expect(isStuck(rec, 1000 + UPDATE_STUCK_AFTER_MS)).toBe(true);
    expect(isStuck(emptyRecord(), 1e12)).toBe(false);
  });
});

describe('when the update next needs looking at', () => {
  it('is the slow poll when nothing is failing', () => {
    expect(nextWakeAt(emptyRecord(), 1000, 1000)).toBe(1000 + CHECK_INTERVAL_MS);
  });
  it('is the retry, or the stuck line, if either comes first, and never in the past', () => {
    const rec = afterFailure(
      withWanted(emptyRecord(), '2'),
      'a',
      '2',
      { code: 'network', message: 'x' },
      1000,
    );
    expect(nextWakeAt(rec, 1000, 1000)).toBe(1000 + MIN);
    expect(nextWakeAt({ ...rec, nextRetryAt: undefined }, 1000, 1000)).toBe(
      1000 + CHECK_INTERVAL_MS,
    );
    expect(nextWakeAt(rec, 1000 + 5 * MIN, 0)).toBe(1000 + 5 * MIN);
  });
});
