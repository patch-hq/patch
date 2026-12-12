import { describe, expect, it } from 'vitest';
import { MIN_SUPPORTED_HOST_VERSION, type HostInfoEvent } from '@patch/wire';
import { HostReports } from '../src/ws/host-reports.js';

function reports(serverVersion: string | undefined): HostReports {
  return new HostReports({
    registry: {
      listedHostIds: () => ['h1'],
      managerHostId: () => null,
      hostName: () => undefined,
      markHostReported: () => undefined,
    },
    hostLink: { onlineHostIds: () => [], isOnline: () => false },
    connections: { sendToAll: () => 0 },
    ...(serverVersion ? { serverVersion } : {}),
  });
}

const report = (hostVersion: string): HostInfoEvent =>
  ({ type: 'host.host', hostId: 'h1', hostName: 'Mac', hostVersion }) as HostInfoEvent;

describe('host reports carry the server’s verdict', () => {
  it('stamps what surfaces are sent and what the greeting replays', () => {
    const r = reports('9.9.9');
    expect(r.noteHost(report('0.0.1')).compat).toMatchObject({
      state: 'too_old',
      current: '0.0.1',
      required: MIN_SUPPORTED_HOST_VERSION,
    });
    expect(r.roster()[0]?.host?.compat?.state).toBe('too_old');
  });

  it('gives a host on a version nobody can read no verdict', () => {
    expect(reports('9.9.9').noteHost(report('dev')).compat).toBeUndefined();
  });

  it('is compatible in range and absent when the server has no version', () => {
    expect(reports('9.9.9').noteHost(report('9.9.9')).compat).toEqual({ state: 'compatible' });
    expect(reports(undefined).noteHost(report('0.0.1')).compat).toBeUndefined();
  });
});
