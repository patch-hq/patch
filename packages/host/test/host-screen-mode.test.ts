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

describe('describeHost screenMode', () => {
  it.each(['disabled', 'ask', 'ask-when-in-use', 'enabled'] as const)(
    'reports the Screen control mode %s, which the server reads to know the device check applies',
    (screenMode) => {
      expect(describeHost({ ...base, screenMode }).screenMode).toBe(screenMode);
    },
  );
});
