import { describe, expect, it } from 'vitest';
import { signInFacts, signInPlaceName } from '../src/signin-context.js';

describe('signInPlaceName', () => {
  it('joins the known parts once', () => {
    expect(
      signInPlaceName({
        city: 'Singapore',
        region: 'Singapore',
        country: 'Singapore',
        latitude: 1,
        longitude: 1,
        network: null,
        timezone: null,
      }),
    ).toBe('Singapore');
  });
});

describe('signInFacts', () => {
  const ctx = {
    requestedAt: 1_000_000,
    ip: '203.0.113.7',
    clientType: 'surface-web',
    knownDevice: null,
    place: null,
    placeNote: 'x',
  };
  it('lists time, address and a new device', () => {
    const f = signInFacts(ctx, 1_000_000 + 2 * 60_000);
    expect(f[0]?.value).toContain('2 min ago');
    expect(f).toContainEqual({ label: 'Address', value: '203.0.113.7' });
    expect(f).toContainEqual({ label: 'Device', value: 'New to this account' });
  });
  it('names a known device', () => {
    expect(signInFacts({ ...ctx, knownDevice: 'Tom’s Mac' }, 1_000_000)).toContainEqual({
      label: 'Device',
      value: 'Signed in before as Tom’s Mac',
    });
  });
});
