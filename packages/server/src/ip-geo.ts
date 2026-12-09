// Where an address is, for the sign-in prompt's "is this genuine?" panel.
//
// Addresses on a private or loopback range are never sent anywhere. A public
// one is looked up once with a free, keyless service (`PATCH_IP_GEO_URL`, a URL
// with `{ip}` in it; default ipwho.is; `off` turns lookups off). A lookup that
// fails says so — the prompt shows the reason rather than guessing a place.

import { isIP } from 'node:net';
import type { SignInPlace } from '@patch/wire';

export type GeoResult = { place: SignInPlace } | { place: null; note: string };

export const DEFAULT_IP_GEO_URL = 'https://ipwho.is/{ip}';
const LOOKUP_TIMEOUT_MS = 3000;

/** Loopback, private, link-local and shared (CGNAT / tailnet) ranges. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number) as [number, number];
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fe80:') || /^f[cd]/.test(l);
}

interface IpWhoIs {
  success?: boolean;
  message?: string;
  city?: string;
  region?: string;
  country?: string;
  latitude?: number;
  longitude?: number;
  connection?: { isp?: string; org?: string };
  timezone?: { id?: string };
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export async function lookupIp(
  ip: string,
  opts: { url?: string; fetchImpl?: typeof fetch } = {},
): Promise<GeoResult> {
  if (isPrivateAddress(ip)) {
    return { place: null, note: 'From a private network address, so there is no location to show' };
  }
  const template = opts.url ?? process.env['PATCH_IP_GEO_URL'] ?? DEFAULT_IP_GEO_URL;
  if (template === 'off')
    return { place: null, note: 'Location lookup is turned off on this server' };
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(template.replace('{ip}', encodeURIComponent(ip)), {
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) return { place: null, note: `Location lookup failed (HTTP ${res.status})` };
    const body = (await res.json()) as IpWhoIs;
    if (body.success === false) {
      return { place: null, note: `Location lookup failed: ${body.message ?? 'no reason given'}` };
    }
    if (typeof body.latitude !== 'number' || typeof body.longitude !== 'number') {
      return { place: null, note: 'Location lookup returned no coordinates for this address' };
    }
    return {
      place: {
        city: str(body.city),
        region: str(body.region),
        country: str(body.country),
        latitude: body.latitude,
        longitude: body.longitude,
        network: str(body.connection?.isp) ?? str(body.connection?.org),
        timezone: str(body.timezone?.id),
      },
    };
  } catch (e) {
    return { place: null, note: `Location lookup failed: ${(e as Error).message}` };
  }
}
