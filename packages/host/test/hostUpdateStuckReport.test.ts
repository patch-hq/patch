import { describe, expect, it } from 'vitest';
import { describeHost } from '../src/host.js';

describe('host.host update stuck', () => {
  const base = {
    hostId: 'h',
    hostName: 'H',
    hostVersion: '1.0.1',
    updateAvailable: true,
    permissionModeDefault: 'default',
    permissionOverrides: 0,
    runsManager: false,
  } as unknown as Parameters<typeof describeHost>[0];

  it('carries the stuck update when there is one', () => {
    const stuck = { reason: 'call' as const, latestVersion: '1.0.9', since: 5 };
    expect(describeHost({ ...base, updateStuck: stuck }).updateStuck).toEqual(stuck);
  });

  it('leaves it out when there is none', () => {
    expect('updateStuck' in describeHost(base)).toBe(false);
  });

  it('says stray detection is unsupported only when it is', () => {
    expect(describeHost({ ...base, strayProcesses: 'unsupported' }).strayProcesses).toBe(
      'unsupported',
    );
    expect('strayProcesses' in describeHost(base)).toBe(false);
  });
});
