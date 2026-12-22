import { describe, expect, it, vi } from 'vitest';
import { DeviceNetworks } from '../src/device-networks.js';
import type { GeoResult } from '../src/ip-geo.js';

const COUNTRIES: Record<string, string> = {
  '198.51.100.1': 'United Kingdom',
  '198.51.100.2': 'United Kingdom',
  '203.0.113.9': 'Peru',
};

function networks(): { n: DeviceNetworks; locate: ReturnType<typeof vi.fn> } {
  const locate = vi.fn(
    async (ip: string): Promise<GeoResult> =>
      COUNTRIES[ip] === undefined
        ? { country: null, note: `no country for ${ip}` }
        : { country: COUNTRIES[ip] },
  );
  return { n: new DeviceNetworks(locate), locate };
}

describe('DeviceNetworks.judge', () => {
  it('same address as a connected device is the home network, with no lookup', async () => {
    const { n, locate } = networks();
    n.seen({ address: '198.51.100.1', kind: 'direct' });
    expect(await n.judge({ address: '198.51.100.1', kind: 'direct' })).toEqual({
      relation: 'same-network',
    });
    expect(locate).not.toHaveBeenCalled();
  });

  it('a different address in a country a device is in is a different network', async () => {
    const { n } = networks();
    n.seen({ address: '198.51.100.1', kind: 'direct' });
    expect(await n.judge({ address: '198.51.100.2', kind: 'direct' })).toEqual({
      relation: 'same-country',
      country: 'United Kingdom',
    });
  });

  it('a country no device is in is unfamiliar', async () => {
    const { n } = networks();
    n.seen({ address: '198.51.100.1', kind: 'direct' });
    expect(await n.judge({ address: '203.0.113.9', kind: 'direct' })).toEqual({
      relation: 'unfamiliar-country',
      country: 'Peru',
    });
  });

  it('a phone on mobile data counts through any one device being in the country', async () => {
    const { n } = networks();
    n.seen({ address: '198.51.100.1', kind: 'direct' });
    n.seen({ address: '203.0.113.9', kind: 'direct' });
    expect(await n.judge({ address: '198.51.100.2', kind: 'direct' })).toMatchObject({
      relation: 'same-country',
    });
  });

  it('a closed connection stops counting, and one address held by two stays until both close', async () => {
    const { n } = networks();
    const a = n.seen({ address: '198.51.100.1', kind: 'direct' });
    const b = n.seen({ address: '198.51.100.1', kind: 'direct' });
    a();
    a();
    expect(await n.judge({ address: '198.51.100.1', kind: 'direct' })).toEqual({
      relation: 'same-network',
    });
    b();
    expect(await n.judge({ address: '198.51.100.1', kind: 'direct' })).toMatchObject({
      relation: 'unknown',
    });
  });

  it('private addresses are not compared', async () => {
    const { n } = networks();
    n.seen({ address: '127.0.0.1', kind: 'direct' });
    expect(await n.judge({ address: '127.0.0.1', kind: 'direct' })).toMatchObject({
      relation: 'unknown',
    });
  });

  it('says unknown, with the reason, when the request address cannot be placed', async () => {
    const { n } = networks();
    n.seen({ address: '198.51.100.1', kind: 'direct' });
    expect(await n.judge({ address: '192.0.2.5', kind: 'direct' })).toEqual({
      relation: 'unknown',
      note: 'no country for 192.0.2.5',
    });
  });

  it('says unknown rather than unfamiliar when a device address cannot be placed', async () => {
    const { n } = networks();
    n.seen({ address: '192.0.2.77', kind: 'direct' });
    expect(await n.judge({ address: '203.0.113.9', kind: 'direct' })).toEqual({
      relation: 'unknown',
      note: 'no country for 192.0.2.77',
    });
  });

  it('remembers a country rather than asking again, but retries a failed lookup', async () => {
    const { n, locate } = networks();
    n.seen({ address: '198.51.100.1', kind: 'direct' });
    await n.judge({ address: '203.0.113.9', kind: 'direct' });
    await n.judge({ address: '203.0.113.9', kind: 'direct' });
    expect(locate.mock.calls.filter(([ip]) => ip === '198.51.100.1')).toHaveLength(1);
    await n.judge({ address: '192.0.2.5', kind: 'direct' });
    await n.judge({ address: '192.0.2.5', kind: 'direct' });
    expect(locate.mock.calls.filter(([ip]) => ip === '192.0.2.5')).toHaveLength(2);
  });
});
