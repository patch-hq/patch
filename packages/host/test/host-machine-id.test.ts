import { describe, expect, it } from 'vitest';
import { describeHost, type HostDescriptionInput } from '../src/host.js';

const base = {
  hostId: 'h',
  hostName: 'n',
  hostVersion: '1',
  updateAvailable: false,
  permissionModeDefault: 'default',
  runsManager: false,
  backends: [],
  components: [],
} as unknown as HostDescriptionInput;

describe('describeHost machineId', () => {
  it('reports the machine id when the host has one', () => {
    expect(describeHost({ ...base, machineId: 'abc' }).machineId).toBe('abc');
  });
  it('omits it when the machine id could not be read', () => {
    expect('machineId' in describeHost(base)).toBe(false);
  });
});
