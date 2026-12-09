import { describe, expect, it } from 'vitest';
import { signInFacts, signInMapGrid, signInPlaceName } from '../src/signin-context.js';

describe('signInMapGrid', () => {
  it('centres a 3x3 block on the point (Bristol)', () => {
    const g = signInMapGrid(51.4545, -2.5879, 9);
    expect(g.tiles).toHaveLength(9);
    expect(g.tiles[4]?.url).toMatch(/^https:\/\/tile\.openstreetmap\.org\/9\/\d+\/\d+\.png$/);
    expect(g.tiles[4]?.left).toBe(256);
    expect(g.pointX).toBeGreaterThan(256);
    expect(g.pointX).toBeLessThan(512);
    expect(g.pointY).toBeGreaterThan(256);
    expect(g.pointY).toBeLessThan(512);
  });

  it('wraps across the date line', () => {
    const g = signInMapGrid(0, 179.9, 3);
    expect(g.tiles.some((t) => t.url.includes('/3/0/'))).toBe(true);
  });
});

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
