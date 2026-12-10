import { describe, expect, it } from 'vitest';
import {
  describeSandbox,
  describeUpdateStatus,
  describeUserEnv,
  HostUpdateStatus,
  HostUpdateStuck,
  stuckHostReports,
  updateStatusOf,
} from '../src/index.js';
import type { HostInfoEvent } from '../src/index.js';

const stuck = (
  code: HostUpdateStatus['outcome'] extends infer O ? NonNullable<O>['code'] : never,
  message = '',
) =>
  ({
    wanted: '1.0.9',
    stuck: true,
    outcome: { result: code === 'call' ? 'held' : 'failed', code, message, at: 1 },
  }) as const;

describe('describeUpdateStatus', () => {
  it('names the host, both versions and a held call', () => {
    expect(describeUpdateStatus('Mac', '1.0.1', stuck('call'))).toBe(
      'Mac can’t update to 1.0.9: still on 1.0.1, held by a call that has not ended',
    );
  });
  it('carries the failure message', () => {
    expect(describeUpdateStatus('Mac', '1.0.1', stuck('disk', 'No space left'))).toBe(
      'Mac can’t update to 1.0.9: still on 1.0.1, this computer is out of disk space: No space left',
    );
  });
  it('omits the target when none is wanted', () => {
    const { wanted: _w, ...rest } = stuck('network');
    expect(describeUpdateStatus('Mac', '1', rest)).toBe(
      'Mac can’t update: still on 1, the update server could not be reached',
    );
  });
  it('says nothing until the host calls it stuck', () => {
    const { stuck: _s, ...rest } = stuck('network');
    expect(describeUpdateStatus('Mac', '1', rest)).toBeUndefined();
  });
});

describe('HostUpdateStatus', () => {
  it('rejects an unknown code', () => {
    expect(
      HostUpdateStatus.safeParse({ outcome: { result: 'failed', code: 'x', message: '', at: 1 } })
        .success,
    ).toBe(false);
  });
  it('still validates the legacy stuck field', () => {
    expect(HostUpdateStuck.safeParse({ reason: 'x', since: 1 }).success).toBe(false);
  });
});

describe('updateStatusOf', () => {
  it('prefers the host’s own status', () => {
    const update = { wanted: '2' };
    expect(
      updateStatusOf({ update, updateStuck: { reason: 'call', since: 1 } } as HostInfoEvent),
    ).toBe(update);
  });
  it('derives one from an older host’s updateStuck', () => {
    const status = updateStatusOf({
      updateStuck: { reason: 'install', latestVersion: '1.0.9', error: 'boom', since: 5 },
    } as HostInfoEvent);
    expect(status?.stuck).toBe(true);
    expect(status?.outcome).toMatchObject({ result: 'failed', message: 'boom' });
    expect(status?.wanted).toBe('1.0.9');
  });
  it('is undefined for a host with nothing stuck', () => {
    expect(updateStatusOf({} as HostInfoEvent)).toBeUndefined();
  });
});

describe('stuckHostReports', () => {
  it('keeps only hosts with a stuck update, new or old shape', () => {
    const a = { hostId: 'a', updateStuck: { reason: 'call', since: 1 } } as HostInfoEvent;
    const b = { hostId: 'b' } as HostInfoEvent;
    const c = { hostId: 'c', update: stuck('network') } as HostInfoEvent;
    expect(stuckHostReports([a, b, null, c]).map((h) => h.hostId)).toEqual(['a', 'c']);
  });
});

describe('environment problems', () => {
  it('names an unresolved PATH and a failed refresh, and nothing when fine', () => {
    expect(describeUserEnv({ state: 'unresolved', reason: 'timed out after 15 s' })).toBe(
      'couldn’t read your shell’s PATH: timed out after 15 s',
    );
    expect(describeUserEnv({ state: 'resolved', at: 1, refreshError: 'timed out' })).toContain(
      'refresh',
    );
    expect(describeUserEnv({ state: 'resolved', at: 1 })).toBeUndefined();
    expect(describeUserEnv(undefined)).toBeUndefined();
  });
  it('names an unavailable sandbox with its remedy', () => {
    expect(
      describeSandbox({
        state: 'unavailable',
        reason: 'no bwrap',
        remedy: 'sudo apt install bubblewrap',
      }),
    ).toBe('the agent sandbox is unavailable: no bwrap. sudo apt install bubblewrap');
    expect(describeSandbox({ state: 'ready' })).toBeUndefined();
  });
});
