import { describe, expect, it } from 'vitest';
import type { CheckState } from '@patch/wire';
import { approvesWith } from '../src/lib/checkWords';
import { deviceSubtitle } from '../src/components/settings/devices/DevicesList';

const state = (devices: CheckState['devices'], setUp = true): CheckState => ({
  protocol: 33,
  required: true,
  setUp,
  broken: false,
  enrolled: true,
  devices,
  requests: [],
});
const row = (surfaceId: string, kind: CheckState['devices'][number]['kind']) => ({
  surfaceId,
  kind,
  label: '',
  addedAt: 0,
});

describe('approvesWith', () => {
  const check = state([
    row('p', 'p256'),
    row('m', 'p256'),
    row('l', 'ed25519'),
    row('b', 'webauthn'),
  ]);

  it.each([
    ['p', 'mobile', 'Approves with fingerprint'],
    ['m', 'desktop', 'Approves with Touch ID'],
    ['l', 'desktop', 'Approves with password'],
    ['b', 'web', 'Approves with passkey'],
    ['f', 'web', "Can't approve"],
  ])('%s (%s): %s', (surfaceId, surfaceKind, words) => {
    expect(approvesWith({ surfaceId, surfaceKind }, check)).toBe(words);
  });

  it('says nothing before the check is set up, or before the server says', () => {
    expect(approvesWith({ surfaceId: 'p', surfaceKind: 'mobile' }, state([], false))).toBeNull();
    expect(approvesWith({ surfaceId: 'p', surfaceKind: 'mobile' }, null)).toBeNull();
  });
});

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
