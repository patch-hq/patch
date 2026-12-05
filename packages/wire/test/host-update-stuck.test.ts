import { describe, expect, it } from 'vitest';
import { describeUpdateStuck, HostUpdateStuck, stuckHostReports } from '../src/index.js';
import type { HostInfoEvent } from '../src/index.js';

describe('describeUpdateStuck', () => {
  it('names the host, both versions and a held call', () => {
    expect(
      describeUpdateStuck('Mac', '1.0.1', { reason: 'call', latestVersion: '1.0.9', since: 1 }),
    ).toBe('Mac can’t update to 1.0.9: still on 1.0.1, held by a call that has not ended');
  });
  it('carries the install error', () => {
    expect(
      describeUpdateStuck('Mac', '1.0.1', {
        reason: 'install',
        latestVersion: '1.0.9',
        error: 'No space left',
        since: 1,
      }),
    ).toBe('Mac can’t update to 1.0.9: still on 1.0.1, install failed: No space left');
  });
  it('omits the target when the latest is unknown', () => {
    expect(describeUpdateStuck('Mac', '1', { reason: 'install', since: 1 })).toBe(
      'Mac can’t update: still on 1, install failed',
    );
  });
});

describe('HostUpdateStuck', () => {
  it('rejects an unknown reason', () => {
    expect(HostUpdateStuck.safeParse({ reason: 'x', since: 1 }).success).toBe(false);
  });
});

describe('stuckHostReports', () => {
  it('keeps only hosts with a stuck update', () => {
    const a = { hostId: 'a', updateStuck: { reason: 'call', since: 1 } } as HostInfoEvent;
    const b = { hostId: 'b' } as HostInfoEvent;
    expect(stuckHostReports([a, b, null]).map((h) => h.hostId)).toEqual(['a']);
  });
});
