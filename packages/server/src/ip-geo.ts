// The country an address is in, for the sign-in prompt's "is this genuine?" hint.
//
// Addresses on a private or loopback range are never sent anywhere. A public
// one is looked up once with a free, keyless service (`PATCH_IP_GEO_URL`, a URL
// with `{ip}` in it; default ipwho.is; `off` turns lookups off). A lookup that
// fails says so — the prompt shows the reason rather than guessing a country.

import { isPrivateAddress } from '@patch/wire/public-fetch';

export type GeoResult = { country: string } | { country: null; note: string };

export const DEFAULT_IP_GEO_URL = 'https://ipwho.is/{ip}';
const LOOKUP_TIMEOUT_MS = 3000;

interface IpWhoIs {
  success?: boolean;
  message?: string;
  country?: string;
}

export async function lookupIp(
  ip: string,
  opts: { url?: string; fetchImpl?: typeof fetch } = {},
): Promise<GeoResult> {
  if (isPrivateAddress(ip)) {
    return {
      country: null,
      note: 'From a private network address, so there is no location to show',
    };
  }
  const template = opts.url ?? process.env['PATCH_IP_GEO_URL'] ?? DEFAULT_IP_GEO_URL;
  if (template === 'off')
    return { country: null, note: 'Location lookup is turned off on this server' };
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(template.replace('{ip}', encodeURIComponent(ip)), {
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) return { country: null, note: `Location lookup failed (HTTP ${res.status})` };
    const body = (await res.json()) as IpWhoIs;
    if (body.success === false) {
      return {
        country: null,
        note: `Location lookup failed: ${body.message ?? 'no reason given'}`,
      };
    }
    if (typeof body.country !== 'string' || body.country === '') {
      return { country: null, note: 'Location lookup returned no country for this address' };
    }
    return { country: body.country };
  } catch (e) {
    return { country: null, note: `Location lookup failed: ${(e as Error).message}` };
  }
}
