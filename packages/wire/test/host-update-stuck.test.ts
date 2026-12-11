import { describe, expect, it } from 'vitest';
import {
  describeUpdateStatus,
  hostIssues,
  HostUpdateStatus,
  HostUpdateStuck,
  stuckHostReports,
  updateStatusOf,
} from '../src/index.js';
import type { HostInfoEvent } from '../src/index.js';

const stuck = (code: NonNullable<NonNullable<HostUpdateStatus['outcome']>['code']>, message = '') =>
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

describe('hostIssues', () => {
  const report = (extra: Record<string, unknown>) =>
    ({ hostVersion: '1.0.1', backends: [], ...extra }) as unknown as HostInfoEvent;

  it('says nothing for a healthy host', () => {
    expect(
      hostIssues(report({ userEnv: { state: 'resolved', at: 1 }, sandbox: { state: 'ready' } })),
    ).toEqual([]);
  });
  it('offers to try a broken backend again', () => {
    const backends = [
      {
        id: 'claude-code',
        label: 'Claude Code',
        version: null,
        state: 'absent',
        error: 'No network connection',
      },
      { id: 'codex', label: 'Codex', version: null, state: 'absent' },
    ];
    expect(hostIssues(report({ backends }))).toEqual([
      {
        id: 'backend:claude-code',
        title: 'Claude Code couldn’t install',
        detail: 'No network connection',
        fix: { kind: 'install-backend', backendId: 'claude-code' },
      },
    ]);
  });
  it('names a stuck update and offers to retry it', () => {
    const [issue] = hostIssues(report({ update: stuck('disk', 'No space left') }));
    expect(issue).toMatchObject({
      title: 'Can’t update to 1.0.9',
      detail: 'Still on 1.0.1, this computer is out of disk space: No space left',
      fix: { kind: 'update' },
    });
  });
  it('names an unresolved PATH, a failed refresh and an unavailable sandbox', () => {
    expect(
      hostIssues(report({ userEnv: { state: 'unresolved', reason: 'timed out' } }))[0],
    ).toMatchObject({
      title: 'Couldn’t read your shell’s PATH',
      detail: 'timed out',
    });
    expect(
      hostIssues(report({ userEnv: { state: 'resolved', at: 1, refreshError: 'slow' } }))[0]?.title,
    ).toContain('refresh');
    expect(
      hostIssues(
        report({
          sandbox: {
            state: 'unavailable',
            reason: 'no bwrap',
            remedy: 'sudo apt install bubblewrap',
          },
        }),
      )[0]?.detail,
    ).toBe('no bwrap. sudo apt install bubblewrap');
  });
});
