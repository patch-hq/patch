import { describe, expect, it } from 'vitest';
import type { CheckState } from '@patch/wire';
import { approvesWith } from '../src/check/words.js';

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

  it.each(['tv', 'screen', 'voice-device', 'terminal'])('says nothing of a %s', (surfaceKind) => {
    expect(approvesWith({ surfaceId: 'x', surfaceKind }, check)).toBeNull();
  });

  it('says nothing while no check is asked for', () => {
    expect(
      approvesWith({ surfaceId: 'f', surfaceKind: 'web' }, { ...check, required: false }),
    ).toBeNull();
  });

  it('says nothing before the check is set up, or before the server says', () => {
    expect(approvesWith({ surfaceId: 'p', surfaceKind: 'mobile' }, state([], false))).toBeNull();
    expect(approvesWith({ surfaceId: 'p', surfaceKind: 'mobile' }, null)).toBeNull();
  });
});
