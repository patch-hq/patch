import { describe, expect, it } from 'vitest';
import type { CheckState } from '@patch/wire';
import { approvesWith } from '../src/check/words.js';

const state = (devices: CheckState['devices']): CheckState => ({
  protocol: 34,
  required: true,
  setUp: false,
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
  ])('%s (%s): %s', (surfaceId, surfaceKind, words) => {
    expect(approvesWith({ surfaceId, surfaceKind }, check)).toBe(words);
  });

  it('says nothing while no check is asked for', () => {
    expect(
      approvesWith({ surfaceId: 'b', surfaceKind: 'web' }, { ...check, required: false }),
    ).toBeNull();
  });

  it('says nothing of a device that has not approved yet, or before the server says', () => {
    expect(approvesWith({ surfaceId: 'new', surfaceKind: 'mobile' }, check)).toBeNull();
    expect(approvesWith({ surfaceId: 'p', surfaceKind: 'mobile' }, null)).toBeNull();
  });
});
