import { describe, expect, it } from 'vitest';
import { deviceSubtitle } from '../src/components/settings/devices/DevicesList';

describe('a Linked devices row', () => {
  const d = {
    surfaceId: 'p',
    surfaceKind: 'mobile',
    label: 'Pixel',
    isCurrent: true,
    status: 'online',
    lastHeartbeat: 0,
  } as never;

  it('reads like the design: this device, then how it approves', () => {
    expect(deviceSubtitle(d, 0, 'Approves with fingerprint')).toBe(
      'This device · Approves with fingerprint',
    );
  });

  it('is as it was when nothing is said of the check', () => {
    expect(deviceSubtitle(d, 0)).toBe('This device');
  });
});
