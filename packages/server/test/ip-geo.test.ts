import { describe, it, expect } from 'vitest';
import { isPrivateAddress, lookupIp } from '../src/ip-geo.js';

const json = (body: unknown, status = 200): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '192.168.0.5',
    '172.20.0.1',
    '100.101.1.1',
    '::1',
    'fe80::1',
    '::ffff:10.0.0.1',
  ])('%s is private', (ip) => expect(isPrivateAddress(ip)).toBe(true));
  it.each(['8.8.8.8', '203.0.113.7', '172.32.0.1', '2001:db8::1'])('%s is public', (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe('lookupIp', () => {
  it('never sends a private address anywhere', async () => {
    const r = await lookupIp('192.168.1.2', {
      fetchImpl: (() => {
        throw new Error('must not fetch');
      }) as typeof fetch,
    });
    expect(r.place).toBeNull();
  });

  it('maps a provider answer to a place', async () => {
    const r = await lookupIp('203.0.113.7', {
      fetchImpl: json({
        success: true,
        city: 'Bristol',
        region: 'England',
        country: 'United Kingdom',
        latitude: 51.45,
        longitude: -2.58,
        connection: { isp: 'Example ISP' },
        timezone: { id: 'Europe/London' },
      }),
    });
    expect(r).toEqual({
      place: {
        city: 'Bristol',
        region: 'England',
        country: 'United Kingdom',
        latitude: 51.45,
        longitude: -2.58,
        network: 'Example ISP',
        timezone: 'Europe/London',
      },
    });
  });

  it('says why when the lookup fails', async () => {
    const bad = await lookupIp('203.0.113.7', {
      fetchImpl: json({ success: false, message: 'Reserved range' }),
    });
    expect(bad).toEqual({ place: null, note: 'Location lookup failed: Reserved range' });
    const http = await lookupIp('203.0.113.7', { fetchImpl: json({}, 503) });
    expect(http).toEqual({ place: null, note: 'Location lookup failed (HTTP 503)' });
    const down = await lookupIp('203.0.113.7', {
      fetchImpl: (async () => {
        throw new Error('offline');
      }) as typeof fetch,
    });
    expect(down).toEqual({ place: null, note: 'Location lookup failed: offline' });
  });

  it('can be turned off', async () => {
    const r = await lookupIp('203.0.113.7', { url: 'off' });
    expect(r.place).toBeNull();
  });
});
