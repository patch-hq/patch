import { describe, expect, it } from 'vitest';
import { describeHost, type HostDescriptionInput } from '../src/host.js';

const base = {
  hostId: 'h',
  hostName: 'n',
  hostVersion: '1',
  updateAvailable: false,
  permissionModeDefault: 'default',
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
  it('reports where each fixed-id chat runs by default', () => {
    expect(
      describeHost({ ...base, chatFolders: { thread_manager: '/h/.patch/threads/manager' } })
        .chatFolders,
    ).toEqual({
      thread_manager: '/h/.patch/threads/manager',
    });
  });
});
